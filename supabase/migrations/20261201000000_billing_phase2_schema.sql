-- 결제·구독 Phase 2: 구독 신청·첫 결제·연령 신고·보호자 동의 스키마
-- 기준: docs/prd/L1_BILLING.md §4.2·§4.5·§6.1·§6.5·§7·§8, 계획 .omc/plans/billing_phase2.md "DB"·F3·F4·F11
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 20261124000000_billing_phase1_schema.sql → 20261124000100_billing_phase1_backfill.sql 적용 완료.
-- 적용 순서: 이 파일 → supabase/checks/billing_phase2_verify.sql → API 배포 → 웹 배포 (docs/DEPLOYMENT.md "결제·구독 Phase 2 적용")
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function,
-- 제약은 pg_constraint 확인 뒤 추가, drop trigger if exists.
-- 1단계 파일은 고치지 않는다(F5). 1단계 제약 하나(subscriptions_toss_anchor_after_first_payment)만 이 파일에서 다시 만든다 — 아래 설명.
--
-- 새 billing_settings 컬럼(checkout_opens_at·paid_terms_version·refund_policy_version·refund_notice)이 모두 null이므로
-- 이 파일을 적용해도 결제는 열리지 않는다(Q-O1 — 기본 닫힘). 여는 절차는 docs/DEPLOYMENT.md.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_settings: 결제 열기 스위치(DB 쪽)와 고지 문구·약관 버전. 모두 null 기본 = 닫힘.
-- 서버는 1단계 설정 조회(select 문자열 불변, F2)와 별도로 이 컬럼만 따로 읽는다(getCheckoutSettings).
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_settings add column if not exists checkout_opens_at timestamptz;
alter table billing_settings add column if not exists paid_terms_version text;
alter table billing_settings add column if not exists refund_policy_version text;
alter table billing_settings add column if not exists refund_notice text;
alter table billing_settings add column if not exists refund_policy_url text;

-- ───────────────────────────────────────────────────────────────────────────
-- profiles: 연령 자기 신고(§4.5 1단계). 미성년 → 성인 재신고는 서버가 409로 막는다(Q-O3).
-- ───────────────────────────────────────────────────────────────────────────
alter table profiles add column if not exists age_declaration text;
alter table profiles add column if not exists age_declared_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_age_declaration_check') then
    alter table profiles add constraint profiles_age_declaration_check
      check (age_declaration in ('adult_19_plus', 'minor_under_19'));
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- subscriptions: 1단계 제약 보정(F11).
-- 1단계 제약은 "토스 구독은 incomplete가 아니면 결제 기준일이 있어야 한다"였다. 그런데 첫 결제를 못 한 incomplete 구독을
-- 보호자 철회로 expired로 바꾸면(F11) 결제 기준일이 없는 expired 행이 생겨 이 제약에 걸린다.
-- 결제 기준일 없이 끝난 구독(expired)도 허용하도록 같은 이름으로 다시 만든다. active·cancel_scheduled·past_due는 그대로 필수.
-- ───────────────────────────────────────────────────────────────────────────
alter table subscriptions drop constraint if exists subscriptions_toss_anchor_after_first_payment;
alter table subscriptions add constraint subscriptions_toss_anchor_after_first_payment
  check (provider <> 'toss' or status in ('incomplete', 'expired') or billing_anchor_day is not null);

-- ───────────────────────────────────────────────────────────────────────────
-- guardian_consents: 철회 토큰(해시만), 재발송 횟수·시각, 이름 대조 실패 횟수, 화면 표시용 마스킹 연락처, 철회 증빙.
-- guardian_contact(원문 이메일)는 애플리케이션 레벨 AES-GCM 암호문(v1:iv:tag:ct)으로 저장한다(1단계 컬럼 그대로).
-- ───────────────────────────────────────────────────────────────────────────
alter table guardian_consents add column if not exists revoke_token_hash text;
alter table guardian_consents add column if not exists send_count int not null default 0;
alter table guardian_consents add column if not exists last_sent_at timestamptz;
alter table guardian_consents add column if not exists name_attempts int not null default 0;
alter table guardian_consents add column if not exists guardian_contact_masked text;
alter table guardian_consents add column if not exists revoked_ip text;
alter table guardian_consents add column if not exists revoked_user_agent text;

create unique index if not exists guardian_consents_revoke_token_hash_key
  on guardian_consents (revoke_token_hash)
  where revoke_token_hash is not null;
create index if not exists guardian_consents_user_id_idx on guardian_consents (user_id, created_at desc);

-- ───────────────────────────────────────────────────────────────────────────
-- payment_orders: 주문명 + 사용자별 진행 중 주문 1건(F3 — 이중 청구 방지 잠금).
-- supabase-js는 트랜잭션·advisory lock을 쓸 수 없으므로(F4) 잠금은 이 부분 고유 인덱스와 조건부 UPDATE로 한다.
-- ───────────────────────────────────────────────────────────────────────────
alter table payment_orders add column if not exists order_name text;

create unique index if not exists payment_orders_one_inflight_per_user
  on payment_orders (user_id)
  where status in ('pending', 'unknown');

-- ───────────────────────────────────────────────────────────────────────────
-- billing_checkout_sessions: 카드 등록창 한 번(start → successUrl → confirm)의 상태.
-- - 사용자당 열린 세션(started·confirming) 1개(부분 고유 인덱스) — 세션 CAS 잠금(§1.3-3).
-- - auth_key_hash: successUrl의 authKey sha256(hex). 같은 authKey 재방문은 토스를 다시 부르지 않고 result를 돌려준다(§1.3-4).
-- - result: 화면용으로 정리한 결과(outcome·기간·카드 마스킹). 빌링키·authKey·토스 원문은 넣지 않는다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists billing_checkout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  consent_id uuid not null references subscription_consents(id) on delete restrict,
  kind text not null check (kind in ('initial', 'retry_new_card')),
  status text not null default 'started'
    check (status in ('started', 'confirming', 'succeeded', 'payment_failed', 'processing', 'auth_failed', 'superseded', 'expired')),
  auth_key_hash text unique,
  billing_method_id uuid references billing_methods(id) on delete restrict,
  subscription_id uuid references subscriptions(id) on delete restrict,
  payment_order_id uuid references payment_orders(id) on delete restrict,
  result jsonb,
  expires_at timestamptz not null default (now() + interval '60 minutes'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists billing_checkout_sessions_one_open_per_user
  on billing_checkout_sessions (user_id)
  where status in ('started', 'confirming');
create index if not exists billing_checkout_sessions_order_idx on billing_checkout_sessions (payment_order_id);

drop trigger if exists billing_checkout_sessions_set_updated_at on billing_checkout_sessions;
create trigger billing_checkout_sessions_set_updated_at
  before update on billing_checkout_sessions
  for each row execute function public.billing_set_updated_at();

-- 서버 전용(L1 §7.2): RLS on + anon/authenticated 권한 회수 + 정책 없음.
alter table public.billing_checkout_sessions enable row level security;
revoke all on table public.billing_checkout_sessions from anon, authenticated;
grant all on table public.billing_checkout_sessions to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- RPC (F4): 여러 행을 한 번에 바꾸는 상태 전이(와 원자적 증가). 함수 하나 = 트랜잭션 하나.
-- security definer + search_path 고정, 실행 권한은 service_role만(public·anon·authenticated 회수).
-- 토스 호출은 RPC 밖에서 끝낸 뒤 결과만 넘긴다 — 토스 호출 중에 잠금을 잡지 않는다.
-- ───────────────────────────────────────────────────────────────────────────

-- 첫 결제(또는 incomplete 재결제) 승인 반영: 주문 pending|unknown → paid(조건부, 0행이면 이미 처리됨 → 현재 상태만 돌려준다),
-- 시도 done, 구독 incomplete → active(기간·결제 기준일·next_billing_at = period_end − 1일), 세션 succeeded.
create or replace function public.billing_apply_initial_payment(
  p_order uuid,
  p_payment_key text,
  p_approved_at timestamptz,
  p_period_end timestamptz,
  p_anchor_day int,
  p_attempt jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order payment_orders%rowtype;
  v_current text;
  v_activated boolean;
begin
  update payment_orders
     set status = 'paid',
         paid_at = coalesce(p_approved_at, now()),
         period_end = p_period_end
   where id = p_order
     and status in ('pending', 'unknown')
  returning * into v_order;

  if not found then
    select status into v_current from payment_orders where id = p_order;
    return jsonb_build_object('applied', false, 'order_status', v_current);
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
       and payment_order_id = p_order;
  end if;

  update subscriptions
     set status = 'active',
         current_period_start = v_order.period_start,
         current_period_end = p_period_end,
         billing_anchor_day = p_anchor_day,
         next_billing_at = p_period_end - interval '1 day',
         cancel_requested_at = null
   where id = v_order.subscription_id
     and provider = 'toss'
     and status = 'incomplete';
  v_activated := found;

  update billing_checkout_sessions
     set status = 'succeeded'
   where payment_order_id = p_order
     and status in ('confirming', 'processing');

  return jsonb_build_object(
    'applied', true,
    'order_status', 'paid',
    'subscription_activated', v_activated,
    'subscription_id', v_order.subscription_id,
    'current_period_end', p_period_end,
    'next_billing_at', p_period_end - interval '1 day'
  );
end;
$$;

-- 결제 실패 확정 반영: 주문 pending|unknown → failed(조건부), 시도 failed + 오류 코드, 세션 payment_failed. 구독은 incomplete 유지.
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
     set status = 'failed'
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

-- 보호자 결정: pending이고 만료 전인 토큰만(조건부). 승인이면 철회 토큰 해시를 함께 저장한다(원문은 저장하지 않는다).
create or replace function public.billing_guardian_decide(
  p_token_hash text,
  p_decision text,
  p_ip text,
  p_ua text,
  p_revoke_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
begin
  if p_decision not in ('approve', 'decline') then
    raise exception 'invalid decision' using errcode = '22023';
  end if;

  update guardian_consents
     set status = case when p_decision = 'approve' then 'approved' else 'declined' end,
         decided_at = now(),
         decided_ip = p_ip,
         decided_user_agent = p_ua,
         revoke_token_hash = case when p_decision = 'approve' then p_revoke_hash else null end
   where token_hash = p_token_hash
     and status = 'pending'
     and token_expires_at > now()
  returning id, status into v_id, v_status;

  if not found then
    select status into v_status from guardian_consents where token_hash = p_token_hash;
    return jsonb_build_object('applied', false, 'status', v_status);
  end if;

  return jsonb_build_object('applied', true, 'id', v_id, 'status', v_status);
end;
$$;

-- 보호자 철회(F11): approved → revoked. 진행 중 구독이 있으면
--   토스 active·past_due → cancel_scheduled(cancel_requested_at = now, next_billing_at = null, 이미 결제한 기간은 끝까지 이용)
--   토스 incomplete → expired
--   토스 cancel_scheduled → 그대로
--   Apple → 기록만(수풀잉이 해지할 수 없다, §4.5)
create or replace function public.billing_guardian_revoke(
  p_revoke_hash text,
  p_ip text,
  p_ua text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_user uuid;
  v_status text;
  v_sub subscriptions%rowtype;
  v_sub_status text;
begin
  update guardian_consents
     set status = 'revoked',
         revoked_at = now(),
         revoked_ip = p_ip,
         revoked_user_agent = p_ua
   where revoke_token_hash = p_revoke_hash
     and status = 'approved'
  returning id, user_id into v_id, v_user;

  if not found then
    select status into v_status from guardian_consents where revoke_token_hash = p_revoke_hash;
    return jsonb_build_object('applied', false, 'status', v_status);
  end if;

  select * into v_sub
    from subscriptions
   where user_id = v_user
     and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
   limit 1
   for update;

  if not found then
    return jsonb_build_object('applied', true, 'status', 'revoked', 'provider', null);
  end if;

  v_sub_status := v_sub.status;
  if v_sub.provider = 'toss' then
    if v_sub.status in ('active', 'past_due') then
      update subscriptions
         set status = 'cancel_scheduled', cancel_requested_at = now(), next_billing_at = null
       where id = v_sub.id;
      v_sub_status := 'cancel_scheduled';
    elsif v_sub.status = 'incomplete' then
      update subscriptions set status = 'expired', next_billing_at = null where id = v_sub.id;
      v_sub_status := 'expired';
    end if;
  end if;

  return jsonb_build_object(
    'applied', true,
    'status', 'revoked',
    'provider', v_sub.provider,
    'subscription_status', v_sub_status,
    'current_period_end', v_sub.current_period_end
  );
end;
$$;

-- 보호자 이름 불일치 1회 기록(Q-O4): name_attempts를 원자적으로 +1, p_max에 닿으면 같은 UPDATE로 expired.
-- 병렬 오답도 행 잠금으로 하나씩 센다(조건부 CAS로 하면 같은 값을 읽은 요청이 1회로 합쳐진다).
create or replace function public.billing_guardian_name_mismatch(p_id uuid, p_max int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_attempts int;
  v_status text;
begin
  update guardian_consents
     set name_attempts = name_attempts + 1,
         status = case when name_attempts + 1 >= p_max then 'expired' else status end
   where id = p_id
     and status = 'pending'
  returning name_attempts, status into v_attempts, v_status;

  if not found then
    select status into v_status from guardian_consents where id = p_id;
    return jsonb_build_object('applied', false, 'status', v_status);
  end if;

  return jsonb_build_object('applied', true, 'name_attempts', v_attempts, 'status', v_status);
end;
$$;

revoke execute on function public.billing_apply_initial_payment(uuid, text, timestamptz, timestamptz, int, jsonb) from public, anon, authenticated;
revoke execute on function public.billing_mark_payment_failed(uuid, jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.billing_guardian_decide(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.billing_guardian_revoke(text, text, text) from public, anon, authenticated;
revoke execute on function public.billing_guardian_name_mismatch(uuid, int) from public, anon, authenticated;
grant execute on function public.billing_apply_initial_payment(uuid, text, timestamptz, timestamptz, int, jsonb) to service_role;
grant execute on function public.billing_mark_payment_failed(uuid, jsonb, text, text) to service_role;
grant execute on function public.billing_guardian_decide(text, text, text, text, text) to service_role;
grant execute on function public.billing_guardian_revoke(text, text, text) to service_role;
grant execute on function public.billing_guardian_name_mismatch(uuid, int) to service_role;

commit;
