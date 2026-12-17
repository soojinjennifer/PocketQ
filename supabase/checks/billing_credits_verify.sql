-- 선불 크레딧 C1 검증 SQL. 마이그레이션이 아니다.
-- 대상: supabase/migrations/20270126000000_billing_credits.sql
-- 사용: 적용 **뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.
--       V3·V4는 begin … rollback 안에서만 쓰기를 시도한다 — 아무것도 남기지 않는다. 테스트 브랜치(Supabase branch)에서 먼저 돌린다.

-- V1. 설정 기본값. 기대: credits_enabled=false, 10, 100, 1800, null, null
select credits_enabled, credits_per_problem, won_per_credit, hold_ttl_seconds, chat_limit_per_problem, uncharged_precall_daily_limit
  from billing_settings;

-- V2. RLS 켜짐 + anon·authenticated 권한 없음. 기대: 6행 모두 rls=true, anon_select=false, auth_select=false
select c.relname,
       c.relrowsecurity as rls,
       has_table_privilege('anon', c.oid, 'select') as anon_select,
       has_table_privilege('authenticated', c.oid, 'select') as auth_select
  from pg_class c
 where c.relname in ('credit_packs', 'credit_accounts', 'credit_lots', 'credit_charges', 'credit_ledger', 'credit_precall_counters')
 order by c.relname;

-- V3. (HIGH-1) 로그인 사용자가 problems에 직접 넣은 source_problem_id는 null이 된다. 기대: user_insert_source = null
--     auth.users에 사용자가 한 명 이상 있어야 한다(FK). 롤백하므로 행은 남지 않는다.
begin;
select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users limit 1), 'role', 'authenticated')::text, true);
set local role authenticated;
insert into problems (id, user_id, grade, input_type, recognized_text, source_problem_id)
values ('00000000-0000-4000-8000-00000000c1c1', auth.uid(), 'M2', 'photo', 'verify', '00000000-0000-4000-8000-00000000beef')
returning source_problem_id as user_insert_source;
rollback;

-- V3-b. 서버(service_role)는 쓸 수 있다. 기대: service_insert_source = 00000000-0000-4000-8000-00000000beef
begin;
set local role service_role;
insert into problems (id, user_id, grade, input_type, recognized_text, source_problem_id)
values ('00000000-0000-4000-8000-00000000c1c2', (select id from auth.users limit 1), 'M2', 'photo', 'verify', '00000000-0000-4000-8000-00000000beef')
returning source_problem_id as service_insert_source;
rollback;

-- V4. (HIGH-2) 원장 append-only. 기대: 세 줄 모두 'blocked'
begin;
do $$
declare
  v_user uuid := (select id from auth.users limit 1);
  v_result text;
begin
  perform public.credit_grant(v_user, 10, 0, 'verify-ledger-append-only', 'admin');
  begin
    update credit_ledger set delta = delta where idempotency_key = 'verify-ledger-append-only';
    v_result := 'UPDATE allowed (FAIL)';
  exception when insufficient_privilege then
    v_result := 'blocked';
  end;
  raise notice 'update: %', v_result;
  begin
    delete from credit_ledger where idempotency_key = 'verify-ledger-append-only';
    v_result := 'DELETE allowed (FAIL)';
  exception when insufficient_privilege then
    v_result := 'blocked';
  end;
  raise notice 'delete: %', v_result;
  begin
    truncate credit_ledger;
    v_result := 'TRUNCATE allowed (FAIL)';
  exception when insufficient_privilege then
    v_result := 'blocked';
  end;
  raise notice 'truncate: %', v_result;
end;
$$;
rollback;

-- V5. 잔액 = lot 남은 크레딧 합(만료 없음 정책이라 전부). 기대: 0행
select a.id, a.balance, coalesce(sum(l.remaining_credits), 0) as lots
  from credit_accounts a
  left join credit_lots l on l.account_id = a.id
 group by a.id, a.balance
having a.balance <> coalesce(sum(l.remaining_credits), 0);

-- V6. 같은 사용자·같은 원본 문제의 held/committed는 1건. 기대: 0행
select user_id, charge_key, count(*)
  from credit_charges
 where status in ('held', 'committed')
 group by user_id, charge_key
having count(*) > 1;
