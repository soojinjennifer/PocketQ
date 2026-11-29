-- 결제·구독 Phase 3-3: 관리자 해지 예약 되돌리기 차단(D4) · 지난 기간 주문 revoke_now 거부(D5, 요청·적용 두 단계)
-- 기준: 계획 .omc/plans/billing_phase3_3.md "오너 결정"(D-UNDO·D-REVOKE), L1_BILLING §4.4·§4.2·§8
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 1단계 두 파일 → 2단계 → 20261208000000_billing_phase3_schema.sql → 20261215000000_billing_phase3a_apple.sql
--       → 20270105000000_billing_phase3_2.sql 적용 완료.
-- 적용 순서(권장): **API 배포(3-3) → 이 파일**. 3-3 API는 RPC 결과 not_undoable·past_period를 알고, 이 파일이 없어도
--   서버가 먼저 같은 판정을 해서 막는다. 반대로 이 파일을 먼저 적용하면 이전 API가 새 outcome을 모르는 응답으로 보고 500을 낸다
--   (동작은 거절이라 데이터는 안전하지만 사용자에게 일반 오류가 보인다).
--   단, billing_apply_refund의 적용 단계 가드(QA M1 — 미확정 revoke_now가 갱신 뒤 반영되면 none으로 낮춤)는 **이 파일이 있어야만** 동작한다
--   (반영은 RPC 한 번이라 서버가 대신 막을 수 없다). 그래서 API 배포 직후 지체 없이 적용한다. 새 결과 필드 entitlement_downgraded는
--   이전 API가 무시하므로 이 함수만 보면 순서와 무관하게 안전하다.
-- 검증: supabase/checks/billing_phase3_3_verify.sql V1~V4.
--
-- 재실행 안전: create or replace function만 한다(시그니처 그대로). 이전 단계 파일은 고치지 않는다.
-- 함수 3개(billing_undo_cancel·billing_request_refund·billing_apply_refund) 본문은 20261208000000_billing_phase3_schema.sql의 정의를
-- 그대로 옮기고 "3-3" 표시한 조건만 더했다(apply는 결과에 entitlement_downgraded 필드 추가).
-- 보안: security definer · search_path = public 유지, 실행 권한은 service_role만(아래 revoke/grant 재실행).

begin;

-- 해지 취소. cancel_scheduled이고 기간 안일 때만. 미성년이면 같은 조건의 승인된 보호자 동의가 있어야 한다(G11).
-- 3-3: cancel_source = 'admin'(관리자 환불의 해지 예약)이면 not_undoable.
-- outcome: restored | not_found | managed_by_app_store | cancel_not_scheduled | period_ended | not_undoable | guardian_missing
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
  -- 3-3 D4: 관리자 해지 예약(환불 keep_until_period_end)은 사용자가 되돌릴 수 없다.
  if v_sub.cancel_source = 'admin' then
    return jsonb_build_object('outcome', 'not_undoable');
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

-- 환불 요청 등록: 주문을 잠그고 남은 금액 안인지 확인한 뒤 requested 행을 만든다. 같은 idempotency_key면 기존 행을 돌려준다.
-- 3-3: revoke_now인데 주문이 진행 중 구독의 현재 기간 주문이 아니면 past_period(같은 키 재호출 existing은 먼저 돌려준다).
-- outcome: created | existing | exceeds | in_progress | not_refundable | past_period | not_found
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
  v_sub subscriptions%rowtype;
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
  -- 3-3 D5: revoke_now는 구독의 현재 기간 주문에만. 진행 중 구독의 current_period_end와 주문 period_end가 다르면 거부한다.
  if p_action = 'revoke_now' then
    select * into v_sub from subscriptions where id = v_order.subscription_id;
    if found
       and v_sub.status in ('active', 'cancel_scheduled', 'past_due')
       and v_sub.current_period_end is not null
       and v_sub.current_period_end <> v_order.period_end then
      return jsonb_build_object('outcome', 'past_period');
    end if;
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
-- 3-3(QA M1, D-REVOKE 적용 단계): revoke_now인데 **반영 시점에** 진행 중 구독의 current_period_end가 주문 period_end와 다르면
--   (요청 뒤 미확정인 사이 갱신 결제가 성공해 지난 기간 주문이 됨) 구독을 refunded로 바꾸지 않는다(none으로 낮춤).
--   주문·환불 기록은 그대로 반영하고, 환불 행 error_code = 'REVOKE_PAST_PERIOD_DOWNGRADED'(entitlement_action은 요청값 그대로),
--   결과에 entitlement_downgraded = true(API가 [billing-alert] refund_revoke_downgraded를 낸다).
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
  v_sub subscriptions%rowtype;
  v_sub_status text;
  v_total int;
  v_downgraded boolean := false;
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
      -- 3-3 QA M1: 구독을 잠그고 반영 시점의 기간으로 다시 판정한다(갱신 RPC와 직렬화).
      select * into v_sub from subscriptions where id = v_order.subscription_id for update;
      if found
         and v_sub.status in ('active', 'cancel_scheduled', 'past_due')
         and v_sub.current_period_end is not null
         and v_sub.current_period_end <> v_order.period_end then
        v_downgraded := true;
        update payment_refunds set error_code = 'REVOKE_PAST_PERIOD_DOWNGRADED' where id = v_refund.id;
      else
        update subscriptions
           set status = 'refunded', refunded_at = now(), next_billing_at = null
         where id = v_order.subscription_id
           and status in ('active', 'cancel_scheduled', 'past_due');
      end if;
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
                            'canceled_amount', v_order.canceled_amount, 'subscription_status', v_sub_status,
                            'entitlement_downgraded', v_downgraded);
end;
$$;

revoke execute on function public.billing_undo_cancel(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.billing_request_refund(uuid, int, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.billing_apply_refund(uuid, text, text, text, jsonb) from public, anon, authenticated;

grant execute on function public.billing_undo_cancel(uuid, timestamptz) to service_role;
grant execute on function public.billing_request_refund(uuid, int, text, text, text, text) to service_role;
grant execute on function public.billing_apply_refund(uuid, text, text, text, jsonb) to service_role;

commit;
