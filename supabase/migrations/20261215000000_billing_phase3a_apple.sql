-- 결제·구독 Phase 3A: Apple 인앱결제(App Store Server API·Notifications V2) 서버 연동 스키마
-- 기준: docs/prd/L1_BILLING.md §6A·§7·§8·§9 3A, 계획 .omc/plans/billing_phase3a.md §2(A2·A3·A4·A5·A10·A13)·§10(DA-1~DA-7 잠정 채택)
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 1단계 두 파일 → 20261201000000_billing_phase2_schema.sql → 20261208000000_billing_phase3_schema.sql 적용 완료.
-- 적용 순서: supabase/checks/billing_phase3a_verify.sql의 P0(사전 점검) → 이 파일 → 같은 verify 파일 V1~V9 → API 배포
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function,
-- 제약은 drop … if exists 뒤 다시 추가, 트리거는 drop trigger if exists 뒤 다시 만든다. 1·2·3단계 파일은 고치지 않는다.
--
-- 이 파일을 적용해도 Apple 구매는 열리지 않는다: billing_settings.apple_iap_enabled = false(1단계 기본값)가 유지되고
-- 서버 env APPLE_IAP_SERVER_ENABLED도 기본 닫힘이다(계획 §3.2). Apple API 호출은 RPC 밖(서버)에서 한다.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- P0 사전 점검: Apple 구독 행이 이미 있는데 연결(binding) 행이 없으면 백필이 먼저 필요하다. 운영에는 Apple 행이 없어야 정상이다.
-- 재실행(이 파일을 이미 적용한 뒤)에서는 모든 Apple 행에 binding이 있으므로 통과한다.
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  v_apple int;
  v_unbound int := 0;
begin
  select count(*) into v_apple from subscriptions where provider = 'apple';
  if v_apple > 0 then
    if to_regclass('public.apple_subscription_bindings') is null then
      v_unbound := v_apple;
    else
      execute 'select count(*) from subscriptions s where s.provider = ''apple''
                 and not exists (select 1 from apple_subscription_bindings b where b.original_transaction_id = s.apple_original_transaction_id)'
        into v_unbound;
    end if;
  end if;
  if v_unbound > 0 then
    raise exception 'billing phase3a pre-check failed: % apple subscriptions have no binding (backfill required)', v_unbound
      using errcode = 'P0001';
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- apple_subscription_bindings (A4): originalTransactionId → 사용자 연결. 한 번 연결되면 다른 사용자로 바꿀 수 없다.
-- 결제사 충돌로 구독 행을 만들지 못한 경우에도 연결은 남는다(다른 계정이 같은 otid를 가져가지 못하게).
-- user_id는 계정 삭제(FK set null)로만 null이 될 수 있고, null이 된 연결을 다른 사용자에게 다시 붙이는 것도 금지한다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists apple_subscription_bindings (
  original_transaction_id text primary key,
  user_id uuid references auth.users(id) on delete set null,
  app_account_token uuid,
  environment text not null check (environment in ('Production', 'Sandbox')),
  bound_via text not null check (bound_via in ('transaction', 'notification', 'reconcile')),
  bound_at timestamptz not null default now()
);

create index if not exists apple_bindings_user_idx on apple_subscription_bindings (user_id);

create or replace function public.billing_apple_bindings_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.original_transaction_id is distinct from old.original_transaction_id then
    raise exception 'apple binding original_transaction_id is immutable' using errcode = 'P0001';
  end if;
  if new.environment is distinct from old.environment then
    raise exception 'apple binding environment is immutable' using errcode = 'P0001';
  end if;
  -- user_id는 null로 바뀌는 것(계정 삭제 FK set null)만 허용한다. null → 다른 사용자, A → B 모두 금지.
  if new.user_id is distinct from old.user_id and new.user_id is not null then
    raise exception 'apple binding user_id cannot be reassigned' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists apple_bindings_immutable on apple_subscription_bindings;
create trigger apple_bindings_immutable
  before update on apple_subscription_bindings
  for each row execute function public.billing_apple_bindings_immutable();

-- ───────────────────────────────────────────────────────────────────────────
-- subscriptions (Apple 전용 컬럼)
-- - apple_synced_signed_at: 반영한 재조회 스냅샷의 서명 시각. 이보다 이른 스냅샷은 반영하지 않는다(순서 역전 방지).
-- - apple_status_code: App Store 구독 상태 1 Active, 2 Expired, 3 Billing Retry, 4 Billing Grace Period, 5 Revoked.
-- - attention: 운영 확인 표시(minor_without_guardian: 미성년 무동의 Apple 구독, other_provider_conflict: 재개 시 결제사 충돌).
-- ───────────────────────────────────────────────────────────────────────────
alter table subscriptions add column if not exists apple_synced_signed_at timestamptz;
alter table subscriptions add column if not exists apple_status_code smallint;
alter table subscriptions add column if not exists apple_grace_expires_at timestamptz;
alter table subscriptions add column if not exists apple_last_transaction_id text;
alter table subscriptions add column if not exists attention text;

alter table subscriptions drop constraint if exists subscriptions_apple_status_code_check;
alter table subscriptions add constraint subscriptions_apple_status_code_check
  check (apple_status_code is null or apple_status_code between 1 and 5);

alter table subscriptions drop constraint if exists subscriptions_attention_check;
alter table subscriptions add constraint subscriptions_attention_check
  check (attention is null or attention in ('minor_without_guardian', 'other_provider_conflict'));

-- A13: App Store에서 자동 갱신을 끈 해지 예약.
alter table subscriptions drop constraint if exists subscriptions_cancel_source_check;
alter table subscriptions add constraint subscriptions_cancel_source_check
  check (cancel_source is null or cancel_source in ('user', 'guardian_revoked', 'card_deleted', 'admin', 'app_store'));

-- 대사(진행 중 Apple 구독 전체 재조회)용.
create index if not exists subscriptions_apple_open_idx
  on subscriptions (updated_at)
  where provider = 'apple' and status in ('active', 'cancel_scheduled', 'past_due');

-- Apple 구독의 식별(otid·결제사)은 바꿀 수 없다. user_id는 계정 삭제(null)로만 바뀐다. 토스 행을 Apple로 바꾸는 것도 금지.
create or replace function public.billing_subscriptions_apple_identity_immutable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.provider = 'apple' then
    if new.provider is distinct from old.provider
       or new.apple_original_transaction_id is distinct from old.apple_original_transaction_id then
      raise exception 'apple subscription identity is immutable' using errcode = 'P0001';
    end if;
    if new.user_id is distinct from old.user_id and new.user_id is not null then
      raise exception 'apple subscription user_id cannot be reassigned' using errcode = 'P0001';
    end if;
  elsif new.provider = 'apple' then
    raise exception 'subscription provider cannot change to apple' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists subscriptions_apple_identity_immutable on subscriptions;
create trigger subscriptions_apple_identity_immutable
  before update on subscriptions
  for each row execute function public.billing_subscriptions_apple_identity_immutable();

-- ───────────────────────────────────────────────────────────────────────────
-- apple_transactions (A2)
-- ───────────────────────────────────────────────────────────────────────────
alter table apple_transactions add column if not exists status text not null default 'paid';
alter table apple_transactions add column if not exists signed_date timestamptz;
alter table apple_transactions add column if not exists transaction_reason text;
alter table apple_transactions add column if not exists web_order_line_item_id text;
alter table apple_transactions add column if not exists in_app_ownership_type text;
alter table apple_transactions add column if not exists entitlement_note text;
alter table apple_transactions add column if not exists updated_at timestamptz not null default now();

alter table apple_transactions drop constraint if exists apple_transactions_status_check;
alter table apple_transactions add constraint apple_transactions_status_check
  check (status in ('paid', 'refunded', 'revoked'));

alter table apple_transactions drop constraint if exists apple_transactions_entitlement_note_check;
alter table apple_transactions add constraint apple_transactions_entitlement_note_check
  check (entitlement_note is null or entitlement_note in
    ('sandbox_not_allowed', 'other_provider_conflict', 'other_apple_subscription', 'owned_by_other_user', 'unbound'));

comment on column apple_transactions.price is
  '통화 기본 단위 정수(KRW면 원). Apple price(1/1000 단위, milliunits)를 서버가 1000으로 나눠 반올림해 저장한다. 원래 값은 raw_payload.price.';

drop trigger if exists apple_transactions_set_updated_at on apple_transactions;
create trigger apple_transactions_set_updated_at
  before update on apple_transactions
  for each row execute function public.billing_set_updated_at();

-- 결제내역 커서(purchase_date desc, id desc).
create index if not exists apple_transactions_user_purchase_idx on apple_transactions (user_id, purchase_date desc, id desc);

-- ───────────────────────────────────────────────────────────────────────────
-- apple_notifications (A3): 처리 잠금·재시도.
-- ───────────────────────────────────────────────────────────────────────────
alter table apple_notifications add column if not exists attempts int not null default 0;
alter table apple_notifications add column if not exists last_error text;
alter table apple_notifications add column if not exists next_attempt_at timestamptz;
alter table apple_notifications add column if not exists locked_until timestamptz;
alter table apple_notifications add column if not exists source text not null default 'webhook';
alter table apple_notifications add column if not exists outcome text;

alter table apple_notifications drop constraint if exists apple_notifications_status_check;
alter table apple_notifications add constraint apple_notifications_status_check
  check (status in ('received', 'processing', 'processed', 'failed', 'ignored'));

alter table apple_notifications drop constraint if exists apple_notifications_source_check;
alter table apple_notifications add constraint apple_notifications_source_check
  check (source in ('webhook', 'history', 'test'));

create index if not exists apple_notifications_pending_idx
  on apple_notifications (status, next_attempt_at)
  where status in ('received', 'failed', 'processing');

-- ───────────────────────────────────────────────────────────────────────────
-- subscription_consents (A10): Apple 결제 전 고지 동의. StoreKit displayPrice(문자열)를 그대로 남긴다.
-- ───────────────────────────────────────────────────────────────────────────
alter table subscription_consents add column if not exists shown_display_price text;
alter table subscription_consents add column if not exists apple_product_id text;

alter table subscription_consents drop constraint if exists subscription_consents_apple_product_required;
alter table subscription_consents add constraint subscription_consents_apple_product_required
  check (provider <> 'apple' or apple_product_id is not null);

-- ───────────────────────────────────────────────────────────────────────────
-- 권한(L1 §7.2): 새 테이블은 서버 전용. RLS on + anon/authenticated 권한 회수 + 정책 없음.
-- ───────────────────────────────────────────────────────────────────────────
alter table public.apple_subscription_bindings enable row level security;
revoke all on table public.apple_subscription_bindings from anon, authenticated;
grant all on table public.apple_subscription_bindings to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- RPC: 함수 하나 = 트랜잭션 하나, security definer + search_path 고정, 실행은 service_role만.
-- ───────────────────────────────────────────────────────────────────────────

-- 알림 저장(notification_uuid 멱등). 이미 있으면 inserted=false와 현재 상태를 돌려준다.
create or replace function public.billing_apple_record_notification(
  p_uuid text,
  p_type text,
  p_subtype text,
  p_otid text,
  p_env text,
  p_signed_date timestamptz,
  p_payload jsonb,
  p_source text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text;
  v_inserted boolean := false;
begin
  insert into apple_notifications (notification_uuid, notification_type, subtype, original_transaction_id, environment, signed_date,
                                   raw_payload, source, status)
  values (p_uuid, p_type, p_subtype, p_otid, p_env, p_signed_date, p_payload, coalesce(p_source, 'webhook'), 'received')
  on conflict (notification_uuid) do nothing
  returning id, status into v_id, v_status;
  if v_id is not null then
    v_inserted := true;
  else
    select id, status into v_id, v_status from apple_notifications where notification_uuid = p_uuid;
  end if;
  return jsonb_build_object('inserted', v_inserted, 'id', v_id, 'status', v_status);
end;
$$;

-- 알림 처리 잠금(CAS). received·failed이고 재시도 시각이 됐고 시도 횟수가 남았거나, processing인데 잠금 TTL이 지났으면 잡는다.
-- 잠금이 지난 processing이 이미 시도 상한이면 failed로 고정하고 false를 돌려준다(영구 processing 방지).
create or replace function public.billing_apple_claim_notification(p_id uuid, p_now timestamptz, p_ttl_seconds int, p_max_attempts int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update apple_notifications
     set status = 'failed', locked_until = null, last_error = coalesce(last_error, 'lock_expired')
   where id = p_id and status = 'processing' and locked_until < p_now and attempts >= p_max_attempts;

  update apple_notifications
     set status = 'processing',
         attempts = attempts + 1,
         locked_until = p_now + make_interval(secs => greatest(p_ttl_seconds, 1))
   where id = p_id
     and attempts < p_max_attempts
     and (
       (status in ('received', 'failed') and coalesce(next_attempt_at, '-infinity'::timestamptz) <= p_now)
       or (status = 'processing' and locked_until < p_now)
     );
  return found;
end;
$$;

-- 알림 처리 종료: processing인 행만 바꾸고 잠금을 푼다. p_release_attempt=true면 시도 횟수를 되돌린다(Apple 429 — 다음 tick으로 미룸).
create or replace function public.billing_apple_finish_notification(
  p_id uuid,
  p_status text,
  p_outcome text,
  p_error text,
  p_next_attempt_at timestamptz,
  p_release_attempt boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_status not in ('processed', 'failed', 'ignored') then
    raise exception 'invalid finish status %', p_status using errcode = '22023';
  end if;
  update apple_notifications
     set status = p_status,
         outcome = p_outcome,
         last_error = p_error,
         next_attempt_at = p_next_attempt_at,
         locked_until = null,
         processed_at = case when p_status in ('processed', 'ignored') then now() else processed_at end,
         attempts = case when p_release_attempt then greatest(attempts - 1, 0) else attempts end
   where id = p_id and status = 'processing';
  return found;
end;
$$;

-- 재조회 스냅샷 반영(계획 §2.1 처리 순서 1~7). Apple API 호출·서명 검증은 서버에서 끝내고 결과만 넘긴다.
-- p_snapshot: {status, period_start, period_end, auto_renew, status_code, grace_expires_at, signed_at, last_transaction_id}
-- p_transactions: [{transaction_id, original_transaction_id, product_id, purchase_date, expires_date, price, currency, environment,
--                   revocation_date, revocation_reason, app_account_token, signed_date, transaction_reason, web_order_line_item_id,
--                   in_app_ownership_type, status, raw_payload}]
-- 반환 outcome: applied | stale | owned_by_other_user | sandbox_not_allowed | other_provider_conflict | other_apple_subscription
create or replace function public.billing_apple_apply_snapshot(
  p_user uuid,
  p_otid text,
  p_env text,
  p_product text,
  p_app_account_token uuid,
  p_bound_via text,
  p_snapshot jsonb,
  p_transactions jsonb,
  p_allow_entitlement boolean,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_binding apple_subscription_bindings%rowtype;
  v_sub subscriptions%rowtype;
  v_open subscriptions%rowtype;
  v_has_sub boolean := false;
  v_tx jsonb;
  v_owner uuid;
  v_note text;
  v_outcome text := 'applied';
  v_prev text;
  v_inflight int;
  v_status text := p_snapshot->>'status';
  v_start timestamptz := nullif(p_snapshot->>'period_start', '')::timestamptz;
  v_end timestamptz := nullif(p_snapshot->>'period_end', '')::timestamptz;
  v_signed timestamptz := nullif(p_snapshot->>'signed_at', '')::timestamptz;
  v_auto boolean := (p_snapshot->>'auto_renew')::boolean;
  v_code smallint := nullif(p_snapshot->>'status_code', '')::smallint;
  v_grace timestamptz := nullif(p_snapshot->>'grace_expires_at', '')::timestamptz;
  v_last_tx text := p_snapshot->>'last_transaction_id';
begin
  if v_status is null or v_status not in ('active', 'cancel_scheduled', 'past_due', 'expired', 'refunded') then
    raise exception 'invalid apple snapshot status %', v_status using errcode = '22023';
  end if;
  if p_env not in ('Production', 'Sandbox') then
    raise exception 'invalid apple environment %', p_env using errcode = '22023';
  end if;
  if v_signed is null then
    raise exception 'apple snapshot signed_at is required' using errcode = '22023';
  end if;
  -- 환불 시각이 구매 시각과 같을 때 subscriptions_period_order 위반을 막는다.
  if v_start is not null and v_end is not null and v_end <= v_start then
    v_end := v_start + interval '1 millisecond';
  end if;

  -- 1. binding: 처음 연결이면 만들고, 있으면 잠근다. 다른 사용자(또는 계정 삭제로 null)면 반영하지 않는다.
  insert into apple_subscription_bindings (original_transaction_id, user_id, app_account_token, environment, bound_via)
  values (p_otid, p_user, p_app_account_token, p_env, p_bound_via)
  on conflict (original_transaction_id) do nothing;
  select * into v_binding from apple_subscription_bindings where original_transaction_id = p_otid for update;
  if v_binding.environment <> p_env then
    raise exception 'apple binding environment mismatch' using errcode = 'P0001';
  end if;

  if v_binding.user_id is null or v_binding.user_id <> p_user then
    v_outcome := 'owned_by_other_user';
  elsif not p_allow_entitlement then
    -- 3. 샌드박스 차단(허용 목록 밖): 거래는 저장하지만 구독은 바꾸지 않는다.
    v_outcome := 'sandbox_not_allowed';
  end if;
  v_owner := case when v_outcome = 'owned_by_other_user' then null else p_user end;

  if v_outcome = 'applied' then
    select * into v_sub from subscriptions where apple_original_transaction_id = p_otid for update;
    v_has_sub := found;
    if v_has_sub then
      -- 4. Apple 행이 이미 있다.
      v_prev := v_sub.status;
      if v_sub.apple_synced_signed_at is not null and v_signed < v_sub.apple_synced_signed_at then
        v_outcome := 'stale';
      else
        begin
          update subscriptions
             set status = v_status,
                 current_period_start = coalesce(v_start, current_period_start),
                 current_period_end = coalesce(v_end, current_period_end),
                 apple_auto_renew = v_auto,
                 apple_status_code = v_code,
                 apple_grace_expires_at = v_grace,
                 apple_environment = p_env,
                 apple_product_id = p_product,
                 apple_last_transaction_id = v_last_tx,
                 apple_synced_signed_at = v_signed,
                 cancel_requested_at = case
                   when v_status = 'cancel_scheduled' and v_sub.status <> 'cancel_scheduled' then p_now
                   when v_status = 'active' then null
                   else cancel_requested_at end,
                 cancel_source = case
                   when v_status = 'cancel_scheduled' then 'app_store'
                   when v_status = 'active' then null
                   else cancel_source end,
                 refunded_at = case
                   when v_status = 'refunded' and v_sub.status <> 'refunded' then p_now
                   when v_status <> 'refunded' then null
                   else refunded_at end,
                 attention = case when attention = 'other_provider_conflict' then null else attention end
           where id = v_sub.id
          returning * into v_sub;
        exception when unique_violation then
          -- 닫힌 Apple 행이 다시 열리려는데 다른 진행 중 구독(토스)이 있다 → 상태는 그대로 두고 표시만 한다.
          update subscriptions set attention = 'other_provider_conflict' where id = v_sub.id returning * into v_sub;
          v_outcome := 'other_provider_conflict';
        end;
      end if;
    else
      -- 5. Apple 행이 없다. 닫힌 스냅샷(expired·refunded)은 진행 중 구독과 충돌하지 않으므로 이력용 행을 바로 만든다.
      if v_status in ('active', 'cancel_scheduled', 'past_due') then
        select * into v_open from subscriptions
         where user_id = p_user and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
         for update;
        if found then
          if v_open.provider = 'toss' and v_open.status = 'incomplete' then
            select count(*) into v_inflight from payment_orders
             where user_id = p_user and status in ('pending', 'unknown');
            if v_inflight = 0 then
              -- DA-3: 첫 결제를 못 한 토스 incomplete(진행 중 주문 없음)는 끝내고 Apple을 활성화한다.
              update subscriptions set status = 'expired' where id = v_open.id;
            else
              v_outcome := 'other_provider_conflict';
            end if;
          elsif v_open.provider = 'toss' then
            v_outcome := 'other_provider_conflict';
          else
            v_outcome := 'other_apple_subscription';
          end if;
        end if;
      end if;
      if v_outcome = 'applied' then
        begin
          insert into subscriptions (user_id, plan_id, provider, status, current_period_start, current_period_end,
                                     apple_original_transaction_id, apple_product_id, apple_environment, apple_auto_renew,
                                     apple_status_code, apple_grace_expires_at, apple_last_transaction_id, apple_synced_signed_at,
                                     cancel_requested_at, cancel_source, refunded_at)
          values (p_user, 'basic_monthly', 'apple', v_status, v_start, v_end,
                  p_otid, p_product, p_env, v_auto,
                  v_code, v_grace, v_last_tx, v_signed,
                  case when v_status = 'cancel_scheduled' then p_now end,
                  case when v_status = 'cancel_scheduled' then 'app_store' end,
                  case when v_status = 'refunded' then p_now end)
          returning * into v_sub;
          v_has_sub := true;
        exception when unique_violation then
          -- 동시에 다른 진행 중 구독이 생겼다(경쟁). 이긴 쪽이 다른 Apple otid면 other_apple_subscription, 토스면 other_provider_conflict.
          select * into v_open from subscriptions
           where user_id = p_user and status in ('incomplete', 'active', 'cancel_scheduled', 'past_due')
           limit 1;
          v_outcome := case when found and v_open.provider = 'apple' then 'other_apple_subscription' else 'other_provider_conflict' end;
        end;
      end if;
    end if;
  end if;

  v_note := case when v_outcome in ('applied', 'stale') then null else v_outcome end;

  -- 2. 거래 upsert. user_id·original_transaction_id는 갱신하지 않는다(불변). 더 늦게 서명된 정보만 덮어쓴다.
  --    owned_by_other_user(호출자가 소유자가 아님)면 이미 있는 소유자 거래 행은 **전혀 바꾸지 않는다**(새 거래만 user_id null로 남긴다).
  for v_tx in select value from jsonb_array_elements(coalesce(p_transactions, '[]'::jsonb))
  loop
    if v_tx->>'original_transaction_id' is distinct from p_otid then
      raise exception 'apple transaction belongs to another original transaction' using errcode = '22023';
    end if;
    insert into apple_transactions (transaction_id, original_transaction_id, user_id, subscription_id, product_id, purchase_date,
                                    expires_date, price, currency, environment, revocation_date, revocation_reason,
                                    app_account_token, raw_payload, status, signed_date, transaction_reason,
                                    web_order_line_item_id, in_app_ownership_type, entitlement_note)
    values (v_tx->>'transaction_id', p_otid, v_owner, case when v_has_sub and v_note is null then v_sub.id end,
            v_tx->>'product_id', nullif(v_tx->>'purchase_date', '')::timestamptz,
            nullif(v_tx->>'expires_date', '')::timestamptz, nullif(v_tx->>'price', '')::int, v_tx->>'currency', p_env,
            nullif(v_tx->>'revocation_date', '')::timestamptz, v_tx->>'revocation_reason',
            nullif(v_tx->>'app_account_token', '')::uuid, v_tx->'raw_payload', coalesce(v_tx->>'status', 'paid'),
            nullif(v_tx->>'signed_date', '')::timestamptz, v_tx->>'transaction_reason',
            v_tx->>'web_order_line_item_id', v_tx->>'in_app_ownership_type', v_note)
    on conflict (transaction_id) do update
       set status = excluded.status,
           expires_date = excluded.expires_date,
           revocation_date = excluded.revocation_date,
           revocation_reason = excluded.revocation_reason,
           raw_payload = excluded.raw_payload,
           signed_date = excluded.signed_date,
           price = coalesce(excluded.price, apple_transactions.price),
           currency = coalesce(excluded.currency, apple_transactions.currency),
           entitlement_note = excluded.entitlement_note,
           subscription_id = coalesce(excluded.subscription_id, apple_transactions.subscription_id)
     where v_outcome <> 'owned_by_other_user'
       and (apple_transactions.signed_date is null or excluded.signed_date >= apple_transactions.signed_date);
  end loop;

  -- 6. 반영됐으면 같은 otid의 거래들에 구독을 연결하고, 보류 표시(충돌·샌드박스)를 지운다.
  if v_outcome = 'applied' and v_has_sub then
    update apple_transactions
       set subscription_id = v_sub.id,
           entitlement_note = null
     where original_transaction_id = p_otid
       and (subscription_id is null or entitlement_note is not null)
       and coalesce(entitlement_note, '') <> 'owned_by_other_user';
  end if;

  return jsonb_build_object(
    'outcome', v_outcome,
    'subscription_id', case when v_has_sub then v_sub.id end,
    'previous_status', v_prev,
    'status', case when v_has_sub then v_sub.status end,
    'current_period_end', case when v_has_sub then v_sub.current_period_end end,
    'attention', case when v_has_sub then v_sub.attention end
  );
end;
$$;

revoke execute on function public.billing_apple_record_notification(text, text, text, text, text, timestamptz, jsonb, text) from public, anon, authenticated;
revoke execute on function public.billing_apple_claim_notification(uuid, timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.billing_apple_finish_notification(uuid, text, text, text, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.billing_apple_apply_snapshot(uuid, text, text, text, uuid, text, jsonb, jsonb, boolean, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_apple_bindings_immutable() from public, anon, authenticated;
revoke execute on function public.billing_subscriptions_apple_identity_immutable() from public, anon, authenticated;

grant execute on function public.billing_apple_record_notification(text, text, text, text, text, timestamptz, jsonb, text) to service_role;
grant execute on function public.billing_apple_claim_notification(uuid, timestamptz, int, int) to service_role;
grant execute on function public.billing_apple_finish_notification(uuid, text, text, text, timestamptz, boolean) to service_role;
grant execute on function public.billing_apple_apply_snapshot(uuid, text, text, text, uuid, text, jsonb, jsonb, boolean, timestamptz) to service_role;

commit;
