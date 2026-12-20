-- 선불 크레딧 C2 검증 SQL. 마이그레이션이 아니다.
-- 대상: supabase/migrations/20270206000000_billing_credits_c2.sql
-- 사용: 적용 **뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.
--       V4~V7은 begin … rollback 안에서만 쓰기를 시도한다 — 아무것도 남기지 않는다. 테스트 브랜치(Supabase branch)에서 먼저 돌린다.
--       auth.users에 사용자가 한 명 이상 있어야 한다(FK).

-- V1. 새 테이블 RLS 켜짐 + anon·authenticated 권한 없음. 기대: 2행 모두 rls=true, anon_select=false, auth_select=false
select c.relname,
       c.relrowsecurity as rls,
       has_table_privilege('anon', c.oid, 'select') as anon_select,
       has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c
 where c.relname in ('credit_orders', 'credit_refunds')
 order by c.relname;

-- V2. RPC 실행 권한. 기대: 모든 행 anon=false, auth=false, service=true
select p.proname,
       has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as auth,
       has_function_privilege('service_role', p.oid, 'execute') as service
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
 where p.proname in ('credit_hold', 'credit_order_create', 'credit_order_begin_confirm', 'credit_order_apply_paid', 'credit_order_mark_failed',
                     'credit_order_mark_unknown', 'credit_order_expire_pending', 'credit_refund_request', 'credit_refund_apply',
                     'credit_reconcile_report', 'credit_order_json', 'credit_auto_remainder_request')
 order by p.proname;

-- V3. 제약. 기대: entry_type에 refund_hold·refund·refund_release, consent_type에 credit_purchase, credit_refund_notice 컬럼(기본 null)
select pg_get_constraintdef(oid) from pg_constraint where conname = 'credit_ledger_entry_type_check';
-- 기대: kind에 auto_remainder 포함(제약 1개)
select pg_get_constraintdef(oid) from pg_constraint where conname = 'credit_refunds_kind_check';
select pg_get_constraintdef(oid) from pg_constraint where conname = 'consent_events_consent_type_check';
select credit_refund_notice from billing_settings;

-- V4. FIFO: 거래 A(유상 300 + 보너스 20) → 거래 B(유상 100) 순서로 차감. 기대 notice:
--     after 310: A.paid=0 A.bonus=10 B.paid=100 / after 330: A.bonus=0 B.paid=90
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_a jsonb;
  v_b jsonb;
  v_hold jsonb;
  v_charge uuid;
begin
  v_a := public.credit_order_create(v_user, 'credit_30000', 'cr_' || md5('verify-a'), 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                    30000, 320, 10, 'adult_19_plus', null, now());
  perform public.credit_order_apply_paid('cr_' || md5('verify-a'), 'pk_verify_a', 30000, now(), null);
  perform pg_sleep(0.01);
  v_b := public.credit_order_create(v_user, 'credit_10000', 'cr_' || md5('verify-b'), 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                    10000, 100, 10, 'adult_19_plus', null, now());
  perform public.credit_order_apply_paid('cr_' || md5('verify-b'), 'pk_verify_b', 10000, now(), null);
  -- 거래 B는 다른 트랜잭션처럼 보이도록 created_at을 뒤로 민다(같은 트랜잭션 안에서는 now()가 같다).
  update credit_lots set created_at = created_at + interval '1 second'
   where credit_order_id = (select id from credit_orders where order_id = 'cr_' || md5('verify-b'));
  for i in 1..31 loop
    v_hold := public.credit_hold(v_user, 'verify-fifo-' || i, 10, null, 'verify', 1800);
  end loop;
  raise notice 'after 310: A.paid=% A.bonus=% B.paid=%',
    (select remaining_credits from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-a') and l.kind = 'paid'),
    (select remaining_credits from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-a') and l.kind = 'bonus'),
    (select remaining_credits from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-b') and l.kind = 'paid');
  for i in 32..33 loop
    v_hold := public.credit_hold(v_user, 'verify-fifo-' || i, 10, null, 'verify', 1800);
  end loop;
  raise notice 'after 330: A.bonus=% B.paid=%',
    (select remaining_credits from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-a') and l.kind = 'bonus'),
    (select remaining_credits from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-b') and l.kind = 'paid');
end;
$$;
rollback;

-- V5. apply_paid 멱등. 기대 notice: first=paid second=duplicate lots=2 ledger=1
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_first jsonb;
  v_second jsonb;
begin
  perform public.credit_order_create(v_user, 'credit_30000', 'cr_' || md5('verify-idem'), 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                     30000, 320, 10, 'adult_19_plus', null, now());
  perform public.credit_order_begin_confirm('cr_' || md5('verify-idem'));
  v_first := public.credit_order_apply_paid('cr_' || md5('verify-idem'), 'pk_verify_idem', 30000, now(), null);
  v_second := public.credit_order_apply_paid('cr_' || md5('verify-idem'), 'pk_verify_idem', 30000, now(), null);
  raise notice 'first=% second=% lots=% ledger=%', v_first ->> 'outcome', v_second ->> 'outcome',
    (select count(*) from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = 'cr_' || md5('verify-idem')),
    (select count(*) from credit_ledger where ref = 'cr_' || md5('verify-idem') and entry_type = 'grant');
end;
$$;
rollback;

-- V6. 환불 예약 → 실패 복구 → 다시 예약 → 확정. 기대 notice:
--     hold=requested balance=0 / release balance=320 / done status=canceled balance=0 / second=refund_in_progress 아님(done 뒤라 order_not_refundable)
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_order text := 'cr_' || md5('verify-refund');
  v_req jsonb;
  v_refund uuid;
begin
  -- 이 사용자의 기존 잔액과 섞이지 않도록 결과는 주문 lot 기준으로만 본다.
  perform public.credit_order_create(v_user, 'credit_30000', v_order, 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                     30000, 320, 10, 'adult_19_plus', null, now());
  perform public.credit_order_apply_paid(v_order, 'pk_verify_refund', 30000, now(), null);
  v_req := public.credit_refund_request(v_order, 'withdrawal_7d', 30000, 300, 20, 300, 20, now(), 'verify-refund-key-1', 'verify', null);
  v_refund := (v_req -> 'refund' ->> 'id')::uuid;
  raise notice 'hold=% lots=%', v_req ->> 'outcome',
    (select sum(remaining_credits) from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = v_order);
  perform public.credit_refund_apply(v_refund, 'failed', 'REJECT');
  raise notice 'release lots=%', (select sum(remaining_credits) from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = v_order);
  v_req := public.credit_refund_request(v_order, 'withdrawal_7d', 30000, 300, 20, 300, 20, now(), 'verify-refund-key-2', 'verify', null);
  perform public.credit_refund_apply((v_req -> 'refund' ->> 'id')::uuid, 'done', null);
  raise notice 'done status=% lots=%', (select status from credit_orders where order_id = v_order),
    (select sum(remaining_credits) from credit_lots l join credit_orders o on o.id = l.credit_order_id where o.order_id = v_order);
  v_req := public.credit_refund_request(v_order, 'paid_balance', 100, 0, 0, 0, 0, now(), 'verify-refund-key-3', 'verify', null);
  raise notice 'second=%', v_req ->> 'outcome';
end;
$$;
rollback;

-- V6b. 남은 금액 자동 취소(auto_remainder). 기대 notice: first=requested second=requested amount=25000 granted=order_granted
--      apply_done status=done order=failed refunded=0 ledger=0
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_order text := 'cr_' || md5('verify-auto-remainder');
  v_paid text := 'cr_' || md5('verify-auto-remainder-paid');
  v_a jsonb;
  v_b jsonb;
begin
  perform public.credit_order_create(v_user, 'credit_30000', v_order, 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                     30000, 320, 10, 'adult_19_plus', null, now());
  perform public.credit_order_mark_failed(v_order, 'TOSS_CANCELED_BEFORE_GRANT', 'verify', array['pending'], null);
  v_a := public.credit_auto_remainder_request(v_order, 29000, '결제 일부 취소로 남은 금액 자동 환불');
  v_b := public.credit_auto_remainder_request(v_order, 25000, '결제 일부 취소로 남은 금액 자동 환불');
  perform public.credit_order_create(v_user, 'credit_10000', v_paid, 'test', 'cpp10-wpc100', 'terms-v1.2', 'refund-v1',
                                     10000, 100, 10, 'adult_19_plus', null, now());
  perform public.credit_order_apply_paid(v_paid, 'pk_verify_auto_paid', 10000, now(), null);
  raise notice 'first=% second=% amount=% granted=%', v_a ->> 'outcome', v_b ->> 'outcome',
    (select refund_amount from credit_refunds where idempotency_key = 'cra_' || v_order),
    public.credit_auto_remainder_request(v_paid, 1000, 'verify') ->> 'outcome';
  perform public.credit_refund_apply((v_b -> 'refund' ->> 'id')::uuid, 'done', null);
  -- 늦게 온 DONE으로도 지급하지 않는다. 기대 notice: late=canceled_before_grant
  raise notice 'late=%', public.credit_order_apply_paid(v_order, 'pk_verify_auto_late', 30000, now(), null) ->> 'outcome';
  raise notice 'apply_done status=% order=% refunded=% ledger=%',
    (select status from credit_refunds where idempotency_key = 'cra_' || v_order),
    (select status from credit_orders where order_id = v_order),
    (select refunded_amount from credit_orders where order_id = v_order),
    (select count(*) from credit_ledger where ref = v_order);
end;
$$;
rollback;

-- V7. 원장 정합성 보고. 기대: {"accounts": [], "orders": [], "charges": []}
select public.credit_reconcile_report();
