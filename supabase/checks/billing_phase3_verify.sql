-- 결제·구독 Phase 3-1 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: P0은 20261208000000_billing_phase3_schema.sql **적용 전**에, V1~V9는 적용 뒤에 SQL Editor에서 블록을 하나씩 실행하고
--       기대값과 비교한다. V4~V9는 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 `rollback;`을 한 번 더 실행한다.
-- '<회원 uuid>'에는 진행 중 구독이 없는 실제 회원 1명의 id를 넣는다(V5~V9 공통).

-- P0 (적용 전, 위험 R3). 같은 (subscription_id, period_start)에 failed가 아닌 주문이 2건 이상인 묶음 — 기대: 0행
select subscription_id, period_start, count(*) as effective_orders
from payment_orders
where status not in ('failed')
group by subscription_id, period_start
having count(*) > 1;

-- V1. 새 컬럼 — 기대: 14행
--     billing_settings 2, payment_orders 7, subscriptions 3, billing_methods 1, billing_checkout_sessions 1
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'billing_settings' and column_name in ('renewals_enabled', 'renewal_dry_run'))
    or (table_name = 'payment_orders' and column_name in
      ('payment_key', 'receipt_url', 'approved_amount', 'canceled_amount', 'last_checked_at', 'recheck_until', 'attention'))
    or (table_name = 'subscriptions' and column_name in ('cancel_source', 'last_renewal_failed_at', 'refunded_at'))
    or (table_name = 'billing_methods' and column_name = 'deleted_at')
    or (table_name = 'billing_checkout_sessions' and column_name = 'target_subscription_id')
  )
order by table_name, column_name;

-- V2. 갱신 스위치는 닫혀 있다 — 기대: renewals_enabled = false, renewal_dry_run = true
select renewals_enabled, renewal_dry_run from billing_settings;

-- V3. 새 테이블 RLS·권한 — 기대: 2행 모두 rls_on = true, auth_any = false, anon_any = false, policies = 0
select
  c.relname as table_name,
  c.relrowsecurity as rls_on,
  has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_any,
  has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_any,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('billing_job_leases', 'payment_refunds');

--     RPC 실행 권한 — 기대: 13행 모두 auth_exec = false, anon_exec = false, service_exec = true, security_definer = true
select
  p.proname,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
  p.prosecdef as security_definer
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('billing_try_acquire_lease', 'billing_release_lease', 'billing_claim_renewal', 'billing_apply_renewal_payment',
                    'billing_mark_renewal_failed', 'billing_mark_payment_failed', 'billing_recover_paid_order',
                    'billing_cancel_subscription', 'billing_undo_cancel', 'billing_expire_lapsed', 'billing_replace_card',
                    'billing_request_refund', 'billing_apply_refund')
order by p.proname;

--     G2 — 기대: payment_orders_subscription_period_key 제약 0행, payment_orders_one_effective_per_period 인덱스 1행
select conname from pg_constraint where conname = 'payment_orders_subscription_period_key';
select indexname, indexdef from pg_indexes where indexname = 'payment_orders_one_effective_per_period';

-- V4. authenticated 역할로 새 RPC·새 테이블 — 기대: 각 문장이 ERROR 42501. 한 블록씩 실행한다.
begin;
set local role authenticated;
select public.billing_cancel_subscription(gen_random_uuid(), now());   -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select public.billing_try_acquire_lease('verify', 'verify', 60);   -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select * from payment_refunds limit 1;   -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
update billing_job_leases set holder = 'x';   -- 기대: ERROR 42501
rollback;

-- V5. G2: failed 주문과 같은 기간의 새 주문은 들어간다. 같은 기간에 paid가 있으면 두 번째 효력 주문은 23505.
--     기대: 세 번째 insert(verify-p3-0003)에서 ERROR 23505 (payment_orders_one_effective_per_period). 앞의 두 insert는 성공.
begin;
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at)
values ('00000000-0000-4000-8000-0000000000a1', '<회원 uuid>', 'basic_monthly', 'toss', 'past_due', 15,
        '2027-01-15 14:00+09', '2027-02-16 00:00+09', '2027-02-15 00:00+09');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-p3-0001', '<회원 uuid>', '00000000-0000-4000-8000-0000000000a1', 'renewal',
        '2027-02-16 00:00+09', '2027-03-16 00:00+09', 27000, 'failed');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-p3-0002', '<회원 uuid>', '00000000-0000-4000-8000-0000000000a1', 'retry',
        '2027-02-16 00:00+09', '2027-03-16 00:00+09', 27000, 'paid');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-p3-0003', '<회원 uuid>', '00000000-0000-4000-8000-0000000000a1', 'retry',
        '2027-02-16 00:00+09', '2027-03-16 00:00+09', 27000, 'paid');   -- 기대: ERROR 23505
rollback;

-- V6. 갱신 claim 멱등·해지 예약. 기대: 첫 select outcome = claimed, 두 번째 = existing(같은 order_uuid),
--     해지 뒤 세 번째 = canceled, 결제일 01:00(03:00 전) 네 번째 = not_due.
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status)
values ('00000000-0000-4000-8000-0000000000b1', '<회원 uuid>', 'v1:verify', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end,
                           next_billing_at, billing_method_id)
values ('00000000-0000-4000-8000-0000000000b2', '<회원 uuid>', 'basic_monthly', 'toss', 'active', 15,
        '2027-01-15 14:00+09', '2027-02-16 00:00+09', '2027-02-15 00:00+09', '00000000-0000-4000-8000-0000000000b1');
select public.billing_claim_renewal('00000000-0000-4000-8000-0000000000b2', '2027-02-15 01:00+09', 'pq_n_verify_20270216', 27000, 'verify', '2027-03-16 00:00+09');  -- not_due
select public.billing_claim_renewal('00000000-0000-4000-8000-0000000000b2', '2027-02-15 03:00+09', 'pq_n_verify_20270216', 27000, 'verify', '2027-03-16 00:00+09');  -- claimed
select public.billing_claim_renewal('00000000-0000-4000-8000-0000000000b2', '2027-02-15 03:10+09', 'pq_n_verify_20270216', 27000, 'verify', '2027-03-16 00:00+09');  -- existing
update payment_orders set status = 'failed' where order_id = 'pq_n_verify_20270216';
select public.billing_cancel_subscription('<회원 uuid>', '2027-02-15 03:20+09');  -- outcome scheduled
select public.billing_claim_renewal('00000000-0000-4000-8000-0000000000b2', '2027-02-15 03:30+09', 'pq_n_verify_20270216', 27000, 'verify', '2027-03-16 00:00+09');  -- canceled
rollback;

-- V7. lease: 두 번째 획득은 false, 해제 뒤 다시 true.
begin;
select public.billing_try_acquire_lease('verify_lease', 'h1', 600);   -- 기대: true
select public.billing_try_acquire_lease('verify_lease', 'h2', 600);   -- 기대: false
select public.billing_release_lease('verify_lease', 'h2', '{}'::jsonb); -- 기대: false(잡은 사람이 아님)
select public.billing_release_lease('verify_lease', 'h1', '{}'::jsonb); -- 기대: true
select public.billing_try_acquire_lease('verify_lease', 'h2', 600);   -- 기대: true
rollback;

-- V8. 만료 스윕: 진행 중 주문이 있는 구독은 건너뛰고, 재실행하면 0행.
--     기대: 첫 select 0행(pending 주문 있음) → 주문 failed로 바꾼 뒤 1행(previous_status cancel_scheduled) → 재실행 0행
begin;
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end)
values ('00000000-0000-4000-8000-0000000000c1', '<회원 uuid>', 'basic_monthly', 'toss', 'cancel_scheduled', 15,
        '2027-01-15 14:00+09', '2027-02-16 00:00+09');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-p3-0101', '<회원 uuid>', '00000000-0000-4000-8000-0000000000c1', 'renewal',
        '2027-02-16 00:00+09', '2027-03-16 00:00+09', 27000, 'pending');
select * from public.billing_expire_lapsed('2027-02-16 00:00+09', 50, '<회원 uuid>');   -- 0행
update payment_orders set status = 'failed' where order_id = 'verify-p3-0101';
select * from public.billing_expire_lapsed('2027-02-16 00:00+09', 50, '<회원 uuid>');   -- 1행
select * from public.billing_expire_lapsed('2027-02-16 00:00+09', 50, '<회원 uuid>');   -- 0행
rollback;

-- V9. 해지 취소: 기간이 지나면 period_ended, 미성년인데 승인 동의가 없으면 guardian_missing.
--     '<회원 uuid>'의 profiles.age_declaration을 이 트랜잭션 안에서만 바꾼다(rollback).
begin;
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, cancel_source)
values ('00000000-0000-4000-8000-0000000000d1', '<회원 uuid>', 'basic_monthly', 'toss', 'cancel_scheduled', 15,
        '2027-01-15 14:00+09', '2027-02-16 00:00+09', 'user');
select public.billing_undo_cancel('<회원 uuid>', '2027-02-16 00:00+09');   -- 기대: outcome period_ended
update profiles set age_declaration = 'minor_under_19', age_declared_at = now() where id = '<회원 uuid>';
select public.billing_undo_cancel('<회원 uuid>', '2027-02-10 00:00+09');   -- 기대: outcome guardian_missing(승인 동의가 없을 때)
rollback;

-- V10. 1단계 profiles 본인 SELECT 정책은 유지된다 — 기대: profiles_select_own 1행
select policyname from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles_select_own';
