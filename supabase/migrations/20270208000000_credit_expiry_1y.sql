-- 결제·선불 크레딧: 이용·환불 기간 1년(충전 거래마다 결제 승인 시각부터 1년, 지나면 남은 유상·보너스 소멸)
-- 기준: 2026-12-21 오너 결정(토스페이먼츠 '포인트 충전' 업종 조건 — 이용기간·환불가능기간 결제시점부터 1년 이내),
--       약관 v1.2 제6조의6 제7항·제6조의7 제4항(같은 날 수정), docs/API_SPEC.md "선불 크레딧 C2".
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 20270126000000_billing_credits.sql(C1)·20270206000000_billing_credits_c2.sql(C2) 적용 완료.
-- 적용 순서: API 배포와 무관.
--   - SQL 없이 새 API가 돌면: 10분 tick의 만료 단계는 함수가 없어(PGRST202·42883) 0건으로 넘어간다. 새 충전분에 만료일이 들어가지 않는다.
--   - SQL만 적용되고 API가 예전이면: 만료 정리는 차감(credit_hold) 때만 일어난다. 환불 견적의 1년 제한은 새 API에 있다.
--
-- 바뀌는 것
--   1. 원장 유형 `expire` 추가(소멸 기록, delta 음수, 멱등 키 `expire:<lot id>:<uuid>` — 환불 실패 복구로 되살아난 lot도 다시 소멸할 수 있다).
--   2. credit_expire_account(account) — 한 계정의 기간 지난 lot(remaining > 0, expires_at <= now())을 0으로, 잔액에서 빼고 원장 기록.
--      잠금 순서(C1·C2와 같다): credit_accounts → credit_lots. 내부용(실행 권한은 service_role만).
--   3. credit_expire_lots(limit) — 10분 tick이 부른다(`expireLots`). 기간 지난 lot이 있는 계정을 최대 limit개 정리.
--   4. credit_hold 재정의(C2 본문 + 잔액 판정 전 그 계정 만료 정리). 나머지 줄은 C2와 같다.
--   5. credit_order_apply_paid 재정의(C2 본문 + lot expires_at = 승인 시각 + 1년). 나머지 줄은 C2와 같다.
--   6. 이미 지급된 충전 주문 lot 중 expires_at이 비어 있는 것은 paid_at + 1년으로 채운다(운영 적용 시 0행 예상).
--   관리자 지급(admin_grant)·C1 credit_grant lot은 결제가 없어 만료일을 넣지 않는다(지금처럼 null).
--   환불: 남은 유상 잔액 환불(paid_balance)은 결제일부터 1년 안에 신청한 경우만 — 판정은 API 견적(creditRefundRules, `credits_expired`).
--
-- 재실행 안전: 제약은 drop if exists 후 다시 만든다, create or replace function, 백필은 null인 행만.
-- 이전 단계 파일은 고치지 않는다.

begin;

-- 1. 원장 유형
alter table credit_ledger drop constraint if exists credit_ledger_entry_type_check;
alter table credit_ledger add constraint credit_ledger_entry_type_check
  check (entry_type in ('grant', 'hold', 'commit', 'release', 'admin_grant', 'admin_revoke', 'refund_hold', 'refund', 'refund_release', 'expire'));

create index if not exists credit_lots_expiring_idx on credit_lots (expires_at) where remaining_credits > 0 and expires_at is not null;

-- 2. 한 계정 만료 정리
create or replace function public.credit_expire_account(p_account_id uuid)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid;
  v_balance int;
  v_lot record;
  v_count int := 0;
begin
  select user_id, balance into v_user, v_balance from credit_accounts where id = p_account_id for update;
  if not found then
    return 0;
  end if;
  for v_lot in
    select id, kind, source, remaining_credits, ref
      from credit_lots
     where account_id = p_account_id
       and remaining_credits > 0
       and expires_at is not null
       and expires_at <= now()
     order by expires_at asc, id asc
     for update
  loop
    update credit_lots set remaining_credits = 0 where id = v_lot.id;
    update credit_accounts set balance = balance - v_lot.remaining_credits where id = p_account_id returning balance into v_balance;
    insert into credit_ledger (account_id, user_id, entry_type, delta, paid_delta, bonus_delta, balance_after,
                               idempotency_key, source, ref, reason)
    values (p_account_id, v_user, 'expire', -v_lot.remaining_credits,
            case when v_lot.kind = 'paid' then -v_lot.remaining_credits else 0 end,
            case when v_lot.kind = 'bonus' then -v_lot.remaining_credits else 0 end,
            v_balance, 'expire:' || v_lot.id::text || ':' || gen_random_uuid()::text, v_lot.source, v_lot.ref,
            '이용 기간(결제일부터 1년) 만료');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- 3. tick용 일괄 정리
create or replace function public.credit_expire_lots(p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_account uuid;
  v_lots int := 0;
  v_accounts int := 0;
begin
  for v_account in
    select distinct account_id
      from credit_lots
     where remaining_credits > 0 and expires_at is not null and expires_at <= now()
     limit greatest(coalesce(p_limit, 200), 1)
  loop
    v_lots := v_lots + public.credit_expire_account(v_account);
    v_accounts := v_accounts + 1;
  end loop;
  return jsonb_build_object('expired_lots', v_lots, 'accounts', v_accounts);
end;
$$;

-- 4. 차감 예약(C2 본문 + 만료 정리)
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

  -- 이용 기간(결제일부터 1년)이 지난 lot을 먼저 소멸시킨다 — 잔액에 만료분이 남아 있으면 아래 lot 배분이 모자란다(credit_expiry_1y).
  if v_has_account then
    perform public.credit_expire_account(v_account.id);
    select * into v_account from credit_accounts where id = v_account.id;
  end if;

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

-- 5. 결제 승인 지급(C2 본문 + 만료일)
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
  v_expires timestamptz;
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

  -- 이용 기간: 결제 승인 시각부터 1년(유상·보너스 같음 — credit_expiry_1y).
  v_expires := coalesce(p_approved_at, now()) + interval '1 year';
  insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref, credit_order_id)
  values (v_account.id, v_order.user_id, 'paid', 'toss', v_order.paid_credits, v_order.paid_credits, v_expires, v_key, v_order.order_id, v_order.id);
  if v_order.bonus_credits > 0 then
    insert into credit_lots (account_id, user_id, kind, source, original_credits, remaining_credits, expires_at, grant_key, ref, credit_order_id)
    values (v_account.id, v_order.user_id, 'bonus', 'toss', v_order.bonus_credits, v_order.bonus_credits, v_expires, v_key, v_order.order_id, v_order.id);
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

-- 6. 이미 지급된 충전 lot 만료일 채우기
update credit_lots l
   set expires_at = o.paid_at + interval '1 year'
  from credit_orders o
 where l.credit_order_id = o.id
   and l.expires_at is null
   and o.paid_at is not null;

revoke execute on function public.credit_expire_account(uuid) from public, anon, authenticated;
revoke execute on function public.credit_expire_lots(int) from public, anon, authenticated;
revoke execute on function public.credit_hold(uuid, text, int, text, text, int) from public, anon, authenticated;
revoke execute on function public.credit_order_apply_paid(text, text, int, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.credit_expire_account(uuid) to service_role;
grant execute on function public.credit_expire_lots(int) to service_role;
grant execute on function public.credit_hold(uuid, text, int, text, text, int) to service_role;
grant execute on function public.credit_order_apply_paid(text, text, int, timestamptz, jsonb) to service_role;

commit;
