-- 결제·구독 Phase 3-1: 정기결제(갱신)·해지·해지 취소·카드 변경·결제내역·대사·만료·관리자 환불 스키마
-- 기준: docs/prd/L1_BILLING.md §5.1~§5.3·§6.3·§6.5·§7·§8, 계획 .omc/plans/billing_phase3.md §2.2·§2.3·§3·§11(오너 결정)
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 1단계 두 파일 → 20261201000000_billing_phase2_schema.sql 적용 완료.
-- 적용 순서: supabase/checks/billing_phase3_verify.sql의 P0(사전 점검) → 이 파일 → 같은 verify 파일 V1~V9 → API 배포
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function,
-- 제약은 drop … if exists 뒤 다시 추가. 1·2단계 파일은 고치지 않는다(2단계 F5).
-- 2단계 함수 billing_mark_payment_failed는 같은 시그니처로 다시 만든다(재조회 기한 recheck_until 기록만 추가 — 반환값 불변).
--
-- 이 파일을 적용해도 정기결제는 시작되지 않는다: billing_settings.renewals_enabled = false, renewal_dry_run = true가 기본이고
-- 서버 env BILLING_RENEWALS_ENABLED도 기본 닫힘이다(계획 §7.3). 대사·만료 스윕은 CRON_SECRET이 있을 때 tick이 실행한다.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- P0 사전 점검(위험 R3): 같은 (subscription_id, period_start)에 실패가 아닌 주문이 2건 이상이면 G2 인덱스를 만들 수 없다.
-- 1단계 unique 제약이 있는 동안에는 0건이 정상이다. 있으면 여기서 멈추고(트랜잭션 전체 롤백) 운영 확인을 먼저 한다.
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  v_conflicts int;
begin
  select count(*) into v_conflicts
    from (
      select subscription_id, period_start
        from payment_orders
       where status not in ('failed')
       group by subscription_id, period_start
      having count(*) > 1
    ) d;
  if v_conflicts > 0 then
    raise exception 'billing phase3 pre-check failed: % (subscription_id, period_start) groups have more than one non-failed order', v_conflicts
      using errcode = '23505';
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_settings: 갱신 스위치(DB 쪽). 실제 청구는 env BILLING_RENEWALS_ENABLED=true **그리고** renewals_enabled=true
-- **그리고** renewal_dry_run=false일 때만 한다. 긴급 중지: update billing_settings set renewals_enabled = false;
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_settings add column if not exists renewals_enabled boolean not null default false;
alter table billing_settings add column if not exists renewal_dry_run boolean not null default true;

-- ───────────────────────────────────────────────────────────────────────────
-- payment_orders
-- - payment_key·receipt_url·approved_amount: 토스 승인 정보(영수증 링크·환불용). 2단계 주문은 비어 있을 수 있다(조회로 채운다).
-- - canceled_amount: 환불(취소)된 누적 금액.
-- - last_checked_at·recheck_until: 대사가 실패 주문을 다시 조회할 때 쓴다(G3).
-- - attention: 운영 확인이 필요한 표시(duplicate_paid·duplicate_refunded·period_mismatch).
-- - status 'duplicate': 토스는 승인했지만 같은 기간에 이미 승인된 주문이 있다 → 자동 전액 취소 대상(DQ-11).
-- ───────────────────────────────────────────────────────────────────────────
alter table payment_orders add column if not exists payment_key text;
alter table payment_orders add column if not exists receipt_url text;
alter table payment_orders add column if not exists approved_amount int;
alter table payment_orders add column if not exists canceled_amount int not null default 0;
alter table payment_orders add column if not exists last_checked_at timestamptz;
alter table payment_orders add column if not exists recheck_until timestamptz;
alter table payment_orders add column if not exists attention text;

alter table payment_orders drop constraint if exists payment_orders_status_check;
alter table payment_orders add constraint payment_orders_status_check
  check (status in ('pending', 'paid', 'failed', 'unknown', 'canceled', 'partial_canceled', 'duplicate'));

alter table payment_orders drop constraint if exists payment_orders_canceled_amount_check;
alter table payment_orders add constraint payment_orders_canceled_amount_check check (canceled_amount >= 0);

-- G2: 1단계 unique (subscription_id, period_start)는 past_due 재결제(같은 기간을 다시 사는 주문)를 막는다.
-- 실패·중복 주문은 빼고 "효력 있는 주문은 기간당 1건"만 지키는 부분 고유 인덱스로 바꾼다.
-- 원복(롤백) SQL은 docs/DEPLOYMENT.md에 둔다 — failed와 같은 기간의 다른 주문이 0건일 때만 가능.
alter table payment_orders drop constraint if exists payment_orders_subscription_period_key;
create unique index if not exists payment_orders_one_effective_per_period
  on payment_orders (subscription_id, period_start)
  where status not in ('failed', 'duplicate');

create index if not exists payment_orders_status_created_idx on payment_orders (status, created_at);
create index if not exists payment_orders_user_created_idx on payment_orders (user_id, created_at desc);

-- ───────────────────────────────────────────────────────────────────────────
-- subscriptions
-- ───────────────────────────────────────────────────────────────────────────
alter table subscriptions add column if not exists cancel_source text;
alter table subscriptions add column if not exists last_renewal_failed_at timestamptz;
alter table subscriptions add column if not exists refunded_at timestamptz;

alter table subscriptions drop constraint if exists subscriptions_cancel_source_check;
alter table subscriptions add constraint subscriptions_cancel_source_check
  check (cancel_source is null or cancel_source in ('user', 'guardian_revoked', 'card_deleted', 'admin'));

-- 갱신 대상 조회(계획 §3.1).
create index if not exists subscriptions_toss_renewal_due_idx
  on subscriptions (next_billing_at)
  where provider = 'toss' and status = 'active';

-- ───────────────────────────────────────────────────────────────────────────
-- billing_methods: 빌링키 삭제(3-2 웹훅·계정 삭제) 시각.
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_methods add column if not exists deleted_at timestamptz;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_checkout_sessions: 카드 변경 세션(kind card_change)도 같은 테이블·같은 CAS를 쓴다.
-- 카드 변경은 결제 동의가 아니므로 consent_id가 없다. 열린 세션 1개 인덱스는 그대로 — 구독 신청과 카드 변경이 동시에 열리지 않는다.
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_checkout_sessions add column if not exists target_subscription_id uuid references subscriptions(id) on delete restrict;
alter table billing_checkout_sessions alter column consent_id drop not null;

alter table billing_checkout_sessions drop constraint if exists billing_checkout_sessions_kind_check;
alter table billing_checkout_sessions add constraint billing_checkout_sessions_kind_check
  check (kind in ('initial', 'retry_new_card', 'card_change'));

alter table billing_checkout_sessions drop constraint if exists billing_checkout_sessions_consent_required;
alter table billing_checkout_sessions add constraint billing_checkout_sessions_consent_required
  check (kind = 'card_change' or consent_id is not null);

alter table billing_checkout_sessions drop constraint if exists billing_checkout_sessions_card_change_target;
alter table billing_checkout_sessions add constraint billing_checkout_sessions_card_change_target
  check (kind <> 'card_change' or target_subscription_id is not null);

create index if not exists billing_checkout_sessions_status_updated_idx on billing_checkout_sessions (status, updated_at);

-- ───────────────────────────────────────────────────────────────────────────
-- billing_job_leases: 정기 작업(tick) 잠금. locked_until이 지나면(작업이 죽었으면) 다음 tick이 다시 잡는다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists billing_job_leases (
  name text primary key,
  holder text,
  locked_until timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_result jsonb
);

-- ───────────────────────────────────────────────────────────────────────────
-- payment_refunds: 환불(토스 결제 취소) 요청 1건. requested·unknown 상태가 주문별 잠금이다(부분 고유 인덱스).
-- entitlement_action: revoke_now(구독 refunded), keep_until_period_end(해지 예약, 기간 끝까지 이용), none(중복 결제 자동 취소 — 구독 불변).
-- raw_response에는 sanitize한 토스 응답만 넣는다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists payment_refunds (
  id uuid primary key default gen_random_uuid(),
  payment_order_id uuid not null references payment_orders(id) on delete restrict,
  amount int not null check (amount > 0),
  reason text not null,
  requested_by text not null,
  entitlement_action text not null check (entitlement_action in ('revoke_now', 'keep_until_period_end', 'none')),
  idempotency_key text not null unique check (char_length(idempotency_key) between 1 and 300),
  status text not null default 'requested' check (status in ('requested', 'done', 'failed', 'unknown')),
  toss_transaction_key text,
  error_code text,
  raw_response jsonb,
  created_at timestamptz not null default now(),
  responded_at timestamptz
);

create unique index if not exists payment_refunds_one_open_per_order
  on payment_refunds (payment_order_id)
  where status in ('requested', 'unknown');
create index if not exists payment_refunds_order_idx on payment_refunds (payment_order_id);
-- 미확정 환불(requested·unknown) 정리용(대사가 오래된 것부터 다시 조회한다).
create index if not exists payment_refunds_open_created_idx on payment_refunds (created_at) where status in ('requested', 'unknown');

-- 서버 전용(L1 §7.2): RLS on + anon/authenticated 권한 회수 + 정책 없음.
do $$
declare
  t text;
begin
  foreach t in array array['billing_job_leases', 'payment_refunds']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- RPC (2단계 F4와 같은 원칙): 함수 하나 = 트랜잭션 하나, security definer + search_path 고정, 실행은 service_role만.
-- 토스 호출은 RPC 밖(서버)에서 끝낸 뒤 결과만 넘긴다. 토스 호출 중에는 어떤 잠금도 잡지 않는다.
-- ───────────────────────────────────────────────────────────────────────────

-- 잡 lease 획득(CAS): locked_until이 비었거나 지났을 때만 잡는다.
create or replace function public.billing_try_acquire_lease(p_name text, p_holder text, p_ttl_seconds int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into billing_job_leases (name) values (p_name) on conflict (name) do nothing;
  update billing_job_leases
     set holder = p_holder,
         locked_until = now() + make_interval(secs => greatest(p_ttl_seconds, 1)),
         last_started_at = now()
   where name = p_name
     and (locked_until is null or locked_until < now());
  return found;
end;
$$;

-- 잡 lease 해제: 잡은 사람(holder)만 푼다. 결과 요약을 남긴다(마지막 성공 시각 = last_finished_at).
create or replace function public.billing_release_lease(p_name text, p_holder text, p_result jsonb)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update billing_job_leases
     set holder = null,
         locked_until = null,
         last_finished_at = now(),
         last_result = p_result
   where name = p_name
     and holder = p_holder;
  return found;
end;
$$;

-- 갱신 claim(계획 §3.2-2): 구독을 잠그고 청구 조건을 다시 확인한 뒤 다음 기간 주문을 만들거나 기존 주문을 돌려준다.
-- 결과 outcome: claimed | existing | busy | not_due | canceled | no_card | guardian_missing | not_found
-- no_card·guardian_missing이면 청구할 수 없으므로 구독을 past_due로 바꾼다(결제일 24:00까지 이용, 자동 재시도 없음).
create or replace function public.billing_claim_renewal(
  p_subscription uuid,
  p_now timestamptz,
  p_order_id text,
  p_amount int,
  p_order_name text,
  p_period_end timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub subscriptions%rowtype;
  v_order payment_orders%rowtype;
  v_method_status text;
  v_age text;
  v_interval text;
  v_order_id text;
  v_previous int;
begin
  select * into v_sub from subscriptions where id = p_subscription for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_sub.provider <> 'toss' then
    return jsonb_build_object('outcome', 'not_due');
  end if;
  -- 해지 예약 재확인(L1 §6.3-2) — 해지 RPC와 같은 행 잠금으로 직렬화된다.
  if v_sub.status = 'cancel_scheduled' then
    return jsonb_build_object('outcome', 'canceled');
  end if;
  if v_sub.status <> 'active' then
    return jsonb_build_object('outcome', 'not_due');
  end if;
  -- 결제일 00:00~03:00에는 청구하지 않는다(L1 §5.2 03:00 시도, L1 Phase 4 "00:00~03:00 해지").
  if v_sub.next_billing_at is null
     or v_sub.current_period_end is null
     or v_sub.next_billing_at + interval '3 hours' > p_now
     or p_now >= v_sub.current_period_end then
    return jsonb_build_object('outcome', 'not_due');
  end if;

  -- 이미 이 기간 주문이 있으면 새로 만들지 않고 돌려준다(멱등).
  select * into v_order
    from payment_orders
   where subscription_id = v_sub.id
     and period_start = v_sub.current_period_end
     and status not in ('failed', 'duplicate')
   limit 1;
  if found then
    return jsonb_build_object('outcome', 'existing', 'order_uuid', v_order.id);
  end if;

  select status into v_method_status from billing_methods where id = v_sub.billing_method_id;
  if v_method_status is distinct from 'active' then
    update subscriptions set status = 'past_due', last_renewal_failed_at = p_now where id = v_sub.id;
    return jsonb_build_object('outcome', 'no_card');
  end if;

  -- 미성년이면 같은 조건의 승인된 보호자 동의가 있어야 청구한다(G11).
  select age_declaration into v_age from profiles where id = v_sub.user_id;
  if v_age = 'minor_under_19' then
    select "interval" into v_interval from plans where id = v_sub.plan_id;
    if not exists (
      select 1 from guardian_consents g
       where g.user_id = v_sub.user_id
         and g.status = 'approved'
         and g.shown_plan_id = v_sub.plan_id
         and g.shown_amount = p_amount
         and g.shown_interval = v_interval
    ) then
      update subscriptions set status = 'past_due', last_renewal_failed_at = p_now where id = v_sub.id;
      return jsonb_build_object('outcome', 'guardian_missing');
    end if;
  end if;

  -- orderId는 서버가 결정적으로 만든다(pq_n_<구독>_<기간 시작 KST 날짜>). 같은 기간의 실패 주문이 그 값을 이미 썼으면 순번을 붙인다.
  select count(*) into v_previous from payment_orders where subscription_id = v_sub.id and period_start = v_sub.current_period_end;
  v_order_id := case when v_previous > 0 then p_order_id || '_' || (v_previous + 1)::text else p_order_id end;

  begin
    insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, order_name, status)
    values (v_order_id, v_sub.user_id, v_sub.id, 'renewal', v_sub.current_period_end, p_period_end, p_amount, p_order_name, 'pending')
    returning * into v_order;
  exception when unique_violation then
    -- 같은 기간 주문(동시 claim) 또는 사용자 진행 중 주문(F3, 재결제 등)과 충돌했다.
    select * into v_order
      from payment_orders
     where subscription_id = v_sub.id
       and period_start = v_sub.current_period_end
       and status not in ('failed', 'duplicate')
     limit 1;
    if found then
      return jsonb_build_object('outcome', 'existing', 'order_uuid', v_order.id);
    end if;
    return jsonb_build_object('outcome', 'busy');
  end;

  return jsonb_build_object('outcome', 'claimed', 'order_uuid', v_order.id);
end;
$$;

-- 갱신(또는 past_due 재결제) 승인 반영. 주문 pending|unknown|failed → paid(failed는 대사 복구 경로, G3).
-- 구독은 current_period_end = 주문 period_start일 때만 기간을 옮긴다(기간 사이 빈틈 없음).
--   active·past_due·expired → active(next_billing_at = period_end − 1일)
--   cancel_scheduled → 그대로(DQ-4: 청구 중 들어온 해지는 결제 반영 후 산 기간까지 이용), next_billing_at null
-- 같은 기간에 이미 승인된 다른 주문이 있으면 이 주문은 duplicate(자동 전액 취소 대상, DQ-11).
create or replace function public.billing_apply_renewal_payment(
  p_order uuid,
  p_payment_key text,
  p_approved_at timestamptz,
  p_receipt_url text,
  p_amount int,
  p_attempt jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_sub subscriptions%rowtype;
  v_extended boolean := false;
  v_attention text := null;
  v_duplicate boolean := false;
begin
  select * into v_order from payment_orders where id = p_order for update;
  if not found then
    return jsonb_build_object('applied', false, 'order_status', null);
  end if;
  if v_order.status not in ('pending', 'unknown', 'failed') then
    return jsonb_build_object('applied', false, 'order_status', v_order.status);
  end if;

  select * into v_sub from subscriptions where id = v_order.subscription_id for update;

  if exists (
    select 1 from payment_orders o
     where o.subscription_id = v_order.subscription_id
       and o.period_start = v_order.period_start
       and o.id <> v_order.id
       and o.status in ('paid', 'partial_canceled', 'canceled')
  ) then
    v_duplicate := true;
  elsif v_sub.status = 'expired' and exists (
    select 1 from subscriptions s
     where s.user_id = v_sub.user_id
       and s.id <> v_sub.id
       and s.status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
  ) then
    -- 만료 뒤 사용자가 이미 새로 구독했다 → 옛 구독을 되살리지 않고 환불 대상으로 둔다.
    v_duplicate := true;
  elsif v_sub.status = 'refunded' then
    v_duplicate := true;
  end if;

  if not v_duplicate then
    begin
      update payment_orders
         set status = 'paid',
             paid_at = coalesce(p_approved_at, now()),
             payment_key = coalesce(p_payment_key, payment_key),
             receipt_url = coalesce(p_receipt_url, receipt_url),
             approved_amount = coalesce(p_amount, approved_amount),
             last_checked_at = now(),
             attention = null
       where id = v_order.id;
    exception when unique_violation then
      v_duplicate := true;
    end;
  end if;

  if v_duplicate then
    update payment_orders
       set status = 'duplicate',
           paid_at = coalesce(p_approved_at, now()),
           payment_key = coalesce(p_payment_key, payment_key),
           receipt_url = coalesce(p_receipt_url, receipt_url),
           approved_amount = coalesce(p_amount, approved_amount),
           last_checked_at = now(),
           attention = 'duplicate_paid'
     where id = v_order.id;
  end if;

  if p_attempt ? 'attempt_id' then
    update payment_attempts
       set status = 'done',
           payment_key = p_payment_key,
           raw_response = p_attempt -> 'raw_response',
           error_code = null,
           error_message = null,
           responded_at = now()
     where id = (p_attempt ->> 'attempt_id')::uuid
       and payment_order_id = v_order.id;
  end if;

  if v_duplicate then
    return jsonb_build_object('applied', true, 'order_status', 'duplicate', 'duplicate', true,
                              'subscription_extended', false, 'subscription_status', v_sub.status);
  end if;

  if v_sub.provider = 'toss' and v_sub.current_period_end = v_order.period_start then
    if v_sub.status = 'cancel_scheduled' then
      update subscriptions
         set current_period_start = v_order.period_start,
             current_period_end = v_order.period_end,
             next_billing_at = null,
             last_renewal_failed_at = null
       where id = v_sub.id;
      v_extended := true;
    elsif v_sub.status in ('active', 'past_due', 'expired') then
      update subscriptions
         set status = 'active',
             current_period_start = v_order.period_start,
             current_period_end = v_order.period_end,
             next_billing_at = v_order.period_end - interval '1 day',
             last_renewal_failed_at = null,
             cancel_requested_at = null,
             cancel_source = null
       where id = v_sub.id;
      v_extended := true;
    end if;
  end if;

  if not v_extended then
    v_attention := 'period_mismatch';
    update payment_orders set attention = v_attention where id = v_order.id;
  end if;

  select * into v_sub from subscriptions where id = v_order.subscription_id;
  return jsonb_build_object(
    'applied', true,
    'order_status', 'paid',
    'duplicate', false,
    'subscription_extended', v_extended,
    'subscription_status', v_sub.status,
    'current_period_end', v_sub.current_period_end,
    'attention', v_attention
  );
end;
$$;

-- 갱신 실패 확정: 주문 pending|unknown → failed, 구독 active이고 이 주문이 다음 기간 주문이면 past_due(next_billing_at 그대로, L1 §6.3).
-- recheck_until: 응답 유실 계열(NOT_FOUND_PAYMENT)은 생성 24시간까지 대사가 매 tick 다시 조회한다(G3).
create or replace function public.billing_mark_renewal_failed(
  p_order uuid,
  p_attempt jsonb,
  p_error_code text,
  p_error_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_current text;
  v_past_due boolean;
begin
  update payment_orders
     set status = 'failed',
         last_checked_at = now(),
         recheck_until = case when p_error_code in ('NOT_FOUND_PAYMENT', 'ALREADY_SUBSCRIBED') then created_at + interval '24 hours' else recheck_until end
   where id = p_order
     and status in ('pending', 'unknown')
  returning * into v_order;

  if not found then
    select status into v_current from payment_orders where id = p_order;
    return jsonb_build_object('applied', false, 'order_status', v_current);
  end if;

  if p_attempt ? 'attempt_id' then
    update payment_attempts
       set status = 'failed',
           error_code = p_error_code,
           error_message = p_error_message,
           raw_response = p_attempt -> 'raw_response',
           responded_at = now()
     where id = (p_attempt ->> 'attempt_id')::uuid
       and payment_order_id = p_order;
  end if;

  update subscriptions
     set status = 'past_due', last_renewal_failed_at = now()
   where id = v_order.subscription_id
     and provider = 'toss'
     and status = 'active'
     and current_period_end = v_order.period_start;
  v_past_due := found;

  return jsonb_build_object('applied', true, 'order_status', 'failed', 'past_due', v_past_due);
end;
$$;

-- 2단계 실패 반영 함수를 같은 시그니처로 다시 만든다: 응답 유실 계열 실패는 recheck_until(생성 + 24시간)을 남겨 대사가 다시 조회한다(G3).
-- 반환값·나머지 동작은 2단계와 같다.
create or replace function public.billing_mark_payment_failed(
  p_order uuid,
  p_attempt jsonb,
  p_error_code text,
  p_error_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_current text;
begin
  update payment_orders
     set status = 'failed',
         last_checked_at = now(),
         recheck_until = case when p_error_code in ('NOT_FOUND_PAYMENT', 'ALREADY_SUBSCRIBED') then created_at + interval '24 hours' else recheck_until end
   where id = p_order
     and status in ('pending', 'unknown');

  if not found then
    select status into v_current from payment_orders where id = p_order;
    return jsonb_build_object('applied', false, 'order_status', v_current);
  end if;

  if p_attempt ? 'attempt_id' then
    update payment_attempts
       set status = 'failed',
           error_code = p_error_code,
           error_message = p_error_message,
           raw_response = p_attempt -> 'raw_response',
           responded_at = now()
     where id = (p_attempt ->> 'attempt_id')::uuid
       and payment_order_id = p_order;
  end if;

  update billing_checkout_sessions
     set status = 'payment_failed'
   where payment_order_id = p_order
     and status in ('confirming', 'processing');

  return jsonb_build_object('applied', true, 'order_status', 'failed');
end;
$$;

-- 승인(DONE)된 주문 반영의 공통 진입점(G3). 주문 pending|unknown|failed를 kind로 나눠 반영한다.
--   initial, 또는 retry + 구독 incomplete → 첫 결제 규칙(incomplete → active, 기준일 = 승인일). incomplete가 아니면 duplicate(환불 대상).
--   renewal, 또는 retry + 그 밖의 구독 → billing_apply_renewal_payment
create or replace function public.billing_recover_paid_order(
  p_order uuid,
  p_payment_key text,
  p_approved_at timestamptz,
  p_period_end timestamptz,
  p_anchor_day int,
  p_receipt_url text,
  p_amount int,
  p_attempt jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_sub subscriptions%rowtype;
begin
  select * into v_order from payment_orders where id = p_order for update;
  if not found then
    return jsonb_build_object('applied', false, 'order_status', null);
  end if;
  if v_order.status not in ('pending', 'unknown', 'failed') then
    return jsonb_build_object('applied', false, 'order_status', v_order.status);
  end if;
  select * into v_sub from subscriptions where id = v_order.subscription_id for update;

  if v_order.kind = 'renewal' or (v_order.kind = 'retry' and v_sub.status <> 'incomplete') then
    return public.billing_apply_renewal_payment(p_order, p_payment_key, p_approved_at, p_receipt_url, p_amount, p_attempt);
  end if;

  if v_sub.provider = 'toss' and v_sub.status = 'incomplete' then
    update payment_orders
       set status = 'paid',
           paid_at = coalesce(p_approved_at, now()),
           period_end = p_period_end,
           payment_key = coalesce(p_payment_key, payment_key),
           receipt_url = coalesce(p_receipt_url, receipt_url),
           approved_amount = coalesce(p_amount, approved_amount),
           last_checked_at = now(),
           attention = null
     where id = v_order.id;
    update subscriptions
       set status = 'active',
           current_period_start = v_order.period_start,
           current_period_end = p_period_end,
           billing_anchor_day = p_anchor_day,
           next_billing_at = p_period_end - interval '1 day',
           cancel_requested_at = null
     where id = v_sub.id;
    update billing_checkout_sessions
       set status = 'succeeded'
     where payment_order_id = v_order.id
       and status in ('confirming', 'processing', 'payment_failed');
    if p_attempt ? 'attempt_id' then
      update payment_attempts
         set status = 'done', payment_key = p_payment_key, raw_response = p_attempt -> 'raw_response',
             error_code = null, error_message = null, responded_at = now()
       where id = (p_attempt ->> 'attempt_id')::uuid and payment_order_id = v_order.id;
    end if;
    return jsonb_build_object('applied', true, 'order_status', 'paid', 'duplicate', false,
                              'subscription_extended', true, 'subscription_status', 'active',
                              'current_period_end', p_period_end);
  end if;

  -- 첫 결제 주문인데 구독이 이미 다른 주문으로 활성화됐거나 끝났다(보호자 철회·만료) → 되살리지 않고 환불 대상.
  update payment_orders
     set status = 'duplicate',
         paid_at = coalesce(p_approved_at, now()),
         payment_key = coalesce(p_payment_key, payment_key),
         receipt_url = coalesce(p_receipt_url, receipt_url),
         approved_amount = coalesce(p_amount, approved_amount),
         last_checked_at = now(),
         attention = 'duplicate_paid'
   where id = v_order.id;
  return jsonb_build_object('applied', true, 'order_status', 'duplicate', 'duplicate', true,
                            'subscription_extended', false, 'subscription_status', v_sub.status);
end;
$$;

-- 사용자 해지(해지 예약). 토스 active·past_due(DQ-5)이고 기간 안이면 cancel_scheduled. 이미 예약이면 그대로(멱등).
-- outcome: scheduled | already | not_found | managed_by_app_store | not_cancellable
create or replace function public.billing_cancel_subscription(p_user uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub subscriptions%rowtype;
begin
  select * into v_sub
    from subscriptions
   where user_id = p_user
     and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
   limit 1
   for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_sub.provider = 'apple' then
    return jsonb_build_object('outcome', 'managed_by_app_store');
  end if;
  if v_sub.status = 'cancel_scheduled' then
    return jsonb_build_object('outcome', 'already', 'subscription_id', v_sub.id, 'current_period_end', v_sub.current_period_end);
  end if;
  if v_sub.status = 'incomplete' or v_sub.current_period_end is null or p_now >= v_sub.current_period_end then
    return jsonb_build_object('outcome', 'not_cancellable', 'subscription_id', v_sub.id);
  end if;
  update subscriptions
     set status = 'cancel_scheduled',
         cancel_requested_at = p_now,
         cancel_source = 'user',
         next_billing_at = null
   where id = v_sub.id;
  return jsonb_build_object('outcome', 'scheduled', 'subscription_id', v_sub.id, 'current_period_end', v_sub.current_period_end);
end;
$$;

-- 해지 취소. cancel_scheduled이고 기간 안일 때만. 미성년이면 같은 조건의 승인된 보호자 동의가 있어야 한다(G11).
-- 해지 전 상태로 되돌린다: 이번 기간에 갱신이 실패했었으면 past_due, 아니면 active. next_billing_at = period_end − 1일.
-- due_now: active로 돌아왔고 이미 결제 시각(결제일 03:00)이 지났다 → 서버가 바로 갱신 1건을 시도한다(같은 claim RPC라 멱등).
-- outcome: restored | not_found | managed_by_app_store | cancel_not_scheduled | period_ended | guardian_missing
create or replace function public.billing_undo_cancel(p_user uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub subscriptions%rowtype;
  v_age text;
  v_amount int;
  v_interval text;
  v_status text;
  v_next timestamptz;
begin
  select * into v_sub
    from subscriptions
   where user_id = p_user
     and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
   limit 1
   for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_sub.provider = 'apple' then
    return jsonb_build_object('outcome', 'managed_by_app_store');
  end if;
  if v_sub.status <> 'cancel_scheduled' then
    return jsonb_build_object('outcome', 'cancel_not_scheduled');
  end if;
  if v_sub.current_period_end is null or p_now >= v_sub.current_period_end then
    return jsonb_build_object('outcome', 'period_ended');
  end if;

  select age_declaration into v_age from profiles where id = p_user;
  if v_age = 'minor_under_19' then
    select amount, "interval" into v_amount, v_interval from plans where id = v_sub.plan_id;
    if not exists (
      select 1 from guardian_consents g
       where g.user_id = p_user
         and g.status = 'approved'
         and g.shown_plan_id = v_sub.plan_id
         and g.shown_amount = v_amount
         and g.shown_interval = v_interval
    ) then
      return jsonb_build_object('outcome', 'guardian_missing');
    end if;
  end if;

  v_status := case
    when v_sub.last_renewal_failed_at is not null
         and v_sub.current_period_start is not null
         and v_sub.last_renewal_failed_at >= v_sub.current_period_start then 'past_due'
    else 'active'
  end;
  v_next := v_sub.current_period_end - interval '1 day';
  update subscriptions
     set status = v_status,
         cancel_requested_at = null,
         cancel_source = null,
         next_billing_at = v_next
   where id = v_sub.id;

  return jsonb_build_object(
    'outcome', 'restored',
    'subscription_id', v_sub.id,
    'status', v_status,
    'current_period_end', v_sub.current_period_end,
    'next_billing_at', v_next,
    'due_now', v_status = 'active' and v_next + interval '3 hours' <= p_now
  );
end;
$$;

-- 만료 스윕(G6). 토스 active·cancel_scheduled·past_due 중 기간이 끝났고 진행 중(pending·unknown) 주문이 없는 구독 → expired.
-- previous_status = 'active'인 행은 갱신을 놓친 것이다(운영 알림 대상, L1 §5.2). p_user가 있으면 그 사용자만(지연 만료).
create or replace function public.billing_expire_lapsed(p_now timestamptz, p_limit int, p_user uuid default null)
returns table (subscription_id uuid, user_id uuid, previous_status text)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with candidates as (
    select s.id, s.status as prev
      from subscriptions s
     where s.provider = 'toss'
       and s.status in ('active', 'cancel_scheduled', 'past_due')
       and s.current_period_end is not null
       and s.current_period_end <= p_now
       and (p_user is null or s.user_id = p_user)
       and not exists (
         select 1 from payment_orders o
          where o.subscription_id = s.id
            and o.status in ('pending', 'unknown')
       )
     order by s.current_period_end
     limit greatest(p_limit, 0)
     for update of s skip locked
  )
  update subscriptions s
     set status = 'expired',
         next_billing_at = null
    from candidates c
   where s.id = c.id
  returning s.id, s.user_id, c.prev;
end;
$$;

-- 카드 변경 확정: 새 카드로 진행 중 토스 구독의 billing_method_id를 바꾸고 이전 active 카드를 replaced로, 세션을 succeeded로.
-- outcome: replaced | already | invalid_session | subscription_closed | invalid_method
create or replace function public.billing_replace_card(p_session uuid, p_user uuid, p_new_method uuid, p_result jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session billing_checkout_sessions%rowtype;
  v_sub subscriptions%rowtype;
  v_previous uuid;
begin
  select * into v_session
    from billing_checkout_sessions
   where id = p_session and user_id = p_user and kind = 'card_change'
   for update;
  if not found then
    return jsonb_build_object('outcome', 'invalid_session');
  end if;
  if v_session.status = 'succeeded' then
    return jsonb_build_object('outcome', 'already');
  end if;
  if v_session.status not in ('confirming', 'processing') then
    return jsonb_build_object('outcome', 'invalid_session');
  end if;

  select * into v_sub
    from subscriptions
   where id = v_session.target_subscription_id and user_id = p_user
   for update;
  if not found or v_sub.provider <> 'toss' or v_sub.status not in ('active', 'cancel_scheduled', 'past_due') then
    return jsonb_build_object('outcome', 'subscription_closed');
  end if;
  if not exists (select 1 from billing_methods where id = p_new_method and user_id = p_user and status = 'active') then
    return jsonb_build_object('outcome', 'invalid_method');
  end if;

  v_previous := v_sub.billing_method_id;
  update billing_methods
     set status = 'replaced'
   where user_id = p_user
     and status = 'active'
     and id <> p_new_method;
  update subscriptions set billing_method_id = p_new_method where id = v_sub.id;
  update billing_checkout_sessions
     set status = 'succeeded', billing_method_id = p_new_method, result = p_result
   where id = v_session.id;
  return jsonb_build_object('outcome', 'replaced', 'previous_method', v_previous, 'subscription_id', v_sub.id);
end;
$$;

-- 환불 요청 등록: 주문을 잠그고 남은 금액 안인지 확인한 뒤 requested 행을 만든다. 같은 idempotency_key면 기존 행을 돌려준다.
-- outcome: created | existing | exceeds | in_progress | not_refundable | not_found
create or replace function public.billing_request_refund(
  p_order uuid,
  p_amount int,
  p_reason text,
  p_requested_by text,
  p_action text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_refund payment_refunds%rowtype;
  v_remaining int;
  v_amount int;
begin
  select * into v_refund from payment_refunds where idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('outcome', 'existing', 'refund_id', v_refund.id, 'status', v_refund.status,
                              'amount', v_refund.amount, 'order_uuid', v_refund.payment_order_id, 'created_at', v_refund.created_at);
  end if;

  select * into v_order from payment_orders where id = p_order for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_order.status not in ('paid', 'partial_canceled', 'duplicate') then
    return jsonb_build_object('outcome', 'not_refundable', 'order_status', v_order.status);
  end if;
  if exists (select 1 from payment_refunds where payment_order_id = v_order.id and status in ('requested', 'unknown')) then
    return jsonb_build_object('outcome', 'in_progress');
  end if;

  v_remaining := coalesce(v_order.approved_amount, v_order.amount) - v_order.canceled_amount;
  v_amount := coalesce(p_amount, v_remaining);
  if v_amount <= 0 or v_amount > v_remaining then
    return jsonb_build_object('outcome', 'exceeds', 'remaining', v_remaining);
  end if;

  begin
    insert into payment_refunds (payment_order_id, amount, reason, requested_by, entitlement_action, idempotency_key, status)
    values (v_order.id, v_amount, p_reason, p_requested_by, p_action, p_idempotency_key, 'requested')
    returning * into v_refund;
  exception when unique_violation then
    select * into v_refund from payment_refunds where idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('outcome', 'existing', 'refund_id', v_refund.id, 'status', v_refund.status,
                                'amount', v_refund.amount, 'order_uuid', v_refund.payment_order_id, 'created_at', v_refund.created_at);
    end if;
    return jsonb_build_object('outcome', 'in_progress');
  end;

  return jsonb_build_object('outcome', 'created', 'refund_id', v_refund.id, 'status', 'requested',
                            'amount', v_refund.amount, 'order_uuid', v_order.id, 'created_at', v_refund.created_at);
end;
$$;

-- 환불 결과 반영. done이면 주문 canceled_amount += 금액, 전액이면 canceled·일부면 partial_canceled(duplicate 주문은 상태 유지 + attention).
-- entitlement_action: revoke_now → 구독 refunded / keep_until_period_end → active·past_due면 cancel_scheduled(cancel_source admin) / none → 불변.
create or replace function public.billing_apply_refund(
  p_refund uuid,
  p_status text,
  p_tx_key text,
  p_error_code text,
  p_raw jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund payment_refunds%rowtype;
  v_order payment_orders%rowtype;
  v_sub_status text;
  v_total int;
begin
  if p_status not in ('done', 'failed', 'unknown') then
    raise exception 'invalid refund status' using errcode = '22023';
  end if;
  select * into v_refund from payment_refunds where id = p_refund for update;
  if not found then
    return jsonb_build_object('applied', false, 'status', null);
  end if;
  if v_refund.status not in ('requested', 'unknown') then
    select * into v_order from payment_orders where id = v_refund.payment_order_id;
    select status into v_sub_status from subscriptions where id = v_order.subscription_id;
    return jsonb_build_object('applied', false, 'status', v_refund.status, 'order_status', v_order.status,
                              'canceled_amount', v_order.canceled_amount, 'subscription_status', v_sub_status);
  end if;

  update payment_refunds
     set status = p_status,
         toss_transaction_key = coalesce(p_tx_key, toss_transaction_key),
         error_code = p_error_code,
         raw_response = coalesce(p_raw, raw_response),
         responded_at = now()
   where id = v_refund.id;

  select * into v_order from payment_orders where id = v_refund.payment_order_id for update;

  if p_status = 'done' then
    v_total := v_order.canceled_amount + v_refund.amount;
    if v_order.status = 'duplicate' then
      update payment_orders
         set canceled_amount = v_total,
             attention = case when v_total >= coalesce(approved_amount, amount) then 'duplicate_refunded' else attention end
       where id = v_order.id;
    else
      update payment_orders
         set canceled_amount = v_total,
             status = case when v_total >= coalesce(approved_amount, amount) then 'canceled' else 'partial_canceled' end
       where id = v_order.id;
    end if;

    if v_refund.entitlement_action = 'revoke_now' then
      update subscriptions
         set status = 'refunded', refunded_at = now(), next_billing_at = null
       where id = v_order.subscription_id
         and status in ('active', 'cancel_scheduled', 'past_due');
    elsif v_refund.entitlement_action = 'keep_until_period_end' then
      update subscriptions
         set status = 'cancel_scheduled', cancel_requested_at = now(), cancel_source = 'admin', next_billing_at = null
       where id = v_order.subscription_id
         and status in ('active', 'past_due');
    end if;
  end if;

  select * into v_order from payment_orders where id = v_refund.payment_order_id;
  select status into v_sub_status from subscriptions where id = v_order.subscription_id;
  return jsonb_build_object('applied', true, 'status', p_status, 'order_status', v_order.status,
                            'canceled_amount', v_order.canceled_amount, 'subscription_status', v_sub_status);
end;
$$;

revoke execute on function public.billing_try_acquire_lease(text, text, int) from public, anon, authenticated;
revoke execute on function public.billing_release_lease(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_claim_renewal(uuid, timestamptz, text, int, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_apply_renewal_payment(uuid, text, timestamptz, text, int, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_mark_renewal_failed(uuid, jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.billing_mark_payment_failed(uuid, jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.billing_recover_paid_order(uuid, text, timestamptz, timestamptz, int, text, int, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_cancel_subscription(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_undo_cancel(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_expire_lapsed(timestamptz, int, uuid) from public, anon, authenticated;
revoke execute on function public.billing_replace_card(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_request_refund(uuid, int, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.billing_apply_refund(uuid, text, text, text, jsonb) from public, anon, authenticated;

grant execute on function public.billing_try_acquire_lease(text, text, int) to service_role;
grant execute on function public.billing_release_lease(text, text, jsonb) to service_role;
grant execute on function public.billing_claim_renewal(uuid, timestamptz, text, int, text, timestamptz) to service_role;
grant execute on function public.billing_apply_renewal_payment(uuid, text, timestamptz, text, int, jsonb) to service_role;
grant execute on function public.billing_mark_renewal_failed(uuid, jsonb, text, text) to service_role;
grant execute on function public.billing_mark_payment_failed(uuid, jsonb, text, text) to service_role;
grant execute on function public.billing_recover_paid_order(uuid, text, timestamptz, timestamptz, int, text, int, jsonb) to service_role;
grant execute on function public.billing_cancel_subscription(uuid, timestamptz) to service_role;
grant execute on function public.billing_undo_cancel(uuid, timestamptz) to service_role;
grant execute on function public.billing_expire_lapsed(timestamptz, int, uuid) to service_role;
grant execute on function public.billing_replace_card(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.billing_request_refund(uuid, int, text, text, text, text) to service_role;
grant execute on function public.billing_apply_refund(uuid, text, text, text, jsonb) to service_role;

commit;
