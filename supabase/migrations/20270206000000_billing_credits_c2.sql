-- 결제·선불 크레딧 C2: 토스 일반결제 충전 주문·환불, FIFO 차감 재정의, 충전 환불 원장 유형, credit_refund_notice, consent_events credit_purchase
-- 기준: docs/prd/L1_BILLING.md v1.8 §6B.4·§6B.6·§6B.7·§7.1, docs/API_SPEC.md "선불 크레딧 C2", .omc/plans/bill12b_credit_topup_plan.md §2·§5
--       (오너 결정 2026-12-20: FIFO 차감, 남은 유상 잔액 수수료 0 환불, D-4 credit_purchase, D-5 서버 견적, D-6 탈퇴 막힘)
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 적용 시점: **12/30 Basic 출시 이후, 크레딧 판매 개시 직전**(L1 Phase C 순서 10). Basic 적용(12/29)과 겹치지 않게 따로 적용한다.
-- 선행: 20270126000000_billing_credits.sql(C1)·20270202000000_consent_events.sql·20270204000000_consent_ip_ua_purge.sql 적용 완료.
--       guardian scope 마이그레이션(`guardian_consents.scope`·`consumed_order_id`·revoke 분기, 이름 초안 20270205000000_guardian_scope.sql)은
--       **이 파일에 넣지 않는다** — 그 파일이 생기면 credit_orders.guardian_consent_id 와 guardian_consents.consumed_order_id 짝을 거기서 잇는다.
-- 적용 순서: API 배포와 무관(어느 쪽이 먼저여도 안전).
--   - SQL 없이 새 API가 돌면: credit_refund_notice 컬럼·credit_orders 테이블이 없어 충전 결제가 닫힌다(checkout-preview available:false).
--     C1 차감은 그대로 C1 순서(유상 먼저)로 돈다 — 크레딧 판매가 꺼져 있어 실제 차감이 없다.
--   - SQL만 적용되고 credits_enabled = false(기본)이거나 credit_refund_notice가 비어 있으면: 충전 결제는 닫혀 있다.
--
-- 재실행 안전: add column if not exists, create table/index if not exists, create or replace function, 제약은 drop if exists 후 다시 만든다.
-- 이전 단계 파일은 고치지 않는다.
--
-- 차감 순서(C1 credit_hold 재정의, L1 §6B.4 1~6):
--   충전 거래(주문 1건과 그 lot) 오래된 순서 → 한 거래 안에서 유상 → 그 거래 보너스.
--   정렬 키 = (lot.created_at = 거래 지급 시각, 거래 키, kind paid=0·bonus=1, lot id).
--   거래 키 = credit_order_id(충전 주문 lot), 없으면 grant_key(관리자 지급 등 — 같은 지급의 유상·보너스 lot이 한 거래로 묶인다).
--   환불 예약(refund_hold) 중인 수량은 lot remaining에서 이미 빠져 있어 차감에 쓰이지 않는다.
-- 잠금 순서(C1과 같다): credit_accounts → credit_orders → credit_refunds → credit_charges → credit_lots.

begin;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. billing_settings.credit_refund_notice — 결제 전 환불 요약(D-C5). 비어 있으면 충전 결제를 닫는다(서버가 판정).
--    기본값을 넣지 않는다: 문구는 오너가 넣는다(오너 결정 문구는 docs/DEPLOYMENT.md 런북).
-- ───────────────────────────────────────────────────────────────────────────
alter table billing_settings add column if not exists credit_refund_notice text;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. credit_orders (충전 주문). 기존 payment_orders는 구독 전용 제약이 있어 따로 둔다(DC-15).
--    order_id = 'cr_' + 32hex(35자, 토스 orderId 10~64자). 금액·크레딧은 credit_packs에서 복사한다(요청 본문 값은 쓰지 않음).
--    IP·User-Agent 열은 두지 않는다(POLICY §5·§6). 탈퇴해도 주문은 남는다(user_id set null, 5년 분리 보관).
--    status: pending(생성) / confirming(승인 호출 중, 1건만) / paid(승인·지급) / failed(실패·사용자 취소) / unknown(응답 유실, 조회 대기)
--            / expired(pending 30분 경과) / canceled(전액 환불) / partial_canceled(일부 환불)
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_orders (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique check (order_id ~ '^cr_[0-9a-f]{32}$'),
  toss_mode text not null check (toss_mode in ('test', 'live')),
  user_id uuid references auth.users(id) on delete set null,
  provider text not null default 'toss' check (provider in ('toss', 'apple')),
  pack_id text not null references credit_packs(id) on delete restrict,
  amount int not null check (amount > 0),
  paid_credits int not null check (paid_credits > 0),
  bonus_credits int not null default 0 check (bonus_credits >= 0),
  pricing_version text not null check (length(pricing_version) between 1 and 64),
  status text not null default 'pending'
    check (status in ('pending', 'confirming', 'paid', 'failed', 'unknown', 'expired', 'canceled', 'partial_canceled')),
  payment_key text,
  idempotency_key text not null check (length(idempotency_key) between 8 and 300),
  apple_transaction_id text unique,
  consented_at timestamptz not null,
  terms_version text not null,
  refund_policy_version text not null,
  shown_amount int not null,
  shown_credits int not null,
  shown_credits_per_problem int not null,
  age_declaration text check (age_declaration in ('adult_19_plus', 'minor_under_19')),
  guardian_consent_id uuid references guardian_consents(id) on delete set null,
  refunded_amount int not null default 0,
  failure_code text,
  failure_message text,
  raw_response jsonb,
  confirm_started_at timestamptz,
  paid_at timestamptz,
  granted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credit_orders_refunded_range check (refunded_amount >= 0 and refunded_amount <= amount),
  -- 만 19세 미만 주문은 그 주문에 쓴 보호자 동의가 있어야 한다(지금은 본인확인 전이라 서버가 미성년 충전을 403으로 막는다, D-7).
  constraint credit_orders_minor_guardian_required check (age_declaration is distinct from 'minor_under_19' or guardian_consent_id is not null)
);

create index if not exists credit_orders_user_created_idx on credit_orders (user_id, created_at desc);
create index if not exists credit_orders_open_idx on credit_orders (status, updated_at) where status in ('pending', 'confirming', 'unknown');
create index if not exists credit_orders_created_idx on credit_orders (created_at);
create unique index if not exists credit_orders_payment_key_key on credit_orders (payment_key) where payment_key is not null;

drop trigger if exists credit_orders_set_updated_at on credit_orders;
create trigger credit_orders_set_updated_at
  before update on credit_orders
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- 3. credit_lots.credit_order_id — 충전 거래(FIFO 정렬·주문별 환불·회수 단위). 관리자 지급 lot은 null.
-- ───────────────────────────────────────────────────────────────────────────
alter table credit_lots add column if not exists credit_order_id uuid references credit_orders(id) on delete restrict;
create index if not exists credit_lots_order_idx on credit_lots (credit_order_id) where credit_order_id is not null;
create index if not exists credit_lots_account_fifo_idx on credit_lots (account_id, created_at) where remaining_credits > 0;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. credit_refunds (충전 환불). 관리자가 수동으로 만든다(D-8). 수수료는 항상 0(check).
--    kind: withdrawal_7d(7일 안 전부 미사용 전액) / paid_balance(남은 유상 × 단가) / claim(관리자 판단) / apple_refund(2차)
--          / auto_remainder(지급 전에 토스에서 일부 취소된 결제의 남은 금액 자동 취소 — 2026-12-20 오너 결정. 지급한 크레딧이 없으므로
--            회수·원장 없음, 주문 상태·refunded_amount도 바꾸지 않는다(주문은 failed 유지). 키 'cra_' || order_id로 주문당 1건)
--    reclaim_allocations: refund_hold 때 뺀 lot 목록 [{lot_id, kind, credits}] — 취소 실패면 같은 lot으로 되돌린다.
--    requested_at: 사용자가 환불을 신청한 시각(관리자 입력). 3영업일 기한·withdrawal_7d 7일 판정 기준.
-- ───────────────────────────────────────────────────────────────────────────
create table if not exists credit_refunds (
  id uuid primary key default gen_random_uuid(),
  credit_order_id uuid not null references credit_orders(id) on delete restrict,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('withdrawal_7d', 'paid_balance', 'claim', 'apple_refund', 'auto_remainder')),
  refund_amount int not null check (refund_amount > 0),
  fee_amount int not null default 0 check (fee_amount = 0),
  reclaimed_paid int not null default 0 check (reclaimed_paid >= 0),
  reclaimed_bonus int not null default 0 check (reclaimed_bonus >= 0),
  reclaim_allocations jsonb not null default '[]'::jsonb,
  shortfall_credits int not null default 0 check (shortfall_credits >= 0),
  status text not null default 'requested' check (status in ('requested', 'done', 'failed', 'unknown')),
  idempotency_key text not null unique check (length(idempotency_key) between 8 and 300),
  admin_user_id uuid,
  reason text not null check (length(reason) between 1 and 200),
  requested_at timestamptz not null,
  toss_code text,
  resend_count int not null default 0,
  last_resent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz
);

-- 같은 주문의 진행 중 환불은 1건(동시 환불·중복 환불 차단).
-- 이전 버전을 이미 적용한 DB에서도(create table if not exists는 제약을 바꾸지 않는다) kind 목록을 맞춘다 — 재실행 안전.
alter table credit_refunds drop constraint if exists credit_refunds_kind_check;
alter table credit_refunds add constraint credit_refunds_kind_check
  check (kind in ('withdrawal_7d', 'paid_balance', 'claim', 'apple_refund', 'auto_remainder'));

create unique index if not exists credit_refunds_active_order_key on credit_refunds (credit_order_id) where status in ('requested', 'unknown');
create index if not exists credit_refunds_open_idx on credit_refunds (created_at) where status in ('requested', 'unknown');

drop trigger if exists credit_refunds_set_updated_at on credit_refunds;
create trigger credit_refunds_set_updated_at
  before update on credit_refunds
  for each row execute function public.billing_set_updated_at();

-- ───────────────────────────────────────────────────────────────────────────
-- 5. credit_ledger.entry_type 확장: refund_hold(환불 예약, delta −) / refund(취소 확정 회수, delta 0) / refund_release(취소 실패 복구, delta +)
-- ───────────────────────────────────────────────────────────────────────────
alter table credit_ledger drop constraint if exists credit_ledger_entry_type_check;
alter table credit_ledger add constraint credit_ledger_entry_type_check
  check (entry_type in ('grant', 'hold', 'commit', 'release', 'admin_grant', 'admin_revoke', 'refund_hold', 'refund', 'refund_release'));

-- ───────────────────────────────────────────────────────────────────────────
-- 6. consent_events.consent_type에 credit_purchase(충전 결제 동의, D-4) 추가. 테이블이 없으면 건너뛴다(선행 파일 미적용).
-- ───────────────────────────────────────────────────────────────────────────
do $$
begin
  if to_regclass('public.consent_events') is not null then
    alter table consent_events drop constraint if exists consent_events_consent_type_check;
    alter table consent_events add constraint consent_events_consent_type_check check (consent_type in (
      'terms', 'privacy_collection', 'overseas_transfer', 'paid_subscription', 'guardian_payment', 'guardian_signup', 'price_increase',
      'credit_purchase'
    ));
  end if;
end;
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 7. RLS: 기존 결제 테이블과 같다 — anon·authenticated는 모두 거부, 서버(service_role)만 접근.
-- ───────────────────────────────────────────────────────────────────────────
alter table public.credit_orders enable row level security;
alter table public.credit_refunds enable row level security;
revoke all on table public.credit_orders from anon, authenticated;
revoke all on table public.credit_refunds from anon, authenticated;
grant all on table public.credit_orders to service_role;
grant all on table public.credit_refunds to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 8. RPC — 모두 security definer + search_path 고정, 실행 권한은 service_role만.
-- ───────────────────────────────────────────────────────────────────────────

-- 8-0. 주문 행 → jsonb(서버 매퍼가 읽는 필드만). raw_response는 싣지 않는다.
create or replace function public.credit_order_json(p_order credit_orders)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'id', p_order.id, 'order_id', p_order.order_id, 'toss_mode', p_order.toss_mode, 'user_id', p_order.user_id,
    'pack_id', p_order.pack_id, 'amount', p_order.amount, 'paid_credits', p_order.paid_credits, 'bonus_credits', p_order.bonus_credits,
    'pricing_version', p_order.pricing_version, 'status', p_order.status, 'payment_key', p_order.payment_key,
    'idempotency_key', p_order.idempotency_key, 'refunded_amount', p_order.refunded_amount,
    'failure_code', p_order.failure_code, 'failure_message', p_order.failure_message,
    'confirm_started_at', p_order.confirm_started_at, 'paid_at', p_order.paid_at, 'granted_at', p_order.granted_at,
    'created_at', p_order.created_at, 'updated_at', p_order.updated_at
  );
$$;

-- 8-1. 차감 예약(C1 재정의 — 서명·반환 형식은 C1과 같다). 차감 순서만 FIFO로 바꾼다(위 머리말).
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
set search_path = public, pg_temp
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

  select * into v_account from credit_accounts where user_id = p_user for update;
  v_has_account := found;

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

  -- FIFO(L1 §6B.4): 충전 거래 오래된 순서 → 거래 안에서 유상 → 그 거래 보너스.
  v_need := p_credits;
  for v_lot in
    select id, kind, remaining_credits
      from credit_lots
     where account_id = v_account.id
       and remaining_credits > 0
       and (expires_at is null or expires_at > now())
     order by created_at asc,
              coalesce(credit_order_id::text, grant_key) asc,
              case kind when 'paid' then 0 else 1 end,
              id asc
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

-- 8-2. 주문 생성(checkout/start). 사용자별 advisory 잠금으로 연타를 줄 세운다.
--   승인 중(confirming·unknown) 주문이 있으면 새로 만들지 않는다(in_progress). 같은 사용자의 이전 pending은 expired로 닫는다
--   (같은 orderId 재사용 여부는 토스 확인 필요 Q40 — 기본안: 결제창을 열 때마다 새 주문).
--   반환 outcome: created(order) | in_progress(order) | pack_not_found
create or replace function public.credit_order_create(
  p_user uuid,
  p_pack_id text,
  p_order_id text,
  p_toss_mode text,
  p_pricing_version text,
  p_terms_version text,
  p_refund_policy_version text,
  p_shown_amount int,
  p_shown_credits int,
  p_shown_credits_per_problem int,
  p_age_declaration text,
  p_guardian_consent_id uuid,
  p_consented_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pack credit_packs%rowtype;
  v_inflight credit_orders%rowtype;
  v_order credit_orders%rowtype;
begin
  if p_user is null or p_order_id is null or p_pack_id is null then
    raise exception 'credit_order_create: invalid arguments' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('credit_order:' || p_user::text, 0));

  select * into v_pack from credit_packs where id = p_pack_id and is_active;
  if not found then
    return jsonb_build_object('outcome', 'pack_not_found');
  end if;
  -- 화면에 보여 준 금액·총 크레딧이 지금 충전권과 다르면 만들지 않는다(서버 검사와 같은 조건을 잠금 안에서 다시 — 코드 리뷰 2026-12-20).
  if p_shown_amount is distinct from v_pack.amount or p_shown_credits is distinct from v_pack.credits + v_pack.bonus_credits then
    return jsonb_build_object('outcome', 'conditions_changed');
  end if;

  select * into v_inflight from credit_orders
   where user_id = p_user and status in ('confirming', 'unknown')
   order by created_at desc
   limit 1;
  if found then
    return jsonb_build_object('outcome', 'in_progress', 'order', public.credit_order_json(v_inflight));
  end if;

  update credit_orders set status = 'expired', failure_code = 'SUPERSEDED'
   where user_id = p_user and status = 'pending';

  insert into credit_orders (order_id, toss_mode, user_id, provider, pack_id, amount, paid_credits, bonus_credits, pricing_version,
                             status, idempotency_key, consented_at, terms_version, refund_policy_version,
                             shown_amount, shown_credits, shown_credits_per_problem, age_declaration, guardian_consent_id)
  values (p_order_id, p_toss_mode, p_user, 'toss', v_pack.id, v_pack.amount, v_pack.credits, v_pack.bonus_credits, p_pricing_version,
          'pending', 'cf_' || p_order_id, coalesce(p_consented_at, now()), p_terms_version, p_refund_policy_version,
          p_shown_amount, p_shown_credits, p_shown_credits_per_problem, p_age_declaration, p_guardian_consent_id)
  returning * into v_order;

  return jsonb_build_object('outcome', 'created', 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-3. 승인 시작(pending → confirming, 하나만). 반환 outcome: claimed(order) | not_pending(order) | not_found
--   paymentKey는 여기서 저장하지 않는다(코드 리뷰 2026-12-20): 승인 전 사용자 입력이 고유 열(credit_orders_payment_key_key)을
--   차지하지 않게, apply_paid가 토스 응답의 paymentKey로만 저장한다.
-- 초기 초안의 2인자 서명(p_order_id, p_payment_key)이 테스트 브랜치에 남아 있으면 지운다(paymentKey는 apply_paid에서만 저장).
drop function if exists public.credit_order_begin_confirm(text, text);

create or replace function public.credit_order_begin_confirm(p_order_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
begin
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_order.status <> 'pending' then
    return jsonb_build_object('outcome', 'not_pending', 'order', public.credit_order_json(v_order));
  end if;
  update credit_orders
     set status = 'confirming', confirm_started_at = now()
   where id = v_order.id
  returning * into v_order;
  return jsonb_build_object('outcome', 'claimed', 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-4. 승인·지급(apply_paid). 한 트랜잭션에서 주문 paid + 유상·보너스 lot(credit_order_id) + 원장 grant + 잔액.
--   토스가 DONE(조회로 확인한 값)일 때만 부른다. 실패·만료로 닫힌 주문도 토스가 승인했으면 지급한다(돈을 받았으므로 — 서버가 알림).
--   반환 outcome: paid(previous_status, balance, order) | duplicate(order) | amount_mismatch(order) | user_missing(order) | not_found
create or replace function public.credit_order_apply_paid(
  p_order_id text,
  p_payment_key text,
  p_total_amount int,
  p_approved_at timestamptz,
  p_raw jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid;
  v_account credit_accounts%rowtype;
  v_order credit_orders%rowtype;
  v_previous text;
  v_balance int;
  v_key text;
begin
  select user_id into v_user from credit_orders where order_id = p_order_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_user is not null then
    insert into credit_accounts (user_id) values (v_user) on conflict (user_id) do nothing;
    select * into v_account from credit_accounts where user_id = v_user for update;
  end if;

  select * into v_order from credit_orders where order_id = p_order_id for update;
  if v_order.status in ('paid', 'canceled', 'partial_canceled') then
    return jsonb_build_object('outcome', 'duplicate', 'order', public.credit_order_json(v_order));
  end if;
  -- 지급 전 취소가 확인된 주문(실패 사유 TOSS_CANCELED_BEFORE_GRANT, 또는 남은 금액 자동 취소 기록이 있음)은 늦게 온 DONE 응답으로도
  -- 지급하지 않는다(confirm이 DONE을 들고 있는 사이 웹훅·tick이 PARTIAL_CANCELED로 닫은 경우 — 2026-12-20 리뷰).
  if v_order.failure_code = 'TOSS_CANCELED_BEFORE_GRANT'
     or exists (select 1 from credit_refunds where credit_order_id = v_order.id and kind = 'auto_remainder') then
    return jsonb_build_object('outcome', 'canceled_before_grant', 'order', public.credit_order_json(v_order));
  end if;
  if p_total_amount is distinct from v_order.amount then
    return jsonb_build_object('outcome', 'amount_mismatch', 'order', public.credit_order_json(v_order));
  end if;
  if v_order.user_id is null or v_account.id is null then
    return jsonb_build_object('outcome', 'user_missing', 'order', public.credit_order_json(v_order));
  end if;

  v_previous := v_order.status;
  v_key := 'credit_order:' || v_order.id::text;
  if exists (select 1 from credit_ledger where idempotency_key = v_key) then
    -- 지급은 됐는데 주문 상태만 남았다(이론상 없음 — 같은 트랜잭션). 상태만 맞춘다.
    update credit_orders set status = 'paid', paid_at = coalesce(paid_at, p_approved_at, now()), granted_at = coalesce(granted_at, now())
     where id = v_order.id returning * into v_order;
    return jsonb_build_object('outcome', 'duplicate', 'order', public.credit_order_json(v_order));
  end if;

  insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref, credit_order_id)
  values (v_account.id, v_order.user_id, 'paid', 'toss', v_order.paid_credits, v_order.paid_credits, null, v_key, v_order.order_id, v_order.id);
  if v_order.bonus_credits > 0 then
    insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref, credit_order_id)
    values (v_account.id, v_order.user_id, 'bonus', 'toss', v_order.bonus_credits, v_order.bonus_credits, null, v_key, v_order.order_id, v_order.id);
  end if;

  update credit_accounts set balance = balance + v_order.paid_credits + v_order.bonus_credits
   where id = v_account.id returning balance into v_balance;

  insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after, idempotency_key, source, ref)
  values (v_account.id, v_order.user_id, 'grant', v_order.paid_credits + v_order.bonus_credits, v_order.paid_credits, v_order.bonus_credits,
          v_balance, v_key, 'toss', v_order.order_id);

  update credit_orders
     set status = 'paid',
         payment_key = coalesce(p_payment_key, payment_key),
         paid_at = coalesce(p_approved_at, now()),
         granted_at = now(),
         raw_response = coalesce(p_raw, raw_response),
         failure_code = null,
         failure_message = null
   where id = v_order.id
  returning * into v_order;

  return jsonb_build_object('outcome', 'paid', 'previous_status', v_previous, 'balance', v_balance, 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-5. 실패 확정(결제 실패·사용자 취소·조회 결과 ABORTED/EXPIRED). p_from 상태일 때만 바꾼다.
--   반환 outcome: failed(order) | unchanged(order) | not_found
create or replace function public.credit_order_mark_failed(
  p_order_id text,
  p_code text,
  p_message text,
  p_from text[],
  p_raw jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
begin
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if not (v_order.status = any(coalesce(p_from, array[]::text[]))) or v_order.status not in ('pending', 'confirming', 'unknown') then
    return jsonb_build_object('outcome', 'unchanged', 'order', public.credit_order_json(v_order));
  end if;
  update credit_orders
     set status = 'failed', failure_code = left(p_code, 64), failure_message = left(p_message, 300), raw_response = coalesce(p_raw, raw_response)
   where id = v_order.id
  returning * into v_order;
  return jsonb_build_object('outcome', 'failed', 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-6. 응답 유실(confirming → unknown). 조회로 확정하기 전에는 다시 승인하지 않는다.
--   반환 outcome: unknown(order) | unchanged(order) | not_found
create or replace function public.credit_order_mark_unknown(p_order_id text, p_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
begin
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_order.status <> 'confirming' then
    return jsonb_build_object('outcome', 'unchanged', 'order', public.credit_order_json(v_order));
  end if;
  update credit_orders set status = 'unknown', failure_code = left(p_code, 64) where id = v_order.id returning * into v_order;
  return jsonb_build_object('outcome', 'unknown', 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-7. pending 만료(30분, tick). 서버가 토스 조회로 승인이 없음을 확인한 뒤 부른다(DONE이면 apply_paid).
--   반환 outcome: expired(order) | unchanged(order) | not_found
create or replace function public.credit_order_expire_pending(p_order_id text, p_older_than timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
begin
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_order.status <> 'pending' or v_order.created_at > p_older_than then
    return jsonb_build_object('outcome', 'unchanged', 'order', public.credit_order_json(v_order));
  end if;
  update credit_orders set status = 'expired', failure_code = 'EXPIRED' where id = v_order.id returning * into v_order;
  return jsonb_build_object('outcome', 'expired', 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-8. 환불 요청(검증 + refund_hold). 금액·회수 수량은 서버(TS, creditRefundRules.ts)가 계산하고,
--   이 함수는 잠금 안에서 그 계산의 전제(주문 lot 남은 양 = p_expect_*)가 그대로인지 다시 확인한다(D-5).
--   반환 outcome: requested(refund) | existing(refund) | key_conflict | order_not_found | order_not_refundable | refund_in_progress | hold_active
--                 | quote_changed | exceeds
create or replace function public.credit_refund_request(
  p_order_id text,
  p_kind text,
  p_amount int,
  p_reclaim_paid int,
  p_reclaim_bonus int,
  p_expect_paid_remaining int,
  p_expect_bonus_remaining int,
  p_requested_at timestamptz,
  p_idempotency_key text,
  p_reason text,
  p_admin uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing credit_refunds%rowtype;
  v_order credit_orders%rowtype;
  v_account_id uuid;
  v_balance int;
  v_paid_remaining int;
  v_bonus_remaining int;
  v_refund credit_refunds%rowtype;
  v_lot record;
  v_need int;
  v_take int;
  v_alloc jsonb := '[]'::jsonb;
  v_total int;
begin
  if p_kind not in ('withdrawal_7d', 'paid_balance', 'claim') or p_amount is null or p_amount <= 0
     or coalesce(p_reclaim_paid, -1) < 0 or coalesce(p_reclaim_bonus, -1) < 0
     or p_idempotency_key is null or p_reason is null or btrim(p_reason) = '' or p_requested_at is null then
    raise exception 'credit_refund_request: invalid arguments' using errcode = '22023';
  end if;

  select * into v_order from credit_orders where order_id = p_order_id;
  select * into v_existing from credit_refunds where idempotency_key = p_idempotency_key;
  if found then
    -- 같은 키가 다른 주문·종류의 환불에 쓰였으면 이어 가지 않는다(코드 리뷰 2026-12-20).
    if v_order.id is null or v_existing.credit_order_id <> v_order.id or v_existing.kind <> p_kind then
      return jsonb_build_object('outcome', 'key_conflict');
    end if;
    return jsonb_build_object('outcome', 'existing', 'refund', to_jsonb(v_existing));
  end if;

  if v_order.id is null then
    return jsonb_build_object('outcome', 'order_not_found');
  end if;
  -- 계정(잠금 1순위). 탈퇴 회원이면 credit_accounts.user_id가 null이라 그 주문 lot의 계정으로 찾는다.
  select account_id into v_account_id from credit_lots where credit_order_id = v_order.id limit 1;
  if v_account_id is null then
    return jsonb_build_object('outcome', 'order_not_refundable', 'order', public.credit_order_json(v_order));
  end if;
  select balance into v_balance from credit_accounts where id = v_account_id for update;

  select * into v_order from credit_orders where id = v_order.id for update;
  -- 잠근 뒤 멱등 재확인(같은 키 동시 요청).
  select * into v_existing from credit_refunds where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.credit_order_id <> v_order.id or v_existing.kind <> p_kind then
      return jsonb_build_object('outcome', 'key_conflict');
    end if;
    return jsonb_build_object('outcome', 'existing', 'refund', to_jsonb(v_existing));
  end if;
  if v_order.status not in ('paid', 'partial_canceled') or v_order.payment_key is null then
    return jsonb_build_object('outcome', 'order_not_refundable', 'order', public.credit_order_json(v_order));
  end if;
  if exists (select 1 from credit_refunds where credit_order_id = v_order.id and status in ('requested', 'unknown')) then
    return jsonb_build_object('outcome', 'refund_in_progress', 'order', public.credit_order_json(v_order));
  end if;
  if exists (
    select 1
      from credit_charges c
      cross join lateral jsonb_to_recordset(c.lot_allocations) as x(lot_id uuid, kind text, credits int)
     where c.account_id = v_account_id
       and c.status = 'held'
       and x.lot_id in (select id from credit_lots where credit_order_id = v_order.id)
  ) then
    return jsonb_build_object('outcome', 'hold_active', 'order', public.credit_order_json(v_order));
  end if;

  perform 1 from credit_lots where credit_order_id = v_order.id for update;
  select coalesce(sum(remaining_credits) filter (where kind = 'paid'), 0),
         coalesce(sum(remaining_credits) filter (where kind = 'bonus'), 0)
    into v_paid_remaining, v_bonus_remaining
    from credit_lots where credit_order_id = v_order.id;
  if v_paid_remaining <> p_expect_paid_remaining or v_bonus_remaining <> p_expect_bonus_remaining then
    return jsonb_build_object('outcome', 'quote_changed', 'paid_remaining', v_paid_remaining, 'bonus_remaining', v_bonus_remaining,
                              'order', public.credit_order_json(v_order));
  end if;
  if p_reclaim_paid > v_paid_remaining or p_reclaim_bonus > v_bonus_remaining or p_amount > v_order.amount - v_order.refunded_amount then
    return jsonb_build_object('outcome', 'exceeds', 'order', public.credit_order_json(v_order));
  end if;

  insert into credit_refunds (credit_order_id, user_id, kind, refund_amount, fee_amount, reclaimed_paid, reclaimed_bonus,
                              status, idempotency_key, admin_user_id, reason, requested_at)
  values (v_order.id, v_order.user_id, p_kind, p_amount, 0, p_reclaim_paid, p_reclaim_bonus,
          'requested', p_idempotency_key, p_admin, left(p_reason, 200), p_requested_at)
  returning * into v_refund;

  -- 회수할 수량만 묶는다(유상 → 보너스, 같은 종류는 lot 생성 순서).
  for v_lot in
    select id, kind, remaining_credits from credit_lots
     where credit_order_id = v_order.id and remaining_credits > 0
     order by case kind when 'paid' then 0 else 1 end, created_at asc, id asc
  loop
    v_need := case when v_lot.kind = 'paid' then p_reclaim_paid else p_reclaim_bonus end
              - coalesce((select sum((a ->> 'credits')::int) from jsonb_array_elements(v_alloc) a where a ->> 'kind' = v_lot.kind), 0);
    continue when v_need <= 0;
    v_take := least(v_need, v_lot.remaining_credits);
    update credit_lots set remaining_credits = remaining_credits - v_take where id = v_lot.id;
    v_alloc := v_alloc || jsonb_build_array(jsonb_build_object('lot_id', v_lot.id, 'kind', v_lot.kind, 'credits', v_take));
  end loop;

  v_total := p_reclaim_paid + p_reclaim_bonus;
  if v_total > 0 then
    update credit_accounts set balance = balance - v_total where id = v_account_id returning balance into v_balance;
    insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                               idempotency_key, source, ref, reason, actor)
    values (v_account_id, v_order.user_id, 'refund_hold', -v_total, -p_reclaim_paid, -p_reclaim_bonus, v_balance,
            'refund_hold:' || v_refund.id::text, 'toss', v_order.order_id, left(p_reason, 200), p_admin::text);
  end if;
  update credit_refunds set reclaim_allocations = v_alloc where id = v_refund.id returning * into v_refund;

  return jsonb_build_object('outcome', 'requested', 'refund', to_jsonb(v_refund), 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-9. 환불 반영. p_outcome: done(원장 refund, 주문 canceled/partial_canceled) | failed(원장 refund_release, 같은 lot 복구)
--      | unknown(응답 유실 — tick이 같은 키로 다시 보낸다) | resent(재전송 기록만)
--   반환 outcome: applied(refund, order) | already(refund, order) | not_found
create or replace function public.credit_refund_apply(p_refund_id uuid, p_outcome text, p_toss_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_refund credit_refunds%rowtype;
  v_order credit_orders%rowtype;
  v_account_id uuid;
  v_balance int;
  v_alloc record;
  v_total int;
begin
  if p_outcome not in ('done', 'failed', 'unknown', 'resent') then
    raise exception 'credit_refund_apply: invalid outcome %', p_outcome using errcode = '22023';
  end if;
  select * into v_refund from credit_refunds where id = p_refund_id;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  select account_id into v_account_id from credit_lots where credit_order_id = v_refund.credit_order_id limit 1;
  select balance into v_balance from credit_accounts where id = v_account_id for update;
  select * into v_order from credit_orders where id = v_refund.credit_order_id for update;
  select * into v_refund from credit_refunds where id = p_refund_id for update;

  if v_refund.status in ('done', 'failed') then
    return jsonb_build_object('outcome', 'already', 'refund', to_jsonb(v_refund), 'order', public.credit_order_json(v_order));
  end if;

  if p_outcome in ('unknown', 'resent') then
    update credit_refunds
       set status = 'unknown',
           toss_code = coalesce(left(p_toss_code, 64), toss_code),
           resend_count = resend_count + case when p_outcome = 'resent' then 1 else 0 end,
           last_resent_at = case when p_outcome = 'resent' then now() else last_resent_at end
     where id = v_refund.id
    returning * into v_refund;
    return jsonb_build_object('outcome', 'applied', 'refund', to_jsonb(v_refund), 'order', public.credit_order_json(v_order));
  end if;

  v_total := v_refund.reclaimed_paid + v_refund.reclaimed_bonus;
  if p_outcome = 'done' then
    if v_total > 0 then
      insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                                 idempotency_key, source, ref, reason, actor)
      values (v_account_id, v_order.user_id, 'refund', 0, 0, 0, v_balance,
              'refund:' || v_refund.id::text, 'toss', v_order.order_id, v_refund.reason, v_refund.admin_user_id::text);
    end if;
    -- auto_remainder는 지급 전 주문의 남은 금액 취소라 주문(failed)·refunded_amount를 바꾸지 않는다(canceled로 바꾸면 지급된 주문처럼 보인다).
    if v_refund.kind <> 'auto_remainder' then
      update credit_orders
         set refunded_amount = refunded_amount + v_refund.refund_amount,
             status = case when refunded_amount + v_refund.refund_amount >= amount then 'canceled' else 'partial_canceled' end
       where id = v_order.id
      returning * into v_order;
    end if;
    update credit_refunds set status = 'done', done_at = now(), toss_code = null where id = v_refund.id returning * into v_refund;
  else
    for v_alloc in
      select x.lot_id, x.kind, x.credits from jsonb_to_recordset(v_refund.reclaim_allocations) as x(lot_id uuid, kind text, credits int)
    loop
      update credit_lots set remaining_credits = remaining_credits + v_alloc.credits where id = v_alloc.lot_id;
    end loop;
    if v_total > 0 then
      update credit_accounts set balance = balance + v_total where id = v_account_id returning balance into v_balance;
      insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                                 idempotency_key, source, ref, reason, actor)
      values (v_account_id, v_order.user_id, 'refund_release', v_total, v_refund.reclaimed_paid, v_refund.reclaimed_bonus, v_balance,
              'refund_release:' || v_refund.id::text, 'toss', v_order.order_id, coalesce(left(p_toss_code, 64), 'cancel_failed'),
              v_refund.admin_user_id::text);
    end if;
    update credit_refunds set status = 'failed', done_at = now(), toss_code = coalesce(left(p_toss_code, 64), toss_code)
     where id = v_refund.id returning * into v_refund;
  end if;

  return jsonb_build_object('outcome', 'applied', 'refund', to_jsonb(v_refund), 'order', public.credit_order_json(v_order));
end;
$$;

-- 8-9b. 남은 금액 자동 취소 요청(2026-12-20 오너 결정). 지급 전 주문이 토스에서 PARTIAL_CANCELED일 때 서버가 부른다.
--   키 'cra_' || order_id로 주문당 1건(동시 감지 → 1행). 아직 보내지 않은(requested) 행은 금액을 토스 최신 값으로 고친다.
--   반환 outcome: requested(refund) | existing(refund — 보낸 뒤라 금액 고정, 또는 끝남) | order_not_found | order_granted(지급된 주문 — 대상 아님)
create or replace function public.credit_auto_remainder_request(p_order_id text, p_amount int, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
  v_refund credit_refunds%rowtype;
  v_key text;
begin
  if p_amount is null or p_amount <= 0 or p_reason is null or length(p_reason) not between 1 and 200 then
    raise exception 'credit_auto_remainder_request: invalid arguments' using errcode = '22023';
  end if;
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'order_not_found');
  end if;
  if v_order.status in ('paid', 'partial_canceled', 'canceled') or v_order.granted_at is not null then
    return jsonb_build_object('outcome', 'order_granted');
  end if;
  if p_amount > v_order.amount then
    raise exception 'credit_auto_remainder_request: amount exceeds order' using errcode = '22023';
  end if;
  v_key := 'cra_' || v_order.order_id;
  select * into v_refund from credit_refunds where idempotency_key = v_key for update;
  if found then
    if v_refund.status = 'requested' and v_refund.refund_amount <> p_amount then
      update credit_refunds set refund_amount = p_amount where id = v_refund.id returning * into v_refund;
    end if;
    return jsonb_build_object('outcome', case when v_refund.status = 'requested' then 'requested' else 'existing' end, 'refund', to_jsonb(v_refund));
  end if;
  insert into credit_refunds (credit_order_id, user_id, kind, refund_amount, fee_amount, reclaimed_paid, reclaimed_bonus,
                              reclaim_allocations, status, idempotency_key, admin_user_id, reason, requested_at)
  values (v_order.id, v_order.user_id, 'auto_remainder', p_amount, 0, 0, 0, '[]'::jsonb, 'requested', v_key, null, p_reason, now())
  returning * into v_refund;
  return jsonb_build_object('outcome', 'requested', 'refund', to_jsonb(v_refund));
end;
$$;

-- 8-10. 원장 정합성 보고(일일 대조, 읽기 전용). 각 목록 최대 50행. 기대: 모두 빈 배열.
--   account: balance ≠ lot 남은 양 합 또는 ≠ 원장 delta 합(= 마지막 balance_after. 같은 트랜잭션 안 여러 행의 created_at 동률을 피하려고 합으로 본다)
--   order: 지급된 주문(paid·partial_canceled·canceled)의 grant 원장이 없거나 수량이 다름 / 지급 안 된 주문에 grant 원장이 있음
--   charge: held 차감의 lot_allocations 합 ≠ credits
create or replace function public.credit_reconcile_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_accounts jsonb;
  v_orders jsonb;
  v_charges jsonb;
begin
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_accounts from (
    select a.id as account_id, a.balance,
           coalesce((select sum(l.remaining_credits) from credit_lots l where l.account_id = a.id), 0) as lots,
           coalesce((select sum(g.delta) from credit_ledger g where g.account_id = a.id), 0) as ledger
      from credit_accounts a
     where a.balance <> coalesce((select sum(l.remaining_credits) from credit_lots l where l.account_id = a.id), 0)
        or a.balance <> coalesce((select sum(g.delta) from credit_ledger g where g.account_id = a.id), 0)
     limit 50
  ) x;

  select coalesce(jsonb_agg(y), '[]'::jsonb) into v_orders from (
    select o.order_id, o.status, o.paid_credits + o.bonus_credits as expected, g.delta as granted
      from credit_orders o
      left join credit_ledger g on g.idempotency_key = 'credit_order:' || o.id::text
     where (o.status in ('paid', 'partial_canceled', 'canceled') and (g.id is null or g.delta <> o.paid_credits + o.bonus_credits))
        or (o.status not in ('paid', 'partial_canceled', 'canceled') and g.id is not null)
     limit 50
  ) y;

  select coalesce(jsonb_agg(z), '[]'::jsonb) into v_charges from (
    select c.id as charge_id, c.credits,
           coalesce((select sum((e ->> 'credits')::int) from jsonb_array_elements(c.lot_allocations) e), 0) as allocated
      from credit_charges c
     where c.status = 'held'
       and c.credits <> coalesce((select sum((e ->> 'credits')::int) from jsonb_array_elements(c.lot_allocations) e), 0)
     limit 50
  ) z;

  return jsonb_build_object('accounts', v_accounts, 'orders', v_orders, 'charges', v_charges);
end;
$$;

revoke execute on function public.credit_order_json(credit_orders) from public, anon, authenticated;
revoke execute on function public.credit_hold(uuid, text, int, text, text, int) from public, anon, authenticated;
revoke execute on function public.credit_order_create(uuid, text, text, text, text, text, text, int, int, int, text, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.credit_order_begin_confirm(text) from public, anon, authenticated;
revoke execute on function public.credit_order_apply_paid(text, text, int, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function public.credit_order_mark_failed(text, text, text, text[], jsonb) from public, anon, authenticated;
revoke execute on function public.credit_order_mark_unknown(text, text) from public, anon, authenticated;
revoke execute on function public.credit_order_expire_pending(text, timestamptz) from public, anon, authenticated;
revoke execute on function public.credit_refund_request(text, text, int, int, int, int, int, timestamptz, text, text, uuid) from public, anon, authenticated;
revoke execute on function public.credit_refund_apply(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.credit_auto_remainder_request(text, int, text) from public, anon, authenticated;
revoke execute on function public.credit_reconcile_report() from public, anon, authenticated;
grant execute on function public.credit_order_json(credit_orders) to service_role;
grant execute on function public.credit_hold(uuid, text, int, text, text, int) to service_role;
grant execute on function public.credit_order_create(uuid, text, text, text, text, text, text, int, int, int, text, uuid, timestamptz) to service_role;
grant execute on function public.credit_order_begin_confirm(text) to service_role;
grant execute on function public.credit_order_apply_paid(text, text, int, timestamptz, jsonb) to service_role;
grant execute on function public.credit_order_mark_failed(text, text, text, text[], jsonb) to service_role;
grant execute on function public.credit_order_mark_unknown(text, text) to service_role;
grant execute on function public.credit_order_expire_pending(text, timestamptz) to service_role;
grant execute on function public.credit_refund_request(text, text, int, int, int, int, int, timestamptz, text, text, uuid) to service_role;
grant execute on function public.credit_refund_apply(uuid, text, text) to service_role;
grant execute on function public.credit_auto_remainder_request(text, int, text) to service_role;
grant execute on function public.credit_reconcile_report() to service_role;

commit;
