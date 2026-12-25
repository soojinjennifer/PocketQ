-- 만 19세 미만 크레딧 충전: 충전 1건마다 받는 보호자(법정대리인) 동의
-- 기준: 2026-12-25 오너 승인(Figma "유료 서비스 전체 시나리오" 레인 ④), docs/prd/L1_BILLING.md §4.5·§6B.8, 약관 v1.2 제6조의8 제2·3항,
--       docs/API_SPEC.md "만 19세 미만 충전 동의".
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 20270206000000_billing_credits_c2.sql · 20270208000000_credit_expiry_1y.sql · 20270209000000_guardian_identity.sql 적용 완료.
--       (선행 파일이 없으면 이 파일은 오류로 끝나고 아무것도 바뀌지 않는다 — 한 트랜잭션.)
-- 적용 순서: **이 파일 → API 배포 → 웹 배포 → (처리방침 고지가 끝난 뒤) env MINOR_CREDIT_PURCHASE_ENABLED=true**.
--   - SQL 없이 새 API가 돌면: 구독 동의는 예전 컬럼으로 읽어 지금과 같고, 만 19세 미만 충전은 env가 꺼져 있어 지금처럼 403이다.
--   - SQL만 적용되고 API가 예전이면: 예전 API는 scope를 모르고 기본값 'subscription'으로 저장한다 — 지금과 같다.
--
-- 바뀌는 것
--   1. guardian_consents.scope('subscription' | 'credit_packs', 기본 'subscription')와 충전 조건 컬럼(shown_pack_id 등), consumed_order_id.
--   2. "학생당 pending 1건"을 "학생·scope당 pending 1건"으로(구독 동의와 충전 동의는 따로 받는다).
--   3. credit_order_create 재정의: 보호자 동의 id가 있으면 같은 학생·충전권·금액·크레딧·차감 조건의 유효한 동의인지 확인(outcome guardian_consent_invalid).
--   4. credit_order_begin_confirm 재정의: 토스 승인 직전에 동의를 잠그고 다시 확인한 뒤 그 주문에 쓴다(consumed_order_id).
--      철회·기간 지남·다른 주문에 이미 씀이면 guardian_consent_invalid — 토스를 부르지 않는다.
--   5. 트리거 credit_orders_guardian_consent_sync: 결제가 실패로 끝난 주문은 동의를 되돌리고(다시 결제할 수 있다), 지급된 주문은 동의를 쓴 것으로 남긴다.
--   6. billing_guardian_revoke 재정의: scope가 credit_packs면 구독을 건드리지 않는다. 이미 지급한 크레딧은 그대로 둔다.
--   7. credit_order_json에 guardian_consent_id를 싣는다.
--
-- 동의 유효 기간: 승인한 때부터 7일(credit_guardian_consent_usable 한 곳에서만 정한다 — 서버 상수 CREDIT_GUARDIAN_CONSENT_USABLE_MS와 같다).
-- 잠금 순서: credit_accounts → credit_orders → guardian_consents. 철회는 guardian_consents만 잠근다.
--
-- 재실행 안전: add column if not exists, drop constraint/index/trigger if exists 후 생성, create or replace function. 이전 단계 파일은 고치지 않는다.
--
-- 적용 뒤 확인: supabase/checks/guardian_credit_consent_verify.sql
-- 롤백: 되돌리지 않아도 된다. 만 19세 미만 충전은 env MINOR_CREDIT_PURCHASE_ENABLED를 끄면 닫힌다.

begin;

-- 1. 컬럼
alter table guardian_consents add column if not exists scope text not null default 'subscription';
alter table guardian_consents add column if not exists shown_pack_id text references credit_packs(id) on delete restrict;
alter table guardian_consents add column if not exists shown_credits int;
alter table guardian_consents add column if not exists shown_bonus_credits int;
alter table guardian_consents add column if not exists shown_credits_per_problem int;
alter table guardian_consents add column if not exists shown_won_per_credit int;
alter table guardian_consents add column if not exists shown_pricing_version text;
alter table guardian_consents add column if not exists consumed_order_id uuid references credit_orders(id) on delete set null;

alter table guardian_consents drop constraint if exists guardian_consents_scope_check;
alter table guardian_consents add constraint guardian_consents_scope_check check (scope in ('subscription', 'credit_packs'));

-- 충전 동의는 보여 준 조건이 모두 있어야 하고, 구독 조건 칸(shown_plan_id)은 비운다.
alter table guardian_consents drop constraint if exists guardian_consents_credit_conditions_check;
alter table guardian_consents add constraint guardian_consents_credit_conditions_check check (
  scope <> 'credit_packs'
  or (shown_plan_id is null and shown_pack_id is not null and shown_amount is not null and shown_credits is not null
      and shown_bonus_credits is not null and shown_credits_per_problem is not null and shown_won_per_credit is not null
      and shown_pricing_version is not null)
);

-- 주문 1건에는 동의 1건만.
create unique index if not exists guardian_consents_consumed_order_key
  on guardian_consents (consumed_order_id)
  where consumed_order_id is not null;

-- 2. 학생·scope당 pending 1건
drop index if exists guardian_consents_one_pending_per_user;
create unique index if not exists guardian_consents_one_pending_per_user_scope
  on guardian_consents (user_id, scope)
  where status = 'pending';

-- 3. 동의가 지금 이 조건의 충전에 쓸 수 있는지(소비 여부는 부르는 쪽이 본다).
create or replace function public.credit_guardian_consent_usable(
  p_consent guardian_consents,
  p_user uuid,
  p_pack_id text,
  p_amount int,
  p_credits int,
  p_bonus_credits int,
  p_pricing_version text
)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(
    p_consent.scope = 'credit_packs'
    and p_consent.status = 'approved'
    and p_consent.user_id = p_user
    and p_consent.identity_verified_at is not null
    and p_consent.decided_at > now() - interval '7 days'
    and p_consent.shown_pack_id = p_pack_id
    and p_consent.shown_amount = p_amount
    and p_consent.shown_credits = p_credits
    and p_consent.shown_bonus_credits = p_bonus_credits
    and p_consent.shown_pricing_version = p_pricing_version,
    false);
$$;

-- 4. 주문 행 → jsonb(C2 본문 + guardian_consent_id)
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
    'created_at', p_order.created_at, 'updated_at', p_order.updated_at, 'guardian_consent_id', p_order.guardian_consent_id
  );
$$;

-- 5. 주문 생성(C2 본문 + 보호자 동의 확인).
--   만 19세 미만 주문은 동의가 있어야 하고, 동의 id가 있으면 조건이 모두 맞아야 한다. 여기서는 동의를 소비하지 않는다(결제창을 닫고 다시 열 수 있다).
--   반환 outcome: created(order) | in_progress(order) | pack_not_found | conditions_changed | guardian_consent_invalid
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
  v_consent guardian_consents%rowtype;
begin
  if p_user is null or p_order_id is null or p_pack_id is null then
    raise exception 'credit_order_create: invalid arguments' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('credit_order:' || p_user::text, 0));

  select * into v_pack from credit_packs where id = p_pack_id and is_active;
  if not found then
    return jsonb_build_object('outcome', 'pack_not_found');
  end if;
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

  if p_age_declaration = 'minor_under_19' and p_guardian_consent_id is null then
    return jsonb_build_object('outcome', 'guardian_consent_invalid');
  end if;
  if p_guardian_consent_id is not null then
    -- 잠그지 않는다(승인 직전 begin_confirm이 잠그고 다시 본다).
    select * into v_consent from guardian_consents where id = p_guardian_consent_id;
    if not found or v_consent.consumed_order_id is not null
       or not public.credit_guardian_consent_usable(v_consent, p_user, v_pack.id, v_pack.amount, v_pack.credits, v_pack.bonus_credits, p_pricing_version) then
      return jsonb_build_object('outcome', 'guardian_consent_invalid');
    end if;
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

-- 6. 승인 시작(C2 본문 + 보호자 동의 소비).
--   반환 outcome: claimed(order) | not_pending(order) | guardian_consent_invalid(order — failed로 닫힘) | not_found
create or replace function public.credit_order_begin_confirm(p_order_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order credit_orders%rowtype;
  v_consent guardian_consents%rowtype;
begin
  select * into v_order from credit_orders where order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_order.status <> 'pending' then
    return jsonb_build_object('outcome', 'not_pending', 'order', public.credit_order_json(v_order));
  end if;

  if v_order.age_declaration = 'minor_under_19' or v_order.guardian_consent_id is not null then
    -- 철회(billing_guardian_revoke)와 같은 행을 잠근다: 먼저 끝난 쪽이 이긴다.
    select * into v_consent from guardian_consents where id = v_order.guardian_consent_id for update;
    if not found or v_consent.consumed_order_id is not null
       or not public.credit_guardian_consent_usable(v_consent, v_order.user_id, v_order.pack_id, v_order.amount, v_order.paid_credits,
                                                    v_order.bonus_credits, v_order.pricing_version) then
      update credit_orders
         set status = 'failed', failure_code = 'GUARDIAN_CONSENT_INVALID', failure_message = '보호자 동의를 확인할 수 없어 결제하지 않았어요.'
       where id = v_order.id
      returning * into v_order;
      return jsonb_build_object('outcome', 'guardian_consent_invalid', 'order', public.credit_order_json(v_order));
    end if;
    update guardian_consents set consumed_order_id = v_order.id where id = v_consent.id;
  end if;

  update credit_orders
     set status = 'confirming', confirm_started_at = now()
   where id = v_order.id
  returning * into v_order;
  return jsonb_build_object('outcome', 'claimed', 'order', public.credit_order_json(v_order));
end;
$$;

-- 7. 주문 결과에 동의를 맞춘다.
--   failed: 돈이 나가지 않았다 → 그 주문이 쓴 동의를 되돌린다. paid: 실패로 닫힌 뒤 늦게 승인이 확인돼 지급된 경우까지 다시 쓴 것으로 남긴다
--   (그사이 다른 주문이 이 동의를 썼으면 그대로 둔다 — 지급은 막지 않는다).
create or replace function public.credit_orders_guardian_consent_sync()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'failed' then
    update guardian_consents set consumed_order_id = null where id = new.guardian_consent_id and consumed_order_id = new.id;
  elsif new.status = 'paid' then
    update guardian_consents set consumed_order_id = new.id where id = new.guardian_consent_id and consumed_order_id is null;
  end if;
  return null;
end;
$$;

drop trigger if exists credit_orders_guardian_consent_sync on credit_orders;
create trigger credit_orders_guardian_consent_sync
  after update of status on credit_orders
  for each row
  when (new.guardian_consent_id is not null and new.status is distinct from old.status and new.status in ('failed', 'paid'))
  execute function public.credit_orders_guardian_consent_sync();

-- 8. 철회(20261201000000 본문 + scope 분기).
--   credit_packs: 구독을 건드리지 않는다. credit_order_paid = 이 동의로 이미 결제(승인 중 포함)했는지 — 그 크레딧은 그대로 쓴다.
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
  v_scope text;
  v_consumed uuid;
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
  returning id, user_id, scope, consumed_order_id into v_id, v_user, v_scope, v_consumed;

  if not found then
    select status into v_status from guardian_consents where revoke_token_hash = p_revoke_hash;
    return jsonb_build_object('applied', false, 'status', v_status);
  end if;

  if v_scope = 'credit_packs' then
    return jsonb_build_object('applied', true, 'status', 'revoked', 'provider', null, 'credit_order_paid', v_consumed is not null);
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

revoke execute on function public.credit_guardian_consent_usable(guardian_consents, uuid, text, int, int, int, text) from public, anon, authenticated;
revoke execute on function public.credit_order_json(credit_orders) from public, anon, authenticated;
revoke execute on function public.credit_order_create(uuid, text, text, text, text, text, text, int, int, int, text, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.credit_order_begin_confirm(text) from public, anon, authenticated;
revoke execute on function public.credit_orders_guardian_consent_sync() from public, anon, authenticated;
revoke execute on function public.billing_guardian_revoke(text, text, text) from public, anon, authenticated;
grant execute on function public.credit_guardian_consent_usable(guardian_consents, uuid, text, int, int, int, text) to service_role;
grant execute on function public.credit_order_json(credit_orders) to service_role;
grant execute on function public.credit_order_create(uuid, text, text, text, text, text, text, int, int, int, text, uuid, timestamptz) to service_role;
grant execute on function public.credit_order_begin_confirm(text) to service_role;
grant execute on function public.billing_guardian_revoke(text, text, text) to service_role;

-- PostgREST가 새 컬럼·함수를 바로 보도록(알림은 commit 때 전달된다).
notify pgrst, 'reload schema';

commit;
