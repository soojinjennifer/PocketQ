-- 결제·구독 Phase 3-3 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: 20270112000000_billing_phase3_3.sql **적용 뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.
--       V2·V3은 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 `rollback;`을 한 번 더 실행한다.
-- '<회원 uuid>'에는 진행 중 구독이 없는 실제 회원 1명의 id를 넣는다(V2·V3 공통).
-- 시험 날짜는 2099년(항상 미래)이라 p_now = now()로 "기간 안"이 된다.

-- V1. RPC 실행 권한·보안 정의자 — 기대: 3행 모두 auth_exec = false, anon_exec = false, service_exec = true, security_definer = true
--     그리고 본문에 3-3 조건이 들어 있다: has_guard = true
select
  p.proname,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
  p.prosecdef as security_definer,
  case p.proname
    when 'billing_undo_cancel' then p.prosrc like '%not_undoable%'
    when 'billing_request_refund' then p.prosrc like '%past_period%'
    when 'billing_apply_refund' then p.prosrc like '%REVOKE_PAST_PERIOD_DOWNGRADED%'
  end as has_guard
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('billing_undo_cancel', 'billing_request_refund', 'billing_apply_refund')
order by p.proname;

--     authenticated 역할로 직접 실행 — 기대: ERROR 42501 permission denied (블록 전체가 롤백된다)
begin;
set local role authenticated;
select public.billing_undo_cancel('00000000-0000-4000-8000-000000000000', now());
rollback;

-- V2. 해지 취소 — 기대: ① outcome=not_undoable(관리자 해지 예약) ② 구독 그대로 cancel_scheduled·cancel_source=admin
--     ③ outcome=restored(사용자 해지 예약은 그대로 되돌릴 수 있다)
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status) values ('00000000-0000-4000-8000-0000000033a1', '<회원 uuid>', 'v1:x:y:z', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end,
                           cancel_requested_at, cancel_source, billing_method_id)
values ('00000000-0000-4000-8000-0000000033a2', '<회원 uuid>', 'basic_monthly', 'toss', 'cancel_scheduled', 15,
        '2099-01-15T00:00+09', '2099-02-15T00:00+09', now(), 'admin', '00000000-0000-4000-8000-0000000033a1');
select public.billing_undo_cancel('<회원 uuid>', now());                                                                          -- ①
select status, cancel_source from subscriptions where id = '00000000-0000-4000-8000-0000000033a2';                                -- ②
update subscriptions set cancel_source = 'user' where id = '00000000-0000-4000-8000-0000000033a2';
select public.billing_undo_cancel('<회원 uuid>', now());                                                                          -- ③
rollback;

-- V3. 환불 요청 — 기대: ① outcome=past_period(지난 기간 주문 + revoke_now) ② outcome=created(지난 기간 주문 + none)
--     ③ outcome=created(현재 기간 주문 + revoke_now) ④ 2 (①은 행을 만들지 않는다)
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status) values ('00000000-0000-4000-8000-0000000033b1', '<회원 uuid>', 'v1:x:y:z', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at, billing_method_id)
values ('00000000-0000-4000-8000-0000000033b2', '<회원 uuid>', 'basic_monthly', 'toss', 'active', 15,
        '2099-02-15T00:00+09', '2099-03-15T00:00+09', '2099-03-14T00:00+09', '00000000-0000-4000-8000-0000000033b1');
insert into payment_orders (id, order_id, user_id, subscription_id, kind, period_start, period_end, amount, status, approved_amount)
values ('00000000-0000-4000-8000-0000000033b3', 'pq_v_verify33000000000000000000001', '<회원 uuid>', '00000000-0000-4000-8000-0000000033b2',
        'initial', '2099-01-15T00:00+09', '2099-02-15T00:00+09', 27000, 'paid', 27000),
       ('00000000-0000-4000-8000-0000000033b4', 'pq_v_verify33000000000000000000002', '<회원 uuid>', '00000000-0000-4000-8000-0000000033b2',
        'renewal', '2099-02-15T00:00+09', '2099-03-15T00:00+09', 27000, 'paid', 27000);
select public.billing_request_refund('00000000-0000-4000-8000-0000000033b3', null, 'verify', 'admin:verify', 'revoke_now', 'verify-3-3-a');  -- ①
select public.billing_request_refund('00000000-0000-4000-8000-0000000033b3', null, 'verify', 'admin:verify', 'none', 'verify-3-3-b');        -- ②
select public.billing_request_refund('00000000-0000-4000-8000-0000000033b4', null, 'verify', 'admin:verify', 'revoke_now', 'verify-3-3-c');  -- ③
select count(*) from payment_refunds where idempotency_key like 'verify-3-3-%';                                                     -- ④
rollback;

-- V4. 환불 반영(적용 단계 가드, QA M1) — 요청 때는 현재 기간이던 revoke_now가 미확정인 사이 갱신돼 지난 기간이 된 뒤 done으로 반영되는 경우.
--     기대: ① outcome=created ② applied=true, entitlement_downgraded=true, subscription_status=active, order_status=canceled
--     ③ active·2099-03-15(갱신 기간 그대로)·refunded_at null ④ done·REVOKE_PAST_PERIOD_DOWNGRADED·revoke_now(요청값 그대로)
--     ⑤ outcome=created(현재 기간 주문 = 갱신 주문) ⑥ entitlement_downgraded=false, subscription_status=refunded
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status) values ('00000000-0000-4000-8000-0000000033c1', '<회원 uuid>', 'v1:x:y:z', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at, billing_method_id)
values ('00000000-0000-4000-8000-0000000033c2', '<회원 uuid>', 'basic_monthly', 'toss', 'active', 15,
        '2099-01-15T00:00+09', '2099-02-15T00:00+09', '2099-02-14T00:00+09', '00000000-0000-4000-8000-0000000033c1');
insert into payment_orders (id, order_id, user_id, subscription_id, kind, period_start, period_end, amount, status, approved_amount)
values ('00000000-0000-4000-8000-0000000033c3', 'pq_v_verify33000000000000000000003', '<회원 uuid>', '00000000-0000-4000-8000-0000000033c2',
        'initial', '2099-01-15T00:00+09', '2099-02-15T00:00+09', 27000, 'paid', 27000);
select public.billing_request_refund('00000000-0000-4000-8000-0000000033c3', null, 'verify', 'admin:verify', 'revoke_now', 'verify-3-3-d') ->> 'outcome';  -- ①
-- 미확정인 사이 갱신 결제가 성공했다(갱신 RPC가 하는 일만 흉내: 갱신 주문 + 기간 연장).
insert into payment_orders (id, order_id, user_id, subscription_id, kind, period_start, period_end, amount, status, approved_amount)
values ('00000000-0000-4000-8000-0000000033c4', 'pq_v_verify33000000000000000000004', '<회원 uuid>', '00000000-0000-4000-8000-0000000033c2',
        'renewal', '2099-02-15T00:00+09', '2099-03-15T00:00+09', 27000, 'paid', 27000);
update subscriptions set current_period_start = '2099-02-15T00:00+09', current_period_end = '2099-03-15T00:00+09', next_billing_at = '2099-03-14T00:00+09'
 where id = '00000000-0000-4000-8000-0000000033c2';
select public.billing_apply_refund((select id from payment_refunds where idempotency_key = 'verify-3-3-d'), 'done', 'verify_tx_d', null, null);  -- ②
select status, current_period_end, refunded_at from subscriptions where id = '00000000-0000-4000-8000-0000000033c2';                          -- ③
select status, error_code, entitlement_action from payment_refunds where idempotency_key = 'verify-3-3-d';                                   -- ④
select public.billing_request_refund('00000000-0000-4000-8000-0000000033c4', null, 'verify', 'admin:verify', 'revoke_now', 'verify-3-3-e') ->> 'outcome';  -- ⑤
select public.billing_apply_refund((select id from payment_refunds where idempotency_key = 'verify-3-3-e'), 'done', 'verify_tx_e', null, null);  -- ⑥
rollback;
