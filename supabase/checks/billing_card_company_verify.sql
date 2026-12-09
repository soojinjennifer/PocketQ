-- 카드사 이름 백필 검증 SQL (읽기 전용). 마이그레이션이 아니다.
-- 대상: supabase/migrations/20270119000000_billing_card_company_backfill.sql
-- 사용: C0은 적용 **전**, C1·C2는 적용 **뒤** SQL Editor에서 블록을 하나씩 실행하고 기대값과 비교한다.

-- C0. (적용 전) 미리보기 — 백필이 채울 행과 채울 이름. 근거·코드표는 마이그레이션과 같다.
--     기대: card_company가 null인 카드 중 결제 시도가 있는 카드가 나온다(예: issuerCode 61 → '현대').
with codes(code, name) as (
  values
    ('3K', '기업비씨'), ('46', '광주'), ('71', '롯데'), ('30', '산업'), ('31', 'BC'), ('51', '삼성'),
    ('38', '새마을'), ('41', '신한'), ('62', '신협'), ('36', '씨티'), ('33', '우리'), ('W1', '우리'),
    ('37', '우체국'), ('39', '저축'), ('35', '전북'), ('42', '제주'), ('15', '카카오뱅크'), ('3A', '케이뱅크'),
    ('24', '토스뱅크'), ('21', '하나'), ('61', '현대'), ('11', '국민'), ('91', '농협'), ('34', '수협'),
    ('6D', '다이너스'), ('4M', '마스터'), ('3C', '유니온페이'), ('7A', 'AMEX'), ('4J', 'JCB'), ('4V', '비자')
),
evidence(method_id, issuer_code, source) as (
  select s.billing_method_id, pa.raw_response -> 'card' ->> 'issuerCode', 'E1'
    from billing_checkout_sessions s
    join payment_attempts pa on pa.payment_order_id = s.payment_order_id
   where s.kind in ('initial', 'retry_new_card')
     and s.billing_method_id is not null
     and s.payment_order_id is not null
  union all
  select bm.id, pa.raw_response -> 'card' ->> 'issuerCode', 'E2'
    from billing_methods bm
    join subscriptions sub on sub.billing_method_id = bm.id and sub.provider = 'toss'
    join payment_orders po on po.subscription_id = sub.id and po.created_at >= bm.created_at
    join payment_attempts pa on pa.payment_order_id = po.id
   where bm.card_number_masked is not null
     and pa.raw_response -> 'card' ->> 'number' = bm.card_number_masked
)
select bm.id, bm.status, bm.card_number_masked,
       array_agg(distinct e.issuer_code) as issuer_codes,
       array_agg(distinct c.name) filter (where c.name is not null) as names,
       array_agg(distinct e.source) as sources,
       count(distinct c.name) = 1 as will_fill
  from billing_methods bm
  join evidence e on e.method_id = bm.id
  left join codes c on c.code = e.issuer_code
 where bm.card_company is null
 group by bm.id, bm.status, bm.card_number_masked
 order by bm.status, bm.id;

-- C1. (적용 뒤) 남은 빈 값 — 기대: 결제 시도 근거가 있는 카드는 0행에 가깝다.
--     남는 행은 근거 없음(결제 전 카드 변경 직후 등)·모르는 코드·근거끼리 다른 카드사인 경우다. 이름을 손으로 지어 넣지 않는다.
select status, count(*) as null_company
  from billing_methods
 where card_company is null
 group by status
 order by status;

-- C2. (적용 뒤) 채워진 이름 분포 — 기대: 모두 코드표 이름(현대·신한·BC·AMEX 등) 중 하나.
select card_company, count(*)
  from billing_methods
 where card_company is not null
 group by card_company
 order by count(*) desc;
