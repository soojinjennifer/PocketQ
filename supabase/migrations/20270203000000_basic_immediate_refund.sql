-- 결제·Basic 즉시 중도해지·환불(정책 2026-12 P1): 회차별 첫 유료 이용 기록 · 해지 출처 user_refund · 해지 접수 기록 · 원자적 해지+환불 RPC
-- 기준: docs/legal/POLICY_2026-12.md §2.1·§5(7일 경계)·§9(토스 취소 즉시 실행), 약관 v1.2 제6조의5·제6조의7, .omc/plans/policy_2026_12_phases.md P1
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 결제 1단계 ~ 20270126000000_billing_credits.sql 적용 완료. (20270202000000_consent_events.sql과는 서로 독립이다.)
-- 적용 순서: **이 파일 → API 배포 → env USER_IMMEDIATE_REFUND_ENABLED=true**.
--   - SQL 없이 새 API가 돌아도 플래그가 꺼져 있으면(기본) 즉시 해지 엔드포인트는 404이고, 첫 이용 기록 RPC 호출은 실패를 삼킨다(로그만).
--   - 플래그를 켠 뒤 이 파일이 없으면 즉시 해지는 500이다(데이터 변경 없음) — 반드시 이 파일을 먼저 적용한다.
-- 검증: 아래 "적용 뒤 확인" 쿼리.
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function, 제약은 drop if exists 후 다시 만든다.
-- 이전 단계 파일은 고치지 않는다.
--
-- 규칙(TS 거울: apps/api/src/modules/billing/basicRefundRules.ts — 두 곳을 함께 바꾼다):
--   회차 = 결제 완료(paid·partial_canceled) 주문 1건의 [period_start, period_end). 무료 연장(보상)은 주문 기간 밖이라 자동으로 빠진다.
--   7일 미사용 전액: 요청 시각 < (결제일 KST + 8일) 00:00 KST(= 결제일 다음 날부터 세어 7일째 24:00) 이고 first_paid_use_at is null → 회차 결제액 전부.
--   그 밖: ceil(회차 결제액 × 잔여초 ÷ 전체초). 잔여초 = floor(period_end − max(요청 시각, period_start)) ≥ 0, 전체초 = floor(period_end − period_start).
--   어느 쪽이든 그 회차의 미환불액(결제액 − canceled_amount)을 넘지 않는다. 수수료 없음. 금액은 요청 시각(p_now)으로 확정한다.
--   요청 시각 이후 끝나는 회차를 모두 대상으로 한다 — 결제일 03:00 갱신 결제 뒤 같은 날 해지하면 지금 회차(잔여) + 다음 회차(전액)가 함께 환불된다.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. payment_orders.first_paid_use_at: 그 회차에 Basic 권한으로 유료 AI 결과(진단·풀이·이어풀기·질문·추천 질문)를 처음 성공 제공한 시각.
--    크레딧 차감·체험·무료 운영 요청은 기록하지 않는다(서버가 basic_active 판정일 때만 부른다). null = 미사용.
-- ───────────────────────────────────────────────────────────────────────────
alter table payment_orders add column if not exists first_paid_use_at timestamptz;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. subscriptions.cancel_source에 user_refund(사용자 즉시 중도해지·환불) 추가. 상태는 refunded, 해지 취소 불가.
-- ───────────────────────────────────────────────────────────────────────────
alter table subscriptions drop constraint if exists subscriptions_cancel_source_check;
alter table subscriptions add constraint subscriptions_cancel_source_check
  check (cancel_source is null or cancel_source in ('user', 'guardian_revoked', 'card_deleted', 'admin', 'app_store', 'user_refund'));

-- ───────────────────────────────────────────────────────────────────────────
-- 3. basic_terminations: 즉시 중도해지 접수 1건 = 1행(구독당 1건). 접수 시각·확정 금액·근거를 남긴다(처리 지연과 무관하게 금액 고정).
--    idempotency_key: 웹이 해지 확인 화면을 열 때 만든 키. 같은 키 재요청은 이 행을 그대로 돌려준다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists basic_terminations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  subscription_id uuid not null references subscriptions(id) on delete restrict,
  idempotency_key text not null unique check (char_length(idempotency_key) between 8 and 200),
  requested_at timestamptz not null,
  total_amount int not null default 0 check (total_amount >= 0),
  basis text not null check (basis in ('full_unused', 'prorated')),
  remaining_seconds bigint not null default 0 check (remaining_seconds >= 0),
  cycle_end timestamptz,
  details jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  constraint basic_terminations_one_per_subscription unique (subscription_id)
);

create index if not exists basic_terminations_user_idx on basic_terminations (user_id, requested_at desc);

-- 환불 행 ↔ 해지 접수. 재처리(같은 키 재전송)·운영 알림은 기존 payment_refunds 경로를 그대로 쓴다.
alter table payment_refunds add column if not exists termination_id uuid references basic_terminations(id) on delete restrict;
create index if not exists payment_refunds_termination_idx on payment_refunds (termination_id) where termination_id is not null;

-- 서버 전용(L1 §7.2): RLS on + anon/authenticated 권한 회수 + 정책 없음.
alter table public.basic_terminations enable row level security;
revoke all on table public.basic_terminations from anon, authenticated;
grant all on table public.basic_terminations to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. 함수. 함수 하나 = 트랜잭션 하나, security definer + search_path 고정, 실행은 service_role만.
-- ───────────────────────────────────────────────────────────────────────────

-- 7일 미사용 전액 환불 기한: 결제일(KST 날짜) + 8일의 00:00 KST(배타적 끝). 예: 12/1 결제 → 12/9 00:00 KST(12/8 24:00).
create or replace function public.billing_full_refund_deadline(p_paid_at timestamptz)
returns timestamptz
language sql
immutable
set search_path = public
as $$
  select ((((p_paid_at at time zone 'Asia/Seoul')::date + 8)::timestamp) at time zone 'Asia/Seoul');
$$;

-- 회차 1건의 환불액(순수 계산). basis: full_unused | prorated.
create or replace function public.billing_basic_cycle_refund(
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_paid_at timestamptz,
  p_paid_amount int,
  p_canceled_amount int,
  p_first_paid_use_at timestamptz,
  p_now timestamptz
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_total bigint;
  v_remaining bigint;
  v_unrefunded int;
  v_deadline timestamptz;
  v_basis text;
  v_amount bigint;
begin
  v_total := greatest(floor(extract(epoch from (p_period_end - p_period_start)))::bigint, 0);
  v_remaining := least(greatest(floor(extract(epoch from (p_period_end - greatest(p_now, p_period_start))))::bigint, 0), v_total);
  v_unrefunded := greatest(p_paid_amount - coalesce(p_canceled_amount, 0), 0);
  v_deadline := public.billing_full_refund_deadline(coalesce(p_paid_at, p_period_start));
  if p_now < v_deadline and p_first_paid_use_at is null then
    v_basis := 'full_unused';
    v_amount := p_paid_amount;
  else
    v_basis := 'prorated';
    -- ceil(paid × remaining ÷ total) — 정수 올림 나눗셈(양수).
    v_amount := case when v_total = 0 then 0 else (p_paid_amount::bigint * v_remaining + v_total - 1) / v_total end;
  end if;
  v_amount := least(v_amount, v_unrefunded::bigint);
  return jsonb_build_object(
    'amount', v_amount,
    'basis', v_basis,
    'remaining_seconds', v_remaining,
    'total_seconds', v_total,
    'full_refund_deadline', v_deadline,
    'paid_amount', p_paid_amount,
    'unrefunded', v_unrefunded
  );
end;
$$;

-- 해지 접수 1건의 응답 모양(내부용).
create or replace function public.billing_termination_view(p_termination uuid, p_outcome text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'outcome', p_outcome,
    'termination_id', t.id,
    'subscription_id', t.subscription_id,
    'requested_at', t.requested_at,
    'total_amount', t.total_amount,
    'basis', t.basis,
    'remaining_seconds', t.remaining_seconds,
    'cycle_end', t.cycle_end,
    'subscription_status', (select s.status from subscriptions s where s.id = t.subscription_id),
    'refunds', coalesce((
      select jsonb_agg(jsonb_build_object(
               'refund_id', r.id, 'order_uuid', r.payment_order_id, 'amount', r.amount, 'status', r.status,
               'idempotency_key', r.idempotency_key, 'reason', r.reason, 'created_at', r.created_at)
             order by r.created_at, r.id)
        from payment_refunds r
       where r.termination_id = t.id), '[]'::jsonb)
  )
  from basic_terminations t
  where t.id = p_termination;
$$;

-- 즉시 중도해지·환불(한 번의 상태 전이): 구독·회차 주문을 잠그고, 요청 시각(p_now)으로 금액을 확정하고,
-- Basic 권한 종료(refunded) + 다음 결제 중단(next_billing_at null) + 환불 요청 행(requested)을 함께 만든다.
-- 토스 취소는 API가 이 함수 뒤 바로 실행한다(같은 idempotency_key로 재전송 가능, 기존 billing_apply_refund로 반영).
-- outcome: created | existing(같은 키) | already(이미 즉시 해지된 구독 — 다른 키 연타) | key_conflict(다른 사용자의 키)
--        | not_found | managed_by_app_store | not_cancellable | refund_in_progress | no_paid_cycle
create or replace function public.billing_user_terminate_and_refund(p_user uuid, p_now timestamptz, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_term basic_terminations%rowtype;
  v_sub subscriptions%rowtype;
  v_latest subscriptions%rowtype;
  v_order payment_orders%rowtype;
  v_calc jsonb;
  v_amount int;
  v_total int := 0;
  v_remaining bigint := 0;
  v_basis text := 'full_unused';
  v_cycle_end timestamptz;
  v_details jsonb := '[]'::jsonb;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 200 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;

  -- 같은 키 재요청: 저장된 접수를 그대로 돌려준다(금액 재계산 없음).
  select * into v_term from basic_terminations where idempotency_key = p_idempotency_key;
  if found then
    if v_term.user_id is distinct from p_user then
      return jsonb_build_object('outcome', 'key_conflict');
    end if;
    return public.billing_termination_view(v_term.id, 'existing');
  end if;

  select * into v_sub from subscriptions
   where user_id = p_user and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
   for update;
  if not found then
    -- 다른 키 연타: 가장 최근 구독이 이미 즉시 해지됐으면 그 접수를 돌려준다(환불은 한 번뿐).
    select * into v_latest from subscriptions where user_id = p_user order by created_at desc limit 1;
    if found and v_latest.status = 'refunded' and v_latest.cancel_source = 'user_refund' then
      select * into v_term from basic_terminations where subscription_id = v_latest.id;
      if found then
        return public.billing_termination_view(v_term.id, 'already');
      end if;
    end if;
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_sub.provider <> 'toss' then
    return jsonb_build_object('outcome', 'managed_by_app_store');
  end if;
  if v_sub.status = 'incomplete' or v_sub.current_period_end is null or p_now >= v_sub.current_period_end then
    return jsonb_build_object('outcome', 'not_cancellable');
  end if;

  -- 회차 주문 잠금(billing_request_refund·billing_apply_refund와 같은 주문 잠금으로 직렬화).
  perform 1 from payment_orders
   where subscription_id = v_sub.id and status in ('paid', 'partial_canceled') and period_end > p_now
   order by period_start
   for update;
  if not found then
    return jsonb_build_object('outcome', 'no_paid_cycle');
  end if;
  if exists (
    select 1 from payment_refunds r join payment_orders o on o.id = r.payment_order_id
     where o.subscription_id = v_sub.id and r.status in ('requested', 'unknown')
  ) then
    return jsonb_build_object('outcome', 'refund_in_progress');
  end if;

  begin
    insert into basic_terminations (user_id, subscription_id, idempotency_key, requested_at, basis)
    values (p_user, v_sub.id, p_idempotency_key, p_now, 'full_unused')
    returning * into v_term;
  exception when unique_violation then
    select * into v_term from basic_terminations where idempotency_key = p_idempotency_key;
    if found and v_term.user_id is not distinct from p_user then
      return public.billing_termination_view(v_term.id, 'existing');
    end if;
    select * into v_term from basic_terminations where subscription_id = v_sub.id;
    if found then
      return public.billing_termination_view(v_term.id, 'already');
    end if;
    return jsonb_build_object('outcome', 'key_conflict');
  end;

  for v_order in
    select * from payment_orders
     where subscription_id = v_sub.id and status in ('paid', 'partial_canceled') and period_end > p_now
     order by period_start
  loop
    v_calc := public.billing_basic_cycle_refund(
      v_order.period_start, v_order.period_end, v_order.paid_at,
      coalesce(v_order.approved_amount, v_order.amount), v_order.canceled_amount,
      v_order.first_paid_use_at, p_now);
    v_amount := (v_calc ->> 'amount')::int;
    if v_calc ->> 'basis' = 'prorated' then
      v_basis := 'prorated';
    end if;
    v_remaining := v_remaining + (v_calc ->> 'remaining_seconds')::bigint;
    v_cycle_end := greatest(v_cycle_end, v_order.period_end);
    v_details := v_details || jsonb_build_array(v_calc || jsonb_build_object('order_uuid', v_order.id, 'order_id', v_order.order_id));
    if v_amount > 0 then
      insert into payment_refunds (payment_order_id, amount, reason, requested_by, entitlement_action, idempotency_key, status, termination_id)
      values (v_order.id, v_amount,
              case when v_calc ->> 'basis' = 'full_unused' then '7일 미사용 전액 환불(즉시 중도해지)' else '즉시 중도해지 잔여기간 환불' end,
              'user:' || p_user::text, 'none', 'ur_' || v_term.id::text || '_' || v_order.order_id, 'requested', v_term.id);
      v_total := v_total + v_amount;
    end if;
  end loop;

  update basic_terminations
     set total_amount = v_total, basis = v_basis, remaining_seconds = v_remaining, cycle_end = v_cycle_end, details = v_details
   where id = v_term.id;

  -- Basic 권한 종료 + 다음 결제 중단. 환불 행 entitlement_action은 none(권한은 여기서 이미 끝났다).
  update subscriptions
     set status = 'refunded',
         refunded_at = p_now,
         cancel_requested_at = p_now,
         cancel_source = 'user_refund',
         next_billing_at = null
   where id = v_sub.id;

  return public.billing_termination_view(v_term.id, 'created');
end;
$$;

-- 회차별 첫 유료 이용 기록: 진행 중 토스 구독의 지금 회차(period_start <= p_now < period_end) 주문에 처음 한 번만 쓴다.
-- 서버가 basic_active 판정 + AI 결과 성공 제공 뒤에만 부른다(크레딧·체험·무료 운영 요청은 부르지 않는다).
-- recorded: 이번 호출이 기록했는지. period_end: 그 회차 끝(서버 메모리 중복 호출 억제용). 대상 주문이 없으면 둘 다 false/null.
create or replace function public.billing_record_first_paid_use(p_user uuid, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
begin
  select o.* into v_order
    from payment_orders o
    join subscriptions s on s.id = o.subscription_id
   where s.user_id = p_user
     and s.provider = 'toss'
     and s.status in ('active', 'cancel_scheduled', 'past_due')
     and o.status in ('paid', 'partial_canceled')
     and o.period_start <= p_now
     and o.period_end > p_now
   order by o.period_start desc
   limit 1;
  if not found then
    return jsonb_build_object('recorded', false, 'period_end', null);
  end if;
  update payment_orders set first_paid_use_at = p_now where id = v_order.id and first_paid_use_at is null;
  return jsonb_build_object('recorded', found, 'order_uuid', v_order.id, 'period_end', v_order.period_end);
end;
$$;

revoke execute on function public.billing_full_refund_deadline(timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_basic_cycle_refund(timestamptz, timestamptz, timestamptz, int, int, timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_termination_view(uuid, text) from public, anon, authenticated;
revoke execute on function public.billing_user_terminate_and_refund(uuid, timestamptz, text) from public, anon, authenticated;
revoke execute on function public.billing_record_first_paid_use(uuid, timestamptz) from public, anon, authenticated;

grant execute on function public.billing_full_refund_deadline(timestamptz) to service_role;
grant execute on function public.billing_basic_cycle_refund(timestamptz, timestamptz, timestamptz, int, int, timestamptz, timestamptz) to service_role;
grant execute on function public.billing_termination_view(uuid, text) to service_role;
grant execute on function public.billing_user_terminate_and_refund(uuid, timestamptz, text) to service_role;
grant execute on function public.billing_record_first_paid_use(uuid, timestamptz) to service_role;

commit;

-- 적용 뒤 확인(SQL Editor에서 따로 실행):
--   select column_name from information_schema.columns where table_name = 'payment_orders' and column_name = 'first_paid_use_at';  -- 1행
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'subscriptions_cancel_source_check';                      -- user_refund 포함
--   select relrowsecurity from pg_class where relname = 'basic_terminations';                                                     -- true
--   select public.billing_full_refund_deadline('2026-12-01T15:00:00Z');   -- 2026-12-02 KST 결제 → 2026-12-09 15:00:00+00 (= 12/10 00:00 KST)
--   select has_function_privilege('authenticated', 'public.billing_user_terminate_and_refund(uuid, timestamptz, text)', 'execute'); -- false
