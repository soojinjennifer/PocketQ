-- 결제·구독 Phase 3A(Apple 인앱결제) 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: P0은 20261215000000_billing_phase3a_apple.sql **적용 전**에, V1~V9는 적용 뒤에 SQL Editor에서 블록을 하나씩 실행하고
--       기대값과 비교한다. V3~V9는 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 `rollback;`을 한 번 더 실행한다.
-- '<회원 uuid>'에는 진행 중 구독이 없는 실제 회원 1명의 id, '<회원2 uuid>'에는 다른 회원 1명의 id를 넣는다(V3~V8 공통).

-- P0 (적용 전). Apple 구독 행 수 — 기대: 0 (0이 아니면 binding 백필이 먼저 필요하다. 마이그레이션도 이 경우 멈춘다)
select count(*) as apple_subscriptions from subscriptions where provider = 'apple';

-- V1. 새 테이블·기존 Apple 테이블 RLS·권한 — 기대: 3행 모두 rls_on = true, auth_any = false, anon_any = false, policies = 0
select
  c.relname as table_name,
  c.relrowsecurity as rls_on,
  has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_any,
  has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_any,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('apple_subscription_bindings', 'apple_transactions', 'apple_notifications')
order by c.relname;

--     새 컬럼 — 기대: 22행
--     subscriptions 5, apple_transactions 7, apple_notifications 6, subscription_consents 2, apple_subscription_bindings 2(user_id, bound_via)
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'subscriptions' and column_name in
      ('apple_synced_signed_at', 'apple_status_code', 'apple_grace_expires_at', 'apple_last_transaction_id', 'attention'))
    or (table_name = 'apple_transactions' and column_name in
      ('status', 'signed_date', 'transaction_reason', 'web_order_line_item_id', 'in_app_ownership_type', 'entitlement_note', 'updated_at'))
    or (table_name = 'apple_notifications' and column_name in ('attempts', 'last_error', 'next_attempt_at', 'locked_until', 'source', 'outcome'))
    or (table_name = 'subscription_consents' and column_name in ('shown_display_price', 'apple_product_id'))
    or (table_name = 'apple_subscription_bindings' and column_name in ('user_id', 'bound_via'))
  )
order by table_name, column_name;

-- V2. RPC 실행 권한 — 기대: 4행 모두 auth_exec = false, anon_exec = false, service_exec = true, security_definer = true
select
  p.proname,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
  p.prosecdef as security_definer
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('billing_apple_record_notification', 'billing_apple_claim_notification',
                    'billing_apple_finish_notification', 'billing_apple_apply_snapshot')
order by p.proname;

--     authenticated 역할로 직접 실행 — 기대: ERROR 42501 permission denied (블록 전체가 롤백된다)
begin;
set local role authenticated;
select public.billing_apple_record_notification('verify-uuid', 'TEST', null, null, 'Sandbox', now(), '{}'::jsonb, 'test');
rollback;

-- V3. binding 불변 — 기대: ① 성공 ② ERROR P0001 'cannot be reassigned' (블록 롤백)
begin;
insert into apple_subscription_bindings (original_transaction_id, user_id, environment, bound_via)
values ('verify-otid-1', '<회원 uuid>', 'Sandbox', 'transaction');
update apple_subscription_bindings set user_id = '<회원2 uuid>' where original_transaction_id = 'verify-otid-1'; -- ② 거부
rollback;

--     null로 바꾸기(계정 삭제)는 된다 → null이 된 행을 다른 사용자로 바꾸면 거부 — 기대: ① UPDATE 1 ② ERROR P0001
begin;
insert into apple_subscription_bindings (original_transaction_id, user_id, environment, bound_via)
values ('verify-otid-2', '<회원 uuid>', 'Sandbox', 'transaction');
update apple_subscription_bindings set user_id = null where original_transaction_id = 'verify-otid-2';             -- ① 허용
update apple_subscription_bindings set user_id = '<회원2 uuid>' where original_transaction_id = 'verify-otid-2';  -- ② 거부
rollback;

-- V4. Apple 구독 행의 otid·결제사 변경 거부 — 기대: ERROR P0001 'apple subscription identity is immutable'
begin;
insert into subscriptions (user_id, plan_id, provider, status, current_period_start, current_period_end, apple_original_transaction_id, apple_environment)
values ('<회원 uuid>', 'basic_monthly', 'apple', 'active', now(), now() + interval '30 days', 'verify-otid-3', 'Sandbox');
update subscriptions set apple_original_transaction_id = 'verify-otid-other' where apple_original_transaction_id = 'verify-otid-3';
rollback;

-- V5. apply_snapshot 멱등·순서 — 기대: ① outcome applied ② applied(같은 입력) ③ stale(이른 signed_at)
--     마지막 select: transactions 1, subscriptions 1, status active, period_end = 2027-02-15 00:00+09
begin;
select public.billing_apple_apply_snapshot('<회원 uuid>', 'verify-otid-5', 'Sandbox', 'pocketq.basic.monthly', null, 'transaction',
  '{"status":"active","period_start":"2027-01-15T00:00:00+09:00","period_end":"2027-02-15T00:00:00+09:00","auto_renew":true,"status_code":1,"signed_at":"2027-01-15T00:00:10+09:00","last_transaction_id":"verify-tx-5"}'::jsonb,
  '[{"transaction_id":"verify-tx-5","original_transaction_id":"verify-otid-5","product_id":"pocketq.basic.monthly","purchase_date":"2027-01-15T00:00:00+09:00","expires_date":"2027-02-15T00:00:00+09:00","price":27000,"currency":"KRW","signed_date":"2027-01-15T00:00:10+09:00","status":"paid"}]'::jsonb,
  true, now()) ->> 'outcome';
select public.billing_apple_apply_snapshot('<회원 uuid>', 'verify-otid-5', 'Sandbox', 'pocketq.basic.monthly', null, 'transaction',
  '{"status":"active","period_start":"2027-01-15T00:00:00+09:00","period_end":"2027-02-15T00:00:00+09:00","auto_renew":true,"status_code":1,"signed_at":"2027-01-15T00:00:10+09:00","last_transaction_id":"verify-tx-5"}'::jsonb,
  '[{"transaction_id":"verify-tx-5","original_transaction_id":"verify-otid-5","product_id":"pocketq.basic.monthly","purchase_date":"2027-01-15T00:00:00+09:00","expires_date":"2027-02-15T00:00:00+09:00","price":27000,"currency":"KRW","signed_date":"2027-01-15T00:00:10+09:00","status":"paid"}]'::jsonb,
  true, now()) ->> 'outcome';
select public.billing_apple_apply_snapshot('<회원 uuid>', 'verify-otid-5', 'Sandbox', 'pocketq.basic.monthly', null, 'transaction',
  '{"status":"expired","period_start":"2027-01-15T00:00:00+09:00","period_end":"2027-02-15T00:00:00+09:00","auto_renew":false,"status_code":2,"signed_at":"2027-01-14T00:00:00+09:00","last_transaction_id":"verify-tx-5"}'::jsonb,
  '[]'::jsonb, true, now()) ->> 'outcome';
select (select count(*) from apple_transactions where original_transaction_id = 'verify-otid-5') as transactions,
       (select count(*) from subscriptions where apple_original_transaction_id = 'verify-otid-5') as subscriptions,
       (select status from subscriptions where apple_original_transaction_id = 'verify-otid-5') as status,
       (select current_period_end from subscriptions where apple_original_transaction_id = 'verify-otid-5') as period_end;
rollback;

-- V6. 토스 active 사용자에게 Apple 반영 — 기대: outcome other_provider_conflict, 거래 subscription_id null·note other_provider_conflict,
--     Apple 구독 행 0
begin;
insert into subscriptions (user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at)
values ('<회원 uuid>', 'basic_monthly', 'toss', 'active', 15, now(), now() + interval '30 days', now() + interval '30 days');
select public.billing_apple_apply_snapshot('<회원 uuid>', 'verify-otid-6', 'Sandbox', 'pocketq.basic.monthly', null, 'transaction',
  '{"status":"active","period_start":"2027-01-15T00:00:00+09:00","period_end":"2027-02-15T00:00:00+09:00","auto_renew":true,"status_code":1,"signed_at":"2027-01-15T00:00:10+09:00","last_transaction_id":"verify-tx-6"}'::jsonb,
  '[{"transaction_id":"verify-tx-6","original_transaction_id":"verify-otid-6","product_id":"pocketq.basic.monthly","signed_date":"2027-01-15T00:00:10+09:00","status":"paid"}]'::jsonb,
  true, now()) ->> 'outcome';
select subscription_id, entitlement_note from apple_transactions where transaction_id = 'verify-tx-6';
select count(*) as apple_rows from subscriptions where apple_original_transaction_id = 'verify-otid-6';
rollback;

-- V7. 토스 incomplete(진행 중 주문 0) — 기대: outcome applied, 토스 행 expired, Apple 행 active
begin;
insert into subscriptions (user_id, plan_id, provider, status) values ('<회원 uuid>', 'basic_monthly', 'toss', 'incomplete');
select public.billing_apple_apply_snapshot('<회원 uuid>', 'verify-otid-7', 'Sandbox', 'pocketq.basic.monthly', null, 'transaction',
  '{"status":"active","period_start":"2027-01-15T00:00:00+09:00","period_end":"2027-02-15T00:00:00+09:00","auto_renew":true,"status_code":1,"signed_at":"2027-01-15T00:00:10+09:00","last_transaction_id":"verify-tx-7"}'::jsonb,
  '[]'::jsonb, true, now()) ->> 'outcome';
select provider, status from subscriptions where user_id = '<회원 uuid>' order by created_at;
rollback;

-- V8. 알림 저장·잠금 — 기대: ① inserted true ② inserted false(같은 uuid) ③ claim true ④ claim false(이미 처리 중)
--     ⑤ claim true(TTL이 지난 시각) ⑥ finish true ⑦ claim false(attempts 상한 2)
begin;
select public.billing_apple_record_notification('verify-n-1', 'DID_RENEW', null, 'verify-otid-8', 'Sandbox', now(), '{}'::jsonb, 'webhook') ->> 'inserted';
select public.billing_apple_record_notification('verify-n-1', 'DID_RENEW', null, 'verify-otid-8', 'Sandbox', now(), '{}'::jsonb, 'history') ->> 'inserted';
select public.billing_apple_claim_notification((select id from apple_notifications where notification_uuid = 'verify-n-1'), now(), 120, 2);
select public.billing_apple_claim_notification((select id from apple_notifications where notification_uuid = 'verify-n-1'), now(), 120, 2);
select public.billing_apple_claim_notification((select id from apple_notifications where notification_uuid = 'verify-n-1'), now() + interval '5 minutes', 120, 2);
select public.billing_apple_finish_notification((select id from apple_notifications where notification_uuid = 'verify-n-1'), 'failed', null, 'boom', now(), false);
select public.billing_apple_claim_notification((select id from apple_notifications where notification_uuid = 'verify-n-1'), now() + interval '1 hour', 120, 2);
select count(*) as rows, max(attempts) as attempts, max(status) as status from apple_notifications where notification_uuid = 'verify-n-1';
rollback;

-- V9. cancel_source 'app_store' 허용, profiles 본인 SELECT 정책 유지 — 기대: ① 제약 정의에 'app_store' 포함 ② profiles_select_own 1행
select pg_get_constraintdef(oid) from pg_constraint where conname = 'subscriptions_cancel_source_check';
select policyname from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles_select_own';
