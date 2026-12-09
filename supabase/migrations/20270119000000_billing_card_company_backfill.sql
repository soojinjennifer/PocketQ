-- 결제·구독: billing_methods.card_company 빈 값 백필(토스 카드사 코드 → 이름)
-- 배경(2026-12-09 조사): 토스 빌링키 발급 응답(테스트 키)에 최상위 cardCompany가 없고 card.issuerCode만 와서
--   API가 card_company = null로 저장했다. API는 이제 issuerCode를 코드표로 바꿔 저장한다
--   (apps/api/src/infrastructure/payments/toss/tossCardCompany.ts). 이 파일은 그 전에 저장된 행을 채운다.
--
-- 적용 방법: Supabase 대시보드 > SQL Editor 에 이 파일 내용을 그대로 붙여넣어 실행한다(오너만 적용한다).
-- 선행: 결제 1단계 ~ 20270112000000_billing_phase3_3.sql 적용 완료(billing_checkout_sessions.kind 'card_change' 포함).
-- 적용 순서: API 배포와 무관(어느 쪽이 먼저여도 안전). 새 API 배포 뒤에 적용하면 그사이 저장된 null 행까지 한 번에 채운다.
-- 사전 미리보기·사후 검증: supabase/checks/billing_card_company_verify.sql C0(적용 전) · C1~C2(적용 후).
--
-- 재실행 안전: card_company is null 인 행만 갱신한다. 이미 값이 있는 행은 건드리지 않는다. 테이블·함수 변경 없음.
--
-- 코드표 출처: https://docs.tosspayments.com/codes/org-codes ("카드사 코드", 2026-12-09 확인).
--   API 코드표(tossCardCompany.ts)와 같다. 표에 없는 코드는 채우지 않는다(지어내지 않음).
--
-- 근거(billing_methods ↔ payment_attempts 이음). payment_attempts에는 카드 id가 없어서 아래 두 경로만 쓴다.
--   E1(확실): 카드 등록 세션 billing_checkout_sessions(kind initial·retry_new_card)이 billing_method_id(이 세션에서 발급·저장한 카드)와
--       payment_order_id(그 카드로 청구한 첫 주문)를 함께 갖는다 → 그 주문의 payment_attempts.raw_response->'card'->>'issuerCode'.
--   E2(보조, 카드 변경 카드용): 카드 변경 세션은 결제를 하지 않아 E1이 없다. 그래서 구독이 **지금** 이 카드를 가리키고(subscriptions.billing_method_id),
--       카드 저장 뒤 만든 그 구독의 주문 시도 중 응답 카드 번호(끝 4자리 마스킹, raw_response->'card'->>'number')가
--       billing_methods.card_number_masked와 **같은** 것만 쓴다. 번호가 비어 있는 카드는 E2를 쓰지 않는다.
--   한 카드의 근거들이 서로 다른 카드사를 가리키면 채우지 않는다(만장일치만).
--   같은 사용자라는 이유만으로는 잇지 않는다(카드를 여러 장 등록했을 수 있다).

begin;

with codes(code, name) as (
  values
    -- 국내
    ('3K', '기업비씨'), ('46', '광주'), ('71', '롯데'), ('30', '산업'), ('31', 'BC'), ('51', '삼성'),
    ('38', '새마을'), ('41', '신한'), ('62', '신협'), ('36', '씨티'), ('33', '우리'), ('W1', '우리'),
    ('37', '우체국'), ('39', '저축'), ('35', '전북'), ('42', '제주'), ('15', '카카오뱅크'), ('3A', '케이뱅크'),
    ('24', '토스뱅크'), ('21', '하나'), ('61', '현대'), ('11', '국민'), ('91', '농협'), ('34', '수협'),
    -- 해외
    ('6D', '다이너스'), ('4M', '마스터'), ('3C', '유니온페이'), ('7A', 'AMEX'), ('4J', 'JCB'), ('4V', '비자')
),
evidence(method_id, issuer_code) as (
  -- E1: 카드 등록 세션의 카드 ↔ 같은 세션의 첫 결제 주문 시도
  select s.billing_method_id, pa.raw_response -> 'card' ->> 'issuerCode'
    from billing_checkout_sessions s
    join payment_attempts pa on pa.payment_order_id = s.payment_order_id
   where s.kind in ('initial', 'retry_new_card')
     and s.billing_method_id is not null
     and s.payment_order_id is not null
  union all
  -- E2: 지금 이 카드를 쓰는 토스 구독의, 카드 저장 뒤 주문 시도 중 카드 번호가 같은 것
  select bm.id, pa.raw_response -> 'card' ->> 'issuerCode'
    from billing_methods bm
    join subscriptions sub on sub.billing_method_id = bm.id and sub.provider = 'toss'
    join payment_orders po on po.subscription_id = sub.id and po.created_at >= bm.created_at
    join payment_attempts pa on pa.payment_order_id = po.id
   where bm.card_number_masked is not null
     and pa.raw_response -> 'card' ->> 'number' = bm.card_number_masked
),
resolved as (
  select e.method_id, min(c.name) as card_company
    from evidence e
    join codes c on c.code = e.issuer_code
   group by e.method_id
  having count(distinct c.name) = 1
)
update billing_methods bm
   set card_company = r.card_company
  from resolved r
 where bm.id = r.method_id
   and bm.card_company is null
returning bm.id, bm.user_id, bm.status, bm.card_number_masked, bm.card_company;

commit;
