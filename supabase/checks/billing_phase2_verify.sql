-- 결제·구독 Phase 2 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: 20261201000000_billing_phase2_schema.sql 적용 뒤 SQL Editor에서 블록(W1~W7)을 하나씩 실행하고 기대값과 비교한다.
-- 절차는 docs/DEPLOYMENT.md "결제·구독 Phase 2 적용".
-- W4~W7은 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 반드시 `rollback;`을 한 번 더 실행한다.

-- W1. 새 컬럼 — 기대: 15행(billing_settings 5, profiles 2, guardian_consents 7, payment_orders.order_name 1)
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'billing_settings' and column_name in
      ('checkout_opens_at', 'paid_terms_version', 'refund_policy_version', 'refund_notice', 'refund_policy_url'))
    or (table_name = 'profiles' and column_name in ('age_declaration', 'age_declared_at'))
    or (table_name = 'guardian_consents' and column_name in
      ('revoke_token_hash', 'send_count', 'last_sent_at', 'name_attempts', 'guardian_contact_masked', 'revoked_ip', 'revoked_user_agent'))
    or (table_name = 'payment_orders' and column_name = 'order_name')
  )
order by table_name, column_name;

-- W2. 결제 스위치는 아직 닫혀 있다 — 기대: checkout_opens_at·paid_terms_version·refund_policy_version·refund_notice 모두 null
select checkout_opens_at, paid_terms_version, refund_policy_version, refund_notice, refund_policy_url from billing_settings;

-- W3. 새 테이블 RLS·권한 — 기대: rls_on = true, auth_any = false, anon_any = false, policies = 0
--     RPC 실행 권한 — 기대: 5행 모두 auth_exec = false, anon_exec = false, service_exec = true, security_definer = true
select
  c.relname as table_name,
  c.relrowsecurity as rls_on,
  has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_any,
  has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_any,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'billing_checkout_sessions';

select
  p.proname,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
  p.prosecdef as security_definer
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('billing_apply_initial_payment', 'billing_mark_payment_failed', 'billing_guardian_decide', 'billing_guardian_revoke',
                    'billing_guardian_name_mismatch')
order by p.proname;

-- W4. authenticated 역할로 RPC 실행 — 기대: 각 문장이 "permission denied for function"(42501)로 실패. 한 문장씩 실행한다.
begin;
set local role authenticated;
select public.billing_guardian_revoke('verify-hash', null, null);   -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select public.billing_apply_initial_payment(gen_random_uuid(), 'x', now(), now() + interval '1 month', 1, '{}'::jsonb);  -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select public.billing_guardian_name_mismatch(gen_random_uuid(), 5);   -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select * from billing_checkout_sessions limit 1;   -- 기대: ERROR 42501
rollback;

-- W5. 사용자별 진행 중 주문 1건(F3) — 기대: 두 번째 insert에서 ERROR 23505 (payment_orders_one_inflight_per_user)
--     진행 중 구독이 없는 실제 회원 1명의 id를 넣고 실행한다(W5~W7 공통). rollback으로 아무것도 남지 않는다.
begin;
insert into subscriptions (id, user_id, plan_id, provider, status)
values ('00000000-0000-4000-8000-000000000001', '<회원 uuid>', 'basic_monthly', 'toss', 'incomplete');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-order-0001', '<회원 uuid>', '00000000-0000-4000-8000-000000000001', 'initial',
        now(), now() + interval '1 month', 27000, 'pending');
insert into payment_orders (order_id, user_id, subscription_id, kind, period_start, period_end, amount, status)
values ('verify-order-0002', '<회원 uuid>', '00000000-0000-4000-8000-000000000001', 'retry',
        now() + interval '1 second', now() + interval '1 month', 27000, 'unknown');
rollback;

-- W6. 사용자별 열린 결제 세션 1개 — 기대: 두 번째 세션 insert에서 ERROR 23505 (billing_checkout_sessions_one_open_per_user)
begin;
insert into subscription_consents (id, user_id, terms_version, refund_policy_version, shown_amount, shown_interval,
                                   age_declaration, age_declared_at, provider)
values ('00000000-0000-4000-8000-000000000002', '<회원 uuid>', 'verify', 'verify', 27000, 'month',
        'adult_19_plus', now(), 'toss');
insert into billing_checkout_sessions (user_id, consent_id, kind, status)
values ('<회원 uuid>', '00000000-0000-4000-8000-000000000002', 'initial', 'started');
insert into billing_checkout_sessions (user_id, consent_id, kind, status)
values ('<회원 uuid>', '00000000-0000-4000-8000-000000000002', 'initial', 'confirming');
rollback;

-- W7. 1단계 제약 보정(F11) — 기대: 오류 없이 끝난다(결제 기준일 없는 incomplete → expired 허용). rollback.
begin;
insert into subscriptions (id, user_id, plan_id, provider, status)
values ('00000000-0000-4000-8000-000000000003', '<회원 uuid>', 'basic_monthly', 'toss', 'incomplete');
update subscriptions set status = 'expired' where id = '00000000-0000-4000-8000-000000000003';
rollback;
--     반대로 결제 기준일 없는 active는 여전히 막혀야 한다 — 기대: ERROR 23514
begin;
insert into subscriptions (user_id, plan_id, provider, status, current_period_start, current_period_end)
values ('<회원 uuid>', 'basic_monthly', 'toss', 'active', now(), now() + interval '1 month');
rollback;
