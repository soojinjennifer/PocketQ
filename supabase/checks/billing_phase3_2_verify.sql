-- 결제·구독 Phase 3-2 검증 SQL (읽기 전용 + begin/rollback 시험). 마이그레이션이 아니다.
-- 사용: 20270105000000_billing_phase3_2.sql **적용 뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.
--       V4~V8은 begin … rollback으로 감싸 DB에 아무것도 남기지 않는다. 오류가 나면 `rollback;`을 한 번 더 실행한다.
-- '<회원 uuid>'에는 진행 중 구독이 없는 실제 회원 1명의 id를 넣는다(V5~V8 공통).

-- V1. 새 테이블 RLS·권한 — 기대: 2행 모두 rls_on = true, auth_any = false, anon_any = false, policies = 0
select
  c.relname as table_name,
  c.relrowsecurity as rls_on,
  has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as auth_any,
  has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') as anon_any,
  (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('toss_webhook_events', 'billing_reconcile_reports')
order by c.relname;

--     새 컬럼 — 기대: 8행
--     billing_methods 1, payment_refunds 5, payment_orders 1, subscriptions 1
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'billing_methods' and column_name = 'billing_key_fingerprint')
    or (table_name = 'payment_refunds' and column_name in ('resend_count', 'next_check_at', 'last_toss_code', 'last_toss_status', 'same_error_count'))
    or (table_name = 'payment_orders' and column_name = 'last_full_check_at')
    or (table_name = 'subscriptions' and column_name = 'overdue_alerted_for')
  )
order by table_name, column_name;

--     인덱스 — 기대: 4행(billing_methods_fingerprint_key는 unique)
select indexname, indexdef from pg_indexes
where schemaname = 'public'
  and indexname in ('billing_methods_fingerprint_key', 'billing_methods_fingerprint_missing_idx', 'payment_refunds_open_next_check_idx', 'toss_webhook_events_pending_idx')
order by indexname;

-- V2. RPC 실행 권한 — 기대: 9행 모두 auth_exec = false, anon_exec = false, service_exec = true, security_definer = true
--     (billing_list_renewal_preview만 volatility = 's'(stable), 나머지 'v')
select
  p.proname,
  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
  has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
  has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec,
  p.prosecdef as security_definer,
  p.provolatile as volatility
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('billing_record_toss_webhook', 'billing_finish_toss_webhook', 'billing_mark_method_deleted', 'billing_set_method_fingerprint',
                    'billing_note_refund_resend', 'billing_sync_external_cancel', 'billing_save_reconcile_report',
                    'billing_list_renewal_preview', 'billing_claim_overdue_alerts')
order by p.proname;

-- V3. authenticated 역할로 직접 실행 — 기대: ERROR 42501 permission denied (블록 전체가 롤백된다)
begin;
set local role authenticated;
select public.billing_mark_method_deleted('verify-fp', now());
rollback;

-- V4. 지문 백필 대상 — 기대: API 배포·tick 뒤 0 (배포 직후에는 기존 카드 수)
select count(*) as missing_fingerprint from billing_methods where billing_key_fingerprint is null;

-- V5. 웹훅 저장 멱등 + 카드 삭제 반영 — 기대: ① inserted=true ② inserted=false(같은 id) ③ outcome=deleted, in_use=false
--     ④ outcome=already ⑤ finish true ⑥ finish false
begin;
insert into billing_methods (user_id, billing_key_encrypted, status, billing_key_fingerprint)
values ('<회원 uuid>', 'v1:verify:verify:verify', 'replaced', 'verify-fp-3-2');
select public.billing_record_toss_webhook('evt:verify-3-2', 'verify-3-2', 'BILLING_DELETED', now(), 'verify-fp-3-2', '{}'::jsonb, 0);  -- ①
select public.billing_record_toss_webhook('evt:verify-3-2', 'verify-3-2', 'BILLING_DELETED', now(), 'verify-fp-3-2', '{}'::jsonb, 1);  -- ②
select public.billing_mark_method_deleted('verify-fp-3-2', now());                                                                   -- ③
select public.billing_mark_method_deleted('verify-fp-3-2', now());                                                                   -- ④
select public.billing_finish_toss_webhook((select id from toss_webhook_events where dedupe_key = 'evt:verify-3-2'), 'processed', 'deleted', null, null);  -- ⑤
select public.billing_finish_toss_webhook((select id from toss_webhook_events where dedupe_key = 'evt:verify-3-2'), 'processed', 'deleted', null, null);  -- ⑥
rollback;

-- V6. 외부 취소 반영 — 기대: ① external_created=1, order_status=partial_canceled, canceled_amount=10000 ② applied=false, reason=no_gap
--     ③ late_matched=1, order_status=canceled, canceled_amount=27000 (구독 상태는 바뀌지 않는다)
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status) values ('00000000-0000-4000-8000-0000000032a1', '<회원 uuid>', 'v1:x:y:z', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at, billing_method_id)
values ('00000000-0000-4000-8000-0000000032a2', '<회원 uuid>', 'basic_monthly', 'toss', 'active', 15,
        '2027-01-15T00:00+09', '2027-02-15T00:00+09', '2027-02-14T00:00+09', '00000000-0000-4000-8000-0000000032a1');
insert into payment_orders (id, order_id, user_id, subscription_id, kind, period_start, period_end, amount, status, approved_amount)
values ('00000000-0000-4000-8000-0000000032a3', 'pq_v_verify32000000000000000000001', '<회원 uuid>', '00000000-0000-4000-8000-0000000032a2',
        'renewal', '2027-01-15T00:00+09', '2027-02-15T00:00+09', 27000, 'paid', 27000);
select public.billing_sync_external_cancel('00000000-0000-4000-8000-0000000032a3',
  '[{"transaction_key":"verify-tx-1","amount":10000,"canceled_at":"2027-01-20T10:00:00+09:00"}]'::jsonb);                             -- ①
select public.billing_sync_external_cancel('00000000-0000-4000-8000-0000000032a3',
  '[{"transaction_key":"verify-tx-1","amount":10000,"canceled_at":"2027-01-20T10:00:00+09:00"}]'::jsonb);                             -- ②
insert into payment_refunds (payment_order_id, amount, reason, requested_by, entitlement_action, idempotency_key, status, error_code)
values ('00000000-0000-4000-8000-0000000032a3', 17000, 'verify', 'admin:verify', 'revoke_now', 'verify-refund-3-2', 'failed', 'UNRESOLVED_EXPIRED');
select public.billing_sync_external_cancel('00000000-0000-4000-8000-0000000032a3',
  '[{"transaction_key":"verify-tx-1","amount":10000,"canceled_at":"2027-01-20T10:00:00+09:00"},
    {"transaction_key":"verify-tx-2","amount":17000,"canceled_at":"2027-01-21T10:00:00+09:00"}]'::jsonb);                             -- ③
select status from subscriptions where id = '00000000-0000-4000-8000-0000000032a2';                                                   -- active
rollback;

-- V7. 갱신 미리보기(읽기 전용)·결제일 지연 알림 — 기대: ① predicted=ok, amount=27000 ② 1행(billing_date 2027-02-14) ③ [] (같은 결제일 2번째)
begin;
insert into billing_methods (id, user_id, billing_key_encrypted, status) values ('00000000-0000-4000-8000-0000000032b1', '<회원 uuid>', 'v1:x:y:z', 'active');
insert into subscriptions (id, user_id, plan_id, provider, status, billing_anchor_day, current_period_start, current_period_end, next_billing_at, billing_method_id)
values ('00000000-0000-4000-8000-0000000032b2', '<회원 uuid>', 'basic_monthly', 'toss', 'active', 15,
        '2027-01-15T00:00+09', '2027-02-15T00:00+09', '2027-02-14T00:00+09', '00000000-0000-4000-8000-0000000032b1');
select public.billing_list_renewal_preview('2027-02-13T00:00+09', '2027-02-16T00:00+09', 500);                                         -- ①
select public.billing_claim_overdue_alerts('2027-02-14T12:30+09', 50);                                                                 -- ②
select public.billing_claim_overdue_alerts('2027-02-14T13:30+09', 50);                                                                 -- ③
rollback;

-- V8. 재전송 기록·보고서 저장 — 기대: ① same_error_count=1 ② same_error_count=2, resend_count=2 ③ true ④ runs=2, toss_transactions=3
begin;
insert into payment_orders (id, order_id, user_id, kind, period_start, period_end, amount, status, approved_amount)
values ('00000000-0000-4000-8000-0000000032c1', 'pq_v_verify32000000000000000000002', '<회원 uuid>', 'initial',
        '2027-01-15T00:00+09', '2027-02-15T00:00+09', 27000, 'paid', 27000);
insert into payment_refunds (id, payment_order_id, amount, reason, requested_by, entitlement_action, idempotency_key, status)
values ('00000000-0000-4000-8000-0000000032c2', '00000000-0000-4000-8000-0000000032c1', 1000, 'verify', 'admin:verify', 'none', 'verify-refund-3-2c', 'unknown');
select public.billing_note_refund_resend('00000000-0000-4000-8000-0000000032c2', 'FAILED_INTERNAL_SYSTEM_PROCESSING', 500, now() + interval '10 minutes');  -- ①
select public.billing_note_refund_resend('00000000-0000-4000-8000-0000000032c2', 'FAILED_INTERNAL_SYSTEM_PROCESSING', 500, now() + interval '30 minutes');  -- ②
select public.billing_save_reconcile_report('1999-01-01', now() - interval '1 day', now(), 1, 1, 0, 0, true, '[]'::jsonb);              -- ③
select public.billing_save_reconcile_report('1999-01-01', now() - interval '1 day', now(), 2, 1, 0, 0, false, '[]'::jsonb);
select runs, toss_transactions, partial from billing_reconcile_reports where run_date = '1999-01-01';                                   -- ④
rollback;
