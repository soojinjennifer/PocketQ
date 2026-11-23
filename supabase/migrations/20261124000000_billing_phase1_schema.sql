-- 결제·구독 Phase 1 (1/2): 스키마 — billing_settings·plans·결제 테이블·profiles 확장·RLS·가입 트리거 교체
-- 기준: docs/prd/L1_BILLING.md §3.2·§3.3·§3.4·§7.1·§7.2, 계획 .omc/plans/billing_phase1.md A-1
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- (이 저장소에는 supabase CLI가 없으므로 파일만 관리하고 실행은 오너가 직접 한다.)
-- 적용 순서: 이 파일 → 20261124000100_billing_phase1_backfill.sql → supabase/checks/billing_phase1_verify.sql
--           → API 배포 → 웹 배포 (docs/DEPLOYMENT.md "결제·구독 Phase 1 적용")
--
-- 재실행 안전: create table/index if not exists, create or replace function, drop trigger/policy if exists,
-- add column if not exists, 설정·요금 행은 on conflict do nothing(이미 바꾼 운영 값을 덮어쓰지 않는다).
--
-- 이 파일은 profiles 기존 값(trial_ends_at)을 바꾸지 않는다. 기존 회원 백필은 다음 파일이 한다.
-- trial_started_at·trial_source의 not null은 백필이 끝난 뒤 다음 파일에서 건다.

-- 한 트랜잭션: 중간에 오류가 나면 전체가 롤백된다(백필 파일과 같은 방식).
begin;

-- ───────────────────────────────────────────────────────────────────────────
-- 공통: updated_at 자동 갱신
-- ───────────────────────────────────────────────────────────────────────────
create or replace function public.billing_set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_settings (전역 1행)
-- 초기값: 무료 운영 2026-11-02 00:00 KST ~ 2026-12-30 00:00 KST(반열린 구간), paid_mode false(O1 — 12/29 최종
-- 점검 때 오너가 true로 바꾼다), 체험 7일, 경과 조치 30일, 약관 v1.1 시행 2026-10-29 00:00 KST, Apple 결제 off.
-- 서버(apps/api billingRepository)는 이 값을 60초마다 다시 읽는다. 행이 없거나 읽지 못하면 같은 값의 코드 기본값
-- (apps/api/src/modules/billing/billingSettings.ts DEFAULT_BILLING_SETTINGS)을 쓴다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists billing_settings (
  id boolean primary key default true check (id),
  open_promo_start_at timestamptz not null,
  open_promo_end_at timestamptz not null,
  paid_mode_enabled boolean not null default false,
  trial_days int not null default 7 check (trial_days > 0),
  legacy_trial_days int not null default 30 check (legacy_trial_days > 0),
  trial_7d_effective_at timestamptz not null,
  apple_iap_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint billing_settings_promo_range check (open_promo_end_at > open_promo_start_at)
);

insert into billing_settings (
  id, open_promo_start_at, open_promo_end_at, paid_mode_enabled,
  trial_days, legacy_trial_days, trial_7d_effective_at, apple_iap_enabled
) values (
  true, '2026-11-02 00:00+09', '2026-12-30 00:00+09', false,
  7, 30, '2026-10-29 00:00+09', false
)
on conflict (id) do nothing;

drop trigger if exists billing_settings_set_updated_at on billing_settings;
create trigger billing_settings_set_updated_at
  before update on billing_settings
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- plans
-- usage_limits(O7): Basic 제공량은 현재 무료 한도와 같다 — 분당 30회(RATE_LIMIT_MAX 기본값), 인식 일 10회(소프트).
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists plans (
  id text primary key,
  name text not null,
  currency text not null default 'KRW',
  amount int not null check (amount > 0),
  apple_product_id text,
  -- interval은 SQL 키워드라 따옴표로 감싼다(컬럼 이름은 그대로 interval).
  "interval" text not null check ("interval" in ('month')),
  usage_limits jsonb not null default '{}'::jsonb,
  is_active boolean not null default true
);

insert into plans (id, name, currency, amount, apple_product_id, "interval", usage_limits, is_active)
values ('basic_monthly', 'Basic', 'KRW', 27000, null, 'month', '{"rpm":30,"recognize_daily_soft":10}'::jsonb, true)
on conflict (id) do nothing;

-- ───────────────────────────────────────────────────────────────────────────
-- profiles 확장 (기존 테이블, PK는 id — PRD의 user_id와 같은 값)
-- customer_key(O5): 컬럼만 만든다. 값 생성(UUID v4)은 Phase 2.
-- ───────────────────────────────────────────────────────────────────────────
alter table profiles add column if not exists trial_started_at timestamptz;
alter table profiles add column if not exists trial_source text;
alter table profiles add column if not exists customer_key text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_trial_source_check') then
    alter table profiles add constraint profiles_trial_source_check
      check (trial_source in ('terms_v1_30d', 'signup_7d'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_customer_key_key') then
    alter table profiles add constraint profiles_customer_key_key unique (customer_key);
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- billing_methods (토스 빌링키)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists billing_methods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  billing_key_encrypted text not null,
  card_company text,
  card_number_masked text,
  card_type text,
  status text not null default 'active' check (status in ('active', 'replaced', 'deleted')),
  created_at timestamptz not null default now()
);

create index if not exists billing_methods_user_id_idx on billing_methods (user_id);

-- ───────────────────────────────────────────────────────────────────────────
-- subscriptions (결제사 공통)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  plan_id text not null references plans(id) on delete restrict,
  provider text not null default 'toss' check (provider in ('toss', 'apple')),
  status text not null check (status in ('incomplete', 'active', 'cancel_scheduled', 'past_due', 'expired', 'refunded')),
  billing_anchor_day int check (billing_anchor_day between 1 and 31),
  current_period_start timestamptz,
  current_period_end timestamptz,
  next_billing_at timestamptz,
  cancel_requested_at timestamptz,
  billing_method_id uuid references billing_methods(id) on delete restrict,
  apple_original_transaction_id text unique,
  apple_product_id text,
  apple_environment text check (apple_environment in ('Production', 'Sandbox')),
  apple_auto_renew boolean,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Apple 구독은 originalTransactionId로 식별한다.
  constraint subscriptions_apple_otid_required
    check (provider <> 'apple' or apple_original_transaction_id is not null),
  -- Apple이 갱신한다 — 다음 결제일·결제 기준일·카드는 토스만 쓴다.
  constraint subscriptions_apple_no_toss_fields
    check (provider <> 'apple' or (next_billing_at is null and billing_anchor_day is null and billing_method_id is null)),
  -- 토스는 첫 결제 승인(incomplete를 벗어난 뒤)부터 결제 기준일이 있다.
  constraint subscriptions_toss_anchor_after_first_payment
    check (provider <> 'toss' or status = 'incomplete' or billing_anchor_day is not null),
  constraint subscriptions_period_order
    check (current_period_start is null or current_period_end is null or current_period_end > current_period_start)
);

-- 사용자당 진행 중 구독 1개 — 결제사를 통틀어(L1 §7.1).
create unique index if not exists subscriptions_one_open_per_user
  on subscriptions (user_id)
  where status in ('incomplete', 'active', 'cancel_scheduled', 'past_due');
create index if not exists subscriptions_user_id_idx on subscriptions (user_id);
create index if not exists subscriptions_provider_status_next_idx on subscriptions (provider, status, next_billing_at);

drop trigger if exists subscriptions_set_updated_at on subscriptions;
create trigger subscriptions_set_updated_at
  before update on subscriptions
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- payment_orders / payment_attempts (토스)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists payment_orders (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique check (order_id ~ '^[A-Za-z0-9_-]{6,64}$'),
  user_id uuid references auth.users(id) on delete set null,
  subscription_id uuid references subscriptions(id) on delete restrict,
  kind text not null check (kind in ('initial', 'renewal', 'retry')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  amount int not null check (amount > 0),
  status text not null default 'pending'
    check (status in ('pending', 'paid', 'failed', 'unknown', 'canceled', 'partial_canceled')),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  constraint payment_orders_period_order check (period_end > period_start),
  -- 같은 기간 이중 청구 방지
  constraint payment_orders_subscription_period_key unique (subscription_id, period_start)
);

create index if not exists payment_orders_user_id_idx on payment_orders (user_id);

create table if not exists payment_attempts (
  id uuid primary key default gen_random_uuid(),
  payment_order_id uuid not null references payment_orders(id) on delete restrict,
  idempotency_key text not null,
  payment_key text,
  status text not null check (status in ('requested', 'done', 'failed', 'unknown')),
  error_code text,
  error_message text,
  raw_response jsonb,
  canceled_amount int,
  cancel_reason text,
  requested_at timestamptz not null default now(),
  responded_at timestamptz
);

create index if not exists payment_attempts_order_idx on payment_attempts (payment_order_id);

-- ───────────────────────────────────────────────────────────────────────────
-- guardian_consents (만 19세 미만, §4.5) — subscription_consents가 참조하므로 먼저 만든다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists guardian_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  guardian_name text not null,
  guardian_relation text not null check (guardian_relation in ('father', 'mother', 'legal_guardian')),
  guardian_contact text not null,
  token_hash text not null unique,
  token_expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'expired', 'revoked')),
  shown_plan_id text references plans(id) on delete restrict,
  shown_amount int,
  shown_interval text,
  terms_version text,
  decided_at timestamptz,
  revoked_at timestamptz,
  decided_ip text,
  decided_user_agent text,
  created_at timestamptz not null default now()
);

-- 학생당 pending 1건
create unique index if not exists guardian_consents_one_pending_per_user
  on guardian_consents (user_id)
  where status = 'pending';

-- ───────────────────────────────────────────────────────────────────────────
-- subscription_consents (정기결제 동의 증빙)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists subscription_consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  consented_at timestamptz not null default now(),
  terms_version text not null,
  refund_policy_version text not null,
  shown_amount int not null,
  shown_interval text not null,
  shown_next_billing_date date,
  ip text,
  user_agent text,
  age_declaration text not null check (age_declaration in ('adult_19_plus', 'minor_under_19')),
  age_declared_at timestamptz not null,
  guardian_consent_id uuid references guardian_consents(id) on delete restrict,
  provider text not null check (provider in ('toss', 'apple')),
  constraint subscription_consents_minor_guardian_required
    check (age_declaration <> 'minor_under_19' or guardian_consent_id is not null)
);

create index if not exists subscription_consents_user_id_idx on subscription_consents (user_id);

-- ───────────────────────────────────────────────────────────────────────────
-- apple_transactions / apple_notifications (§6A)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists apple_transactions (
  id uuid primary key default gen_random_uuid(),
  transaction_id text not null unique,
  original_transaction_id text not null,
  user_id uuid references auth.users(id) on delete set null,
  subscription_id uuid references subscriptions(id) on delete restrict,
  product_id text not null,
  purchase_date timestamptz,
  expires_date timestamptz,
  price int,
  currency text,
  environment text check (environment in ('Production', 'Sandbox')),
  revocation_date timestamptz,
  revocation_reason text,
  app_account_token uuid,
  raw_payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists apple_transactions_otid_idx on apple_transactions (original_transaction_id);

create table if not exists apple_notifications (
  id uuid primary key default gen_random_uuid(),
  notification_uuid text not null unique,
  notification_type text,
  subtype text,
  original_transaction_id text,
  environment text check (environment in ('Production', 'Sandbox')),
  signed_date timestamptz,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  status text not null default 'received' check (status in ('received', 'processed', 'failed', 'ignored')),
  raw_payload jsonb
);

-- ───────────────────────────────────────────────────────────────────────────
-- RLS·권한 (L1 §7.2)
-- 결제 테이블은 서버 전용이다: RLS on + anon/authenticated 권한 회수 + 정책 없음(= 전부 거부). service role만 접근한다.
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  t text;
begin
  foreach t in array array[
    'billing_settings', 'plans', 'subscriptions', 'billing_methods', 'payment_orders', 'payment_attempts',
    'subscription_consents', 'guardian_consents', 'apple_transactions', 'apple_notifications'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end;
$$;

-- profiles: 본인 SELECT(profiles_select_own)만 유지하고 쓰기 권한은 회수한다(정책이 없어 이미 막혀 있지만 권한 단계에서도 막는다).
revoke insert, update, delete on table public.profiles from anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 가입 트리거 교체 (기존 15일 → 약관 기준 7일/30일)
-- 규칙(apps/api/src/modules/billing/billingSettings.ts trialEndForSignup과 같다 — 한쪽을 바꾸면 다른 쪽도 바꾼다):
--   가입 시각 < trial_7d_effective_at → 가입 + legacy_trial_days(30) × 24시간, trial_source 'terms_v1_30d'
--   그 외                              → 가입 + trial_days(7) × 24시간,        trial_source 'signup_7d'
-- billing_settings 행이 없거나 값이 null이어도 가입이 실패하지 않도록 기본값(7, 30, 2026-10-29 00:00 KST)으로 대신한다.
-- ───────────────────────────────────────────────────────────────────────────
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trial_days int;
  v_legacy_days int;
  v_effective_at timestamptz;
  v_started timestamptz;
  v_days int;
  v_source text;
begin
  select s.trial_days, s.legacy_trial_days, s.trial_7d_effective_at
    into v_trial_days, v_legacy_days, v_effective_at
    from public.billing_settings s
    where s.id
    limit 1;

  v_trial_days := coalesce(v_trial_days, 7);
  v_legacy_days := coalesce(v_legacy_days, 30);
  v_effective_at := coalesce(v_effective_at, '2026-10-29 00:00+09'::timestamptz);
  v_started := coalesce(new.created_at, now());

  if v_started < v_effective_at then
    v_days := v_legacy_days;
    v_source := 'terms_v1_30d';
  else
    v_days := v_trial_days;
    v_source := 'signup_7d';
  end if;

  insert into public.profiles (id, trial_ends_at, trial_started_at, trial_source)
  values (new.id, v_started + make_interval(hours => v_days * 24), v_started, v_source)
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

commit;
