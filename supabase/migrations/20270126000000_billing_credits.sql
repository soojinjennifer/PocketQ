-- 결제·선불 크레딧 C1: 설정·충전권·잔액·lot·원장·차감(예약/확정/반환)·RPC·RLS, problems.source_problem_id
-- 기준: .omc/plans/billing_credits_plan.md §3·§4·§6 C1, 오너 결정 2026-12-16
--   1크레딧 = 100원, 문제당 10크레딧, 충전권 10,000원=100 / 30,000원=300+20 / 50,000원=500+50,
--   보너스는 환불 제외 + 유상 크레딧부터 차감(DC-10), 유효기간 없음(DC-8 — expires_at 컬럼만 nullable로 둔다).
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 결제 1단계 ~ 20270119000000_billing_card_company_backfill.sql 적용 완료(billing_settings·billing_set_updated_at 필요).
-- 적용 순서: API 배포와 무관(어느 쪽이 먼저여도 안전).
--   - SQL 없이 새 API가 돌면: 크레딧 설정 컬럼이 없어 스위치 off(기본값)로 보고 크레딧 테이블을 읽지 않는다.
--   - SQL만 적용되고 credits_enabled = false(기본)이면: 기존 동작과 같다. 켜는 것은 오너가 12/29 판단한다.
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function,
-- drop trigger if exists, 충전권 행은 on conflict do nothing(이미 바꾼 운영 값을 덮어쓰지 않는다).
--
-- 잔액 규칙(C1):
--   credit_accounts.balance = 지금 쓸 수 있는 크레딧(예약 중인 크레딧은 이미 빠져 있다) = 해당 계정 credit_lots.remaining_credits 합.
--   잔액 음수는 check 제약으로 막는다. 모든 변경은 아래 RPC 안에서 credit_accounts 행을 잠근 뒤 한 트랜잭션으로 한다.
--   차감 순서: 유상(paid) → 보너스(bonus), 같은 종류 안에서는 만료가 빠른 것(만료 없음은 뒤) → 먼저 받은 것.
--     (계획서의 "만료 빠른 것 먼저 FIFO"를 오너 결정 DC-10 "유상 먼저"가 덮는다.)
--   원장(credit_ledger)은 problems와 FK로 묶지 않는다(문제 삭제 cascade와 결제 기록 보관이 충돌). charge_key는 원본 문제 id 문자열.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. billing_settings 확장(전역 1행). 서버는 이 컬럼들을 기존 판정 설정과 **따로** 읽는다 —
--    이 파일 적용 전에도 기존 판정 조회(select 목록)가 깨지지 않는다.
--    hold_ttl_seconds: 예약이 이 시간 안에 확정되지 않으면 10분 tick이 반환한다(SSE 풀이·도형 단계보다 넉넉히 30분).
--    chat_limit_per_problem(DC-3)·uncharged_precall_daily_limit(DC-4): null이면 제한 없음. 선불 모드에만 적용한다.
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_settings add column if not exists credits_enabled boolean not null default false;
alter table billing_settings add column if not exists credits_per_problem int not null default 10;
alter table billing_settings add column if not exists won_per_credit int not null default 100;
alter table billing_settings add column if not exists hold_ttl_seconds int not null default 1800;
alter table billing_settings add column if not exists chat_limit_per_problem int;
alter table billing_settings add column if not exists uncharged_precall_daily_limit int;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'billing_settings_credits_per_problem_check') then
    alter table billing_settings add constraint billing_settings_credits_per_problem_check check (credits_per_problem > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_settings_won_per_credit_check') then
    alter table billing_settings add constraint billing_settings_won_per_credit_check check (won_per_credit > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_settings_hold_ttl_seconds_check') then
    alter table billing_settings add constraint billing_settings_hold_ttl_seconds_check check (hold_ttl_seconds between 60 and 86400);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_settings_chat_limit_per_problem_check') then
    alter table billing_settings add constraint billing_settings_chat_limit_per_problem_check
      check (chat_limit_per_problem is null or chat_limit_per_problem > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'billing_settings_uncharged_precall_daily_limit_check') then
    alter table billing_settings add constraint billing_settings_uncharged_precall_daily_limit_check
      check (uncharged_precall_daily_limit is null or uncharged_precall_daily_limit > 0);
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. credit_packs (충전권). apple_product_id는 Apple consumable(C5)에서 채운다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_packs (
  id text primary key,
  name text not null,
  currency text not null default 'KRW',
  amount int not null check (amount > 0),
  credits int not null check (credits > 0),
  bonus_credits int not null default 0 check (bonus_credits >= 0),
  apple_product_id text unique,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into credit_packs (id, name, currency, amount, credits, bonus_credits, apple_product_id, sort_order, is_active)
values
  ('credit_10000', '충전권 10,000원', 'KRW', 10000, 100, 0, null, 1, true),
  ('credit_30000', '충전권 30,000원', 'KRW', 30000, 300, 20, null, 2, true),
  ('credit_50000', '충전권 50,000원', 'KRW', 50000, 500, 50, null, 3, true)
on conflict (id) do nothing;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. credit_accounts (사용자당 1행). 회원 탈퇴 시 user_id만 비우고 행은 남긴다(원장 보관, DC-14).
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  balance int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credit_accounts_balance_nonnegative check (balance >= 0)
);

drop trigger if exists credit_accounts_set_updated_at on credit_accounts;
create trigger credit_accounts_set_updated_at
  before update on credit_accounts
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- 4. credit_lots (지급 단위). 유상(paid)과 보너스(bonus)를 행으로 나눈다 — 환불은 유상 잔액만 대상(DC-9·DC-10).
--    grant_key = 지급 RPC의 멱등 키(원장 idempotency_key와 같은 값). ref = 주문 id 등 외부 참조.
--    expires_at: 정책상 쓰지 않는다(DC-8 유효기간 없음 — Apple 가이드라인 3.1.1, 토스 충전도 같게 통일). 모든 지급 RPC가 null로 넣는다.
--      나중에 만료를 도입하면, 만료 lot의 남은 크레딧을 잔액에서 빼고 원장에 'expire' 항목을 남기는 만료 처리를 **먼저** 만들어야 한다 —
--      지금은 credit_hold·credit_admin_adjust가 만료 lot을 건너뛰지만 balance에는 남아 있어, 만료가 생기면 "lots short" 오류가 난다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_lots (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references credit_accounts(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('paid', 'bonus')),
  source text not null check (source in ('toss', 'apple', 'admin')),
  original_credits int not null check (original_credits > 0),
  remaining_credits int not null check (remaining_credits >= 0),
  expires_at timestamptz,
  grant_key text not null,
  ref text,
  created_at timestamptz not null default now(),
  constraint credit_lots_remaining_le_original check (remaining_credits <= original_credits)
);

create index if not exists credit_lots_account_spend_idx
  on credit_lots (account_id, kind, created_at)
  where remaining_credits > 0;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. credit_charges (문제 단위 차감). held → committed | released.
--    같은 사용자·같은 원본 문제(charge_key)에는 held/committed가 최대 1행(부분 고유 인덱스) — 같은 문제 차감 1건.
--    lot_allocations: 예약 때 깎은 lot 목록 [{lot_id, kind, credits}] — 반환 때 같은 lot에 되돌린다.
--    chat_count: 문제당 후속 질문 수(DC-3 상한용).
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_charges (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references credit_accounts(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  charge_key text not null,
  problem_id text,
  route text not null,
  credits int not null check (credits > 0),
  status text not null check (status in ('held', 'committed', 'released')),
  lot_allocations jsonb not null default '[]'::jsonb,
  chat_count int not null default 0 check (chat_count >= 0),
  hold_expires_at timestamptz not null,
  committed_at timestamptz,
  released_at timestamptz,
  release_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists credit_charges_active_key
  on credit_charges (user_id, charge_key)
  where status in ('held', 'committed');

create index if not exists credit_charges_held_expiry_idx
  on credit_charges (hold_expires_at)
  where status = 'held';

drop trigger if exists credit_charges_set_updated_at on credit_charges;
create trigger credit_charges_set_updated_at
  before update on credit_charges
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- 6. credit_ledger (원장, 추가만 한다). delta = 잔액 변화(hold −, release +, commit 0), paid/bonus 내역 분리.
--    idempotency_key 고유: 같은 지급·조정이 두 번 반영되지 않는다(C2 토스 지급도 이 키를 쓴다).
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_ledger (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references credit_accounts(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  entry_type text not null check (entry_type in ('grant', 'hold', 'commit', 'release', 'admin_grant', 'admin_revoke')),
  delta int not null,
  paid_delta int not null default 0,
  bonus_delta int not null default 0,
  balance_after int not null check (balance_after >= 0),
  charge_id uuid references credit_charges(id) on delete restrict,
  charge_key text,
  idempotency_key text not null unique,
  source text,
  ref text,
  reason text,
  actor text,
  created_at timestamptz not null default now()
);

create index if not exists credit_ledger_account_created_idx on credit_ledger (account_id, created_at desc);

-- 원장은 추가만 한다(append-only): UPDATE·DELETE·TRUNCATE를 막는다. service_role·소유자도 막힌다.
-- 예외 하나: 회원 탈퇴(auth.users 삭제) 때 FK `on delete set null`이 user_id만 null로 바꾸는 UPDATE는 허용한다 —
-- 다른 컬럼은 그대로여야 한다. 원장 행 자체는 계정 행(credit_accounts, user_id만 null)과 함께 보관 기간(L1: 5년) 동안 남는다.
-- 보관 기간이 지난 행 파기는 이 트리거를 잠시 끄는 별도 운영 절차로만 한다(지금은 없음).
create or replace function public.credit_ledger_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- TRUNCATE(문장 단위)·DELETE에서는 OLD/NEW를 보지 않는다 — UPDATE일 때만 탈퇴 예외를 확인한다.
  if tg_op = 'UPDATE' then
    if old.user_id is not null
       and new.user_id is null
       and (to_jsonb(new) - 'user_id') = (to_jsonb(old) - 'user_id') then
      return new;
    end if;
  end if;
  raise exception 'credit_ledger is append-only (% not allowed)', tg_op using errcode = '42501';
end;
$$;

drop trigger if exists credit_ledger_no_update_delete on credit_ledger;
create trigger credit_ledger_no_update_delete
  before update or delete on credit_ledger
  for each row execute function public.credit_ledger_append_only();

drop trigger if exists credit_ledger_no_truncate on credit_ledger;
create trigger credit_ledger_no_truncate
  before truncate on credit_ledger
  for each statement execute function public.credit_ledger_append_only();

-- ───────────────────────────────────────────────────────────────────────────
-- 7. credit_precall_counters (차감 없는 인식·줄 인식 하루 횟수, DC-4). day = KST 날짜.
--    결제 기록이 아니므로 회원 탈퇴 시 함께 지운다.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_precall_counters (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count int not null default 0 check (count >= 0),
  primary key (user_id, day)
);

-- ───────────────────────────────────────────────────────────────────────────
-- 8. problems.source_problem_id (재열람 계보, DC-2). 값은 **원본(root) 문제 id**다 — 재열람의 재열람도 같은 원본을 가리켜
--    한 번에 차감 키를 찾는다. 원본 문제를 지워도 계보가 남도록 FK를 걸지 않는다(차감 키는 문자열이다).
-- ───────────────────────────────────────────────────────────────────────────
alter table problems add column if not exists source_problem_id uuid;
create index if not exists problems_source_problem_id_idx on problems (source_problem_id) where source_problem_id is not null;

-- 계보는 서버만 쓴다. 기존 RLS `problems_insert_own`(20260816000000_persistence.sql)은 로그인 사용자가 problems에 직접 insert하는 것을
-- 허용한다 — 사용자가 이미 차감된 원본 id를 source_problem_id로 넣고 재열람하면 차감 없이 새 문제를 풀 수 있다.
-- 그래서 사용자 역할(anon·authenticated)의 INSERT는 source_problem_id를 null로, UPDATE는 기존 값으로 되돌린다.
-- 서버(service_role)·소유자(SQL Editor)는 그대로 쓴다. 검증: supabase/checks/billing_credits_verify.sql V3.
create or replace function public.problems_guard_source_problem_id()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.source_problem_id := null;
    else
      new.source_problem_id := old.source_problem_id;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists problems_guard_source_problem_id on problems;
create trigger problems_guard_source_problem_id
  before insert or update on problems
  for each row execute function public.problems_guard_source_problem_id();

-- ───────────────────────────────────────────────────────────────────────────
-- 9. RLS: 기존 결제 테이블과 같다 — anon·authenticated는 모두 거부, 서버(service_role)만 접근.
-- ───────────────────────────────────────────────────────────────────────────
alter table public.credit_packs enable row level security;
alter table public.credit_accounts enable row level security;
alter table public.credit_lots enable row level security;
alter table public.credit_charges enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.credit_precall_counters enable row level security;
revoke all on table public.credit_packs from anon, authenticated;
revoke all on table public.credit_accounts from anon, authenticated;
revoke all on table public.credit_lots from anon, authenticated;
revoke all on table public.credit_charges from anon, authenticated;
revoke all on table public.credit_ledger from anon, authenticated;
revoke all on table public.credit_precall_counters from anon, authenticated;
grant all on table public.credit_packs to service_role;
grant all on table public.credit_accounts to service_role;
grant all on table public.credit_lots to service_role;
grant all on table public.credit_charges to service_role;
grant all on table public.credit_ledger to service_role;
grant all on table public.credit_precall_counters to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 10. RPC — 모두 security definer + search_path 고정, 실행 권한은 service_role만.
--     잠금 순서는 항상 credit_accounts → credit_charges(→ credit_lots)다(교착 방지). credit_commit도 잔액은 바꾸지 않지만
--     같은 순서로 계정부터 잠근다. credit_chat_count는 차감 행 하나만 바꾸고 계정을 잠그지 않는다(순환 없음).
-- ───────────────────────────────────────────────────────────────────────────

-- 10-1. 지급(C2 토스 충전·C5 Apple·관리자 지급이 같이 쓴다). 같은 멱등 키는 한 번만 반영된다.
--   반환: {outcome: 'granted'|'duplicate', balance, account_id}
create or replace function public.credit_grant(
  p_user uuid,
  p_paid int,
  p_bonus int,
  p_idempotency_key text,
  p_source text,
  p_ref text default null,
  p_expires_at timestamptz default null,
  p_entry_type text default 'grant',
  p_actor text default null,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account credit_accounts%rowtype;
  v_paid int := coalesce(p_paid, 0);
  v_bonus int := coalesce(p_bonus, 0);
  v_balance int;
begin
  if p_user is null or p_idempotency_key is null or p_idempotency_key = '' then
    raise exception 'credit_grant: user and idempotency key are required' using errcode = '22023';
  end if;
  if v_paid < 0 or v_bonus < 0 or v_paid + v_bonus <= 0 then
    raise exception 'credit_grant: credits must be positive' using errcode = '22023';
  end if;
  if p_entry_type not in ('grant', 'admin_grant') then
    raise exception 'credit_grant: invalid entry type %', p_entry_type using errcode = '22023';
  end if;

  insert into credit_accounts (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into v_account from credit_accounts where user_id = p_user for update;

  -- 잠근 뒤 멱등 확인: 같은 사용자의 지급은 여기서 줄을 서므로 같은 키가 두 번 들어오지 않는다.
  if exists (select 1 from credit_ledger where idempotency_key = p_idempotency_key) then
    return jsonb_build_object('outcome', 'duplicate', 'balance', v_account.balance, 'account_id', v_account.id);
  end if;

  if v_paid > 0 then
    insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref)
    values (v_account.id, p_user, 'paid', p_source, v_paid, v_paid, p_expires_at, p_idempotency_key, p_ref);
  end if;
  if v_bonus > 0 then
    insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref)
    values (v_account.id, p_user, 'bonus', p_source, v_bonus, v_bonus, p_expires_at, p_idempotency_key, p_ref);
  end if;

  update credit_accounts set balance = balance + v_paid + v_bonus where id = v_account.id returning balance into v_balance;

  insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                             idempotency_key, source, ref, reason, actor)
  values (v_account.id, p_user, p_entry_type, v_paid + v_bonus, v_paid, v_bonus, v_balance,
          p_idempotency_key, p_source, p_ref, p_reason, p_actor);

  return jsonb_build_object('outcome', 'granted', 'balance', v_balance, 'account_id', v_account.id);
end;
$$;

-- 10-2. 예약(hold). 같은 원본 문제에 이미 예약·확정이 있으면 새로 깎지 않는다.
--   반환 outcome:
--     held            새로 예약했다(charge_id, balance)
--     joined          같은 문제의 다른 요청이 예약 중이다(charge_id) — 성공하면 그 예약을 확정해도 된다
--     already_charged 같은 문제가 이미 확정됐다(charge_id) — 잔액이 0이어도 계속 쓸 수 있다
--     insufficient    잔액 < p_credits(balance)
create or replace function public.credit_hold(
  p_user uuid,
  p_charge_key text,
  p_credits int,
  p_problem_id text,
  p_route text,
  p_ttl_seconds int
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account credit_accounts%rowtype;
  v_has_account boolean;
  v_existing credit_charges%rowtype;
  v_lot record;
  v_need int;
  v_take int;
  v_paid int := 0;
  v_bonus int := 0;
  v_alloc jsonb := '[]'::jsonb;
  v_balance int;
  v_charge_id uuid := gen_random_uuid();
  v_ttl int := least(greatest(coalesce(p_ttl_seconds, 1800), 60), 86400);
begin
  if p_user is null or p_charge_key is null or p_charge_key = '' or p_credits is null or p_credits <= 0 then
    raise exception 'credit_hold: invalid arguments' using errcode = '22023';
  end if;

  -- 잔액 행 잠금: 같은 사용자의 예약·반환·지급이 여기서 줄을 선다(동시 요청 50개도 하나씩 처리).
  select * into v_account from credit_accounts where user_id = p_user for update;
  v_has_account := found;

  -- 잠근 뒤에 기존 차감을 본다(READ COMMITTED: 앞서 커밋한 예약이 보인다).
  select * into v_existing from credit_charges
   where user_id = p_user and charge_key = p_charge_key and status in ('held', 'committed')
   limit 1;
  if found then
    return jsonb_build_object(
      'outcome', case when v_existing.status = 'committed' then 'already_charged' else 'joined' end,
      'charge_id', v_existing.id,
      'balance', case when v_has_account then v_account.balance else 0 end
    );
  end if;

  if not v_has_account or v_account.balance < p_credits then
    return jsonb_build_object('outcome', 'insufficient', 'balance', case when v_has_account then v_account.balance else 0 end);
  end if;

  -- 유상 → 보너스, 같은 종류 안에서는 만료 빠른 것(없음은 뒤) → 먼저 받은 것.
  v_need := p_credits;
  for v_lot in
    select id, kind, remaining_credits
      from credit_lots
     where account_id = v_account.id
       and remaining_credits > 0
       and (expires_at is null or expires_at > now())
     order by case kind when 'paid' then 0 else 1 end, expires_at asc nulls last, created_at asc, id asc
     for update
  loop
    exit when v_need = 0;
    v_take := least(v_need, v_lot.remaining_credits);
    update credit_lots set remaining_credits = remaining_credits - v_take where id = v_lot.id;
    v_alloc := v_alloc || jsonb_build_array(jsonb_build_object('lot_id', v_lot.id, 'kind', v_lot.kind, 'credits', v_take));
    if v_lot.kind = 'paid' then
      v_paid := v_paid + v_take;
    else
      v_bonus := v_bonus + v_take;
    end if;
    v_need := v_need - v_take;
  end loop;

  if v_need > 0 then
    -- 잔액과 lot 합계가 어긋났다(정합성 오류). 예외로 이 트랜잭션 전체를 되돌린다 — 서버는 허용 + 알림(DC-6).
    raise exception 'credit_hold: lots short by % credits for account %', v_need, v_account.id using errcode = 'P0001';
  end if;

  update credit_accounts set balance = balance - p_credits where id = v_account.id returning balance into v_balance;

  insert into credit_charges (id, account_id, user_id, charge_key, problem_id, route, credits, status, lot_allocations, hold_expires_at)
  values (v_charge_id, v_account.id, p_user, p_charge_key, p_problem_id, p_route, p_credits, 'held', v_alloc,
          now() + make_interval(secs => v_ttl));

  insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                             charge_id, charge_key, idempotency_key, ref)
  values (v_account.id, p_user, 'hold', -p_credits, -v_paid, -v_bonus, v_balance,
          v_charge_id, p_charge_key, 'hold:' || v_charge_id::text, p_route);

  return jsonb_build_object('outcome', 'held', 'charge_id', v_charge_id, 'balance', v_balance);
end;
$$;

-- 10-3. 확정(commit). 잔액은 이미 예약 때 빠졌다 — 상태만 바꾸고 원장에 0 기록.
--   반환 outcome: committed | already_committed | released(이미 반환됨 — 호출 측이 다시 예약을 시도한다) | not_found
create or replace function public.credit_commit(p_charge_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_charge credit_charges%rowtype;
  v_balance int;
begin
  select account_id into v_account_id from credit_charges where id = p_charge_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- 잠금 순서: 계정 → 차감(credit_release·credit_sweep_holds와 같다). 원장 insert의 FK 확인(계정 FOR KEY SHARE)도 이미 잡은 잠금 안이다.
  select balance into v_balance from credit_accounts where id = v_account_id for update;
  select * into v_charge from credit_charges where id = p_charge_id for update;
  if v_charge.status = 'committed' then
    return jsonb_build_object('outcome', 'already_committed');
  end if;
  if v_charge.status = 'released' then
    return jsonb_build_object('outcome', 'released');
  end if;

  update credit_charges set status = 'committed', committed_at = now() where id = p_charge_id;
  insert into credit_ledger (account_id, user_id, entry_type, delta, balance_after, charge_id, charge_key, idempotency_key, ref)
  values (v_charge.account_id, v_charge.user_id, 'commit', 0, v_balance, p_charge_id, v_charge.charge_key,
          'commit:' || p_charge_id::text, v_charge.route)
  on conflict (idempotency_key) do nothing;

  return jsonb_build_object('outcome', 'committed');
end;
$$;

-- 10-4. 반환(release). held만 되돌린다 — 확정·반환된 차감은 바꾸지 않는다(not_held).
--   반환 outcome: released(balance) | not_held(status) | not_found
create or replace function public.credit_release(p_charge_id uuid, p_reason text default 'error')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_charge credit_charges%rowtype;
  v_alloc record;
  v_paid int := 0;
  v_bonus int := 0;
  v_balance int;
begin
  select account_id into v_account_id from credit_charges where id = p_charge_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- 잠금 순서: 계정 → 차감.
  perform 1 from credit_accounts where id = v_account_id for update;
  select * into v_charge from credit_charges where id = p_charge_id for update;
  if v_charge.status <> 'held' then
    return jsonb_build_object('outcome', 'not_held', 'status', v_charge.status);
  end if;

  for v_alloc in
    select x.lot_id, x.kind, x.credits
      from jsonb_to_recordset(v_charge.lot_allocations) as x(lot_id uuid, kind text, credits int)
  loop
    update credit_lots set remaining_credits = remaining_credits + v_alloc.credits where id = v_alloc.lot_id;
    if v_alloc.kind = 'paid' then
      v_paid := v_paid + v_alloc.credits;
    else
      v_bonus := v_bonus + v_alloc.credits;
    end if;
  end loop;

  update credit_accounts set balance = balance + v_charge.credits where id = v_account_id returning balance into v_balance;
  update credit_charges
     set status = 'released', released_at = now(), release_reason = coalesce(nullif(p_reason, ''), 'error')
   where id = p_charge_id;

  insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                             charge_id, charge_key, idempotency_key, ref, reason)
  values (v_account_id, v_charge.user_id, 'release', v_charge.credits, v_paid, v_bonus, v_balance,
          p_charge_id, v_charge.charge_key, 'release:' || p_charge_id::text, v_charge.route, coalesce(nullif(p_reason, ''), 'error'));

  return jsonb_build_object('outcome', 'released', 'balance', v_balance);
end;
$$;

-- 10-5. 기한 지난 예약 반환(10분 tick). 반환: {released: 건수}
create or replace function public.credit_sweep_holds(p_limit int default 200)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_result jsonb;
  v_released int := 0;
begin
  for v_id in
    select id from credit_charges
     where status = 'held' and hold_expires_at <= now()
     order by hold_expires_at asc
     limit greatest(coalesce(p_limit, 200), 1)
  loop
    -- credit_release가 잠근 뒤 상태를 다시 본다 — 그사이 확정된 예약은 not_held로 건너뛴다.
    v_result := public.credit_release(v_id, 'expired');
    if v_result ->> 'outcome' = 'released' then
      v_released := v_released + 1;
    end if;
  end loop;
  return jsonb_build_object('released', v_released);
end;
$$;

-- 10-6. 관리자 지급·회수(지원·테스트). p_delta > 0 지급, < 0 회수(p_kind lot에서만, 먼저 받은 것부터).
--   회수할 잔액이 모자라면 아무것도 바꾸지 않고 insufficient. 사유 필수, 멱등 키 필수.
--   반환 outcome: granted | revoked | duplicate | insufficient (+ balance)
create or replace function public.credit_admin_adjust(
  p_user uuid,
  p_delta int,
  p_kind text,
  p_idempotency_key text,
  p_reason text,
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account credit_accounts%rowtype;
  v_need int;
  v_take int;
  v_lot record;
  v_available int;
  v_balance int;
begin
  if p_user is null or p_delta is null or p_delta = 0 then
    raise exception 'credit_admin_adjust: user and non-zero delta are required' using errcode = '22023';
  end if;
  if p_kind not in ('paid', 'bonus') then
    raise exception 'credit_admin_adjust: kind must be paid or bonus' using errcode = '22023';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'credit_admin_adjust: reason is required' using errcode = '22023';
  end if;

  if p_delta > 0 then
    return public.credit_grant(
      p_user,
      case when p_kind = 'paid' then p_delta else 0 end,
      case when p_kind = 'bonus' then p_delta else 0 end,
      p_idempotency_key, 'admin', null, null, 'admin_grant', p_actor, p_reason
    ) || jsonb_build_object('outcome_kind', 'admin_grant');
  end if;

  if p_idempotency_key is null or p_idempotency_key = '' then
    raise exception 'credit_admin_adjust: idempotency key is required' using errcode = '22023';
  end if;

  select * into v_account from credit_accounts where user_id = p_user for update;
  if not found then
    return jsonb_build_object('outcome', 'insufficient', 'balance', 0);
  end if;
  if exists (select 1 from credit_ledger where idempotency_key = p_idempotency_key) then
    return jsonb_build_object('outcome', 'duplicate', 'balance', v_account.balance);
  end if;

  v_need := -p_delta;
  select coalesce(sum(remaining_credits), 0) into v_available
    from credit_lots
   where account_id = v_account.id and kind = p_kind and remaining_credits > 0
     and (expires_at is null or expires_at > now());
  if v_available < v_need or v_account.balance < v_need then
    return jsonb_build_object('outcome', 'insufficient', 'balance', v_account.balance);
  end if;

  for v_lot in
    select id, remaining_credits
      from credit_lots
     where account_id = v_account.id and kind = p_kind and remaining_credits > 0
       and (expires_at is null or expires_at > now())
     order by created_at asc, id asc
     for update
  loop
    exit when v_need = 0;
    v_take := least(v_need, v_lot.remaining_credits);
    update credit_lots set remaining_credits = remaining_credits - v_take where id = v_lot.id;
    v_need := v_need - v_take;
  end loop;

  update credit_accounts set balance = balance + p_delta where id = v_account.id returning balance into v_balance;

  insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                             idempotency_key, source, reason, actor)
  values (v_account.id, p_user, 'admin_revoke', p_delta,
          case when p_kind = 'paid' then p_delta else 0 end,
          case when p_kind = 'bonus' then p_delta else 0 end,
          v_balance, p_idempotency_key, 'admin', p_reason, p_actor);

  return jsonb_build_object('outcome', 'revoked', 'balance', v_balance);
end;
$$;

-- 10-7. 문제당 후속 질문 수(DC-3). p_delta = 1: 상한(p_limit, null이면 없음) 안이면 +1, 넘으면 allowed=false.
--       p_delta = -1: 실패한 질문을 되돌린다(0 아래로 내려가지 않음). 행 하나 UPDATE라 원자적이다.
create or replace function public.credit_chat_count(p_charge_id uuid, p_delta int, p_limit int default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_delta = 1 then
    update credit_charges
       set chat_count = chat_count + 1
     where id = p_charge_id
       and status in ('held', 'committed')
       and (p_limit is null or chat_count < p_limit)
    returning chat_count into v_count;
    if not found then
      return jsonb_build_object('allowed', false);
    end if;
    return jsonb_build_object('allowed', true, 'chat_count', v_count);
  elsif p_delta = -1 then
    update credit_charges set chat_count = greatest(chat_count - 1, 0) where id = p_charge_id returning chat_count into v_count;
    return jsonb_build_object('allowed', true, 'chat_count', coalesce(v_count, 0));
  end if;
  raise exception 'credit_chat_count: delta must be 1 or -1' using errcode = '22023';
end;
$$;

-- 10-8. 차감 없는 인식·줄 인식 하루 횟수(DC-4). 상한 안이면 +1 후 allowed=true. 한 문장(upsert)이라 원자적이다.
create or replace function public.credit_precall_take(p_user uuid, p_day date, p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  if p_user is null or p_day is null or p_limit is null or p_limit <= 0 then
    raise exception 'credit_precall_take: invalid arguments' using errcode = '22023';
  end if;
  insert into credit_precall_counters as c (user_id, day, count)
  values (p_user, p_day, 1)
  on conflict (user_id, day) do update set count = c.count + 1 where c.count < p_limit
  returning c.count into v_count;
  if not found then
    return jsonb_build_object('allowed', false);
  end if;
  return jsonb_build_object('allowed', true, 'count', v_count);
end;
$$;

revoke execute on function public.credit_grant(uuid, int, int, text, text, text, timestamptz, text, text, text) from public, anon, authenticated;
revoke execute on function public.credit_hold(uuid, text, int, text, text, int) from public, anon, authenticated;
revoke execute on function public.credit_commit(uuid) from public, anon, authenticated;
revoke execute on function public.credit_release(uuid, text) from public, anon, authenticated;
revoke execute on function public.credit_sweep_holds(int) from public, anon, authenticated;
revoke execute on function public.credit_admin_adjust(uuid, int, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.credit_chat_count(uuid, int, int) from public, anon, authenticated;
revoke execute on function public.credit_precall_take(uuid, date, int) from public, anon, authenticated;
grant execute on function public.credit_grant(uuid, int, int, text, text, text, timestamptz, text, text, text) to service_role;
grant execute on function public.credit_hold(uuid, text, int, text, text, int) to service_role;
grant execute on function public.credit_commit(uuid) to service_role;
grant execute on function public.credit_release(uuid, text) to service_role;
grant execute on function public.credit_sweep_holds(int) to service_role;
grant execute on function public.credit_admin_adjust(uuid, int, text, text, text, text) to service_role;
grant execute on function public.credit_chat_count(uuid, int, int) to service_role;
grant execute on function public.credit_precall_take(uuid, date, int) to service_role;

commit;
