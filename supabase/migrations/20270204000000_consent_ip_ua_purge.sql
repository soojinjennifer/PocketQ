-- 동의 기록의 IP·브라우저 정보(User-Agent) 비우기(정책 2026-12 P1b 4번, 오너 결정 D-15 1단계)
-- 기준: docs/legal/POLICY_2026-12.md(동의 기록에 IP·브라우저 정보를 저장하지 않음), 처리방침 v1.1 수집 항목
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 결제 1단계(20261124000000)·2단계(20261201000000) 적용 완료. 다른 2027-02 파일과는 서로 독립이다.
-- 적용 순서: **API 배포(새 기록에 IP·UA를 넣지 않음) → 이 파일**. 순서가 바뀌면 그 사이 새 기록에 값이 다시 남는다 — 그때는 이 파일을 한 번 더 실행한다.
--
-- 하는 일: 이미 저장된 값을 null로 바꾼다. **컬럼은 지우지 않는다**(drop은 다음 단계 — 결정 필요 D-15, RPC 시그니처 p_ip·p_ua도 유지).
--   - subscription_consents.ip, subscription_consents.user_agent
--   - guardian_consents.decided_ip, decided_user_agent, revoked_ip, revoked_user_agent
-- 재실행 안전: 값이 남은 행만 고친다(where ... is not null). 두 번째 실행은 0행이다.
--
-- UPDATE 차단 트리거 확인(이 파일 작성 시점, 저장소의 supabase/migrations 전체 검색):
--   - subscription_consents·guardian_consents에는 트리거가 없다(트리거가 있는 표: billing_settings, subscriptions, billing_checkout_sessions,
--     apple_subscription_bindings, apple_transactions, credit_accounts, credit_charges, credit_ledger, problems, consent_events, auth.users).
--   - 운영 DB에 대시보드로 따로 만든 트리거가 있으면 아래 "적용 전 확인" 쿼리에 나온다. 결과가 비어 있지 않으면 적용하지 말고 먼저 확인한다.
--
-- 적용 전 확인(선택):
--   select event_object_table, trigger_name, action_timing, event_manipulation
--     from information_schema.triggers
--    where event_object_schema = 'public' and event_object_table in ('subscription_consents', 'guardian_consents');
--
-- 적용 뒤 확인(둘 다 0이어야 한다):
--   select count(*) from subscription_consents where ip is not null or user_agent is not null;
--   select count(*) from guardian_consents
--    where decided_ip is not null or decided_user_agent is not null or revoked_ip is not null or revoked_user_agent is not null;

begin;

update subscription_consents
   set ip = null,
       user_agent = null
 where ip is not null
    or user_agent is not null;

update guardian_consents
   set decided_ip = null,
       decided_user_agent = null,
       revoked_ip = null,
       revoked_user_agent = null
 where decided_ip is not null
    or decided_user_agent is not null
    or revoked_ip is not null
    or revoked_user_agent is not null;

commit;
