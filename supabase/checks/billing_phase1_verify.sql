-- 결제·구독 Phase 1 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: 20261124000000_billing_phase1_schema.sql → 20261124000100_billing_phase1_backfill.sql 적용 뒤
--       SQL Editor에서 블록(V1~V7)을 하나씩 실행하고 기대값과 비교한다. 절차는 docs/DEPLOYMENT.md "결제·구독 Phase 1 적용".
-- V6·V7은 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 반드시 `rollback;`을 한 번 더 실행한다.

-- V1. 만료일이 줄어든 회원 수 — 기대: 0
select count(*) as shrunk_members
from billing_trial_backfill_audit a
join profiles p on p.id = a.user_id
where a.old_trial_ends_at is not null
  and p.trial_ends_at < a.old_trial_ends_at;

-- V2. 행별 전후 비교(가장 최근 백필 기준) — 기록용. kst 열로 눈으로 확인한다.
select
  a.user_id,
  a.user_created_at at time zone 'Asia/Seoul' as created_kst,
  a.old_trial_ends_at at time zone 'Asia/Seoul' as old_end_kst,
  p.trial_ends_at at time zone 'Asia/Seoul' as new_end_kst,
  p.trial_source,
  a.row_inserted
from billing_trial_backfill_audit a
join profiles p on p.id = a.user_id
where a.backfilled_at = (select max(backfilled_at) from billing_trial_backfill_audit)
order by a.user_created_at;

-- V3. auth.users = profiles, 체험 값 비어 있는 행 0, 진행 중(incomplete) 구독 0 — 기대: users = profiles, 나머지 0
select
  (select count(*) from auth.users) as users,
  (select count(*) from profiles) as profiles,
  (select count(*) from profiles where trial_started_at is null or trial_source is null) as profiles_with_nulls,
  (select count(*) from subscriptions where status = 'incomplete') as incomplete_subscriptions;

-- V4. 결제 테이블 RLS·권한 — 기대: rls_on = true, auth_any = false, anon_any = false, policies = 0 (10행 모두)
select
  c.relname as table_name,
  c.relrowsecurity as rls_on,
  has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_any,
  has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_any,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'billing_settings', 'plans', 'subscriptions', 'billing_methods', 'payment_orders', 'payment_attempts',
    'subscription_consents', 'guardian_consents', 'apple_transactions', 'apple_notifications',
    'billing_trial_backfill_audit'
  )
order by c.relname;

-- V5. profiles 권한 — 기대: auth_select = true, auth_insert/update/delete = false, 정책은 profiles_select_own(SELECT) 1개
select
  has_table_privilege('authenticated', 'public.profiles', 'SELECT') as auth_select,
  has_table_privilege('authenticated', 'public.profiles', 'INSERT') as auth_insert,
  has_table_privilege('authenticated', 'public.profiles', 'UPDATE') as auth_update,
  has_table_privilege('authenticated', 'public.profiles', 'DELETE') as auth_delete;
select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'profiles';

-- V6. authenticated 역할로 결제 테이블 조회·수정 — 기대: 각 문장이 "permission denied"(42501)로 실패
--     한 문장씩 실행한다(첫 오류에서 트랜잭션이 중단되므로). 매번 begin → 문장 → rollback.
begin;
set local role authenticated;
select * from subscriptions limit 1;          -- 기대: ERROR 42501 permission denied for table subscriptions
rollback;

begin;
set local role authenticated;
update billing_settings set paid_mode_enabled = true;  -- 기대: ERROR 42501
rollback;

begin;
set local role authenticated;
select * from billing_methods limit 1;        -- 기대: ERROR 42501
rollback;

-- V7. 결제사를 섞어도 사용자당 진행 중 구독은 1개 — 기대: 두 번째 insert에서 ERROR 23505
--     (subscriptions_one_open_per_user). 실제 회원 1명의 id를 넣고 실행한다. rollback으로 아무것도 남지 않는다.
begin;
insert into subscriptions (user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end)
values ('<회원 uuid>', 'basic_monthly', 'toss', 'active', 30, now(), now() + interval '1 month');
insert into subscriptions (user_id, plan_id, provider, status, apple_original_transaction_id, current_period_start, current_period_end)
values ('<회원 uuid>', 'basic_monthly', 'apple', 'active', 'verify-otid-0001', now(), now() + interval '1 month');
rollback;

-- V8. 새 가입 트리거 — 테스트 계정으로 가입한 직후 아래를 실행한다(SQL로 auth.users에 직접 넣지 않는다).
--     기대: trial_source = 'signup_7d', trial_ends_at - trial_started_at = 7 days, trial_started_at = auth.users.created_at
-- select p.id, p.trial_source, p.trial_ends_at - p.trial_started_at as trial_length,
--        p.trial_started_at = u.created_at as started_matches
-- from profiles p join auth.users u on u.id = p.id
-- where u.email = '<테스트 계정 이메일>';
