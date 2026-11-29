# L1 PRD: 수풀잉(PocketQ) Basic 유료 구독 결제 (BILL)

| 항목 | 내용 |
|---|---|
| PRD 레벨 | **Level 1** (하위 PRD) |
| 상위 PRD | [`docs/PRD_WHYMATH.md`](../PRD_WHYMATH.md) §4.13 결제·구독 (BILL) |
| 요구사항 ID | `BILL-*` (L0 §4.13에 정의, 이 문서는 상세 명세) |
| 상태 | 초안 — plan-agent 검증 완료(2026-10-28). 오너 결정 반영(2026-10-28): Q4·Q9·Q11·Q12·Q13, 무료 체험 7일(약관 v1.1). 오너 결정 반영(2026-11-23): **Q20 재결정(유료 시작 12/30 00:00)**, Basic 월 27,000원, Q15(운영 DB `profiles` 적용 확인), **Apple 인앱결제 범위 포함(BILL-13, §6A)**. 오너 결정 반영(2026-11-28): **Q14(스케줄러 = 유료 인스턴스 + Render Cron Job)**, 결제 Phase 3 분할·일정(§8·§9). 남은 결정: Q1, **Q2 환불 정책(12/11까지)**, Q10, Q16, Q17, Q19, Q21~Q27. 검증 결과: [`L1_BILLING_REVIEW.md`](L1_BILLING_REVIEW.md) (2026-10-28 기준 기록) |
| 문서 버전 | v1.3 (2026-11-29, 오너 결정 반영) — 변경: §11 Q1·Q2·Q3·Q5·Q6·Q7·Q8·Q10·Q16~Q19·Q21~Q27 결정 기록(Q2 관리자 수동 환불, Q16 무료 하루 10회 제한·유료 무제한). 이전: v1.2 (2026-11-29, Phase 3A·3-2 구현 반영, 오너 승인) — 변경: §6A Apple 심사 계정 예외·REFUND 해석·Apple 테이블/컬럼, §6.1 웹훅·취소 멱등키를 토스 문서 사실로 확정, §6.5 미확정 환불 재전송·일일 대조, §8 웹훅 서명 필수·3A/3-2 엔드포인트, §9 3A 범위·3-2 완료 기준. 이전: v1.1 (2026-11-28, Phase 3-1 구현 반영, 구독 조회·tick·관리자 환불 인증·Phase 3 분할), v1.0 (초안, 2026-10-27) |
| 작성일 | 2026-10-27 |
| 대상 | plan-agent → design-agent → development-agent → stage-qa-agent |
| 결제 대행 | 웹: 토스페이먼츠 카드 자동결제(빌링). iPad/iOS 앱: Apple 인앱결제(StoreKit 2 자동 갱신 구독, 2026-11-23 추가, §6A) |
| 전제 | 기존 React · Express · Supabase 구조 유지. **실제 저장소를 확인하기 전에 쓴 설계**이므로, plan-agent가 기존 테이블·체험 로직을 확인한 뒤 확정한다. |
| 기준 시간대 | 한국 표준시(KST, UTC+9). DB에는 `timestamptz`(UTC)로 저장하고, 화면 표시와 날짜 경계 계산은 KST로 한다. |

> 계층 규칙은 [`docs/prd/README.md`](README.md)를 따른다. 이 문서는 L0의 결정을 바꾸지 않는다. L0와 충돌하면 L0가 이기고, 충돌 내용은 §11 미결정 사항에 올린다.

### 0. 요구사항 ID ↔ 상세 섹션

| ID | 요구사항 (L0 §4.13 요약) | 상세 섹션 |
|---|---|---|
| BILL-1 | 오픈 무료 운영·7일 체험·무료 이용 종료일 계산 | §3.1, §3.2 |
| BILL-2 | 기존 체험 정책 이전(만료일 단축 금지) | §3.3 |
| BILL-3 | 서버 이용 권한 판정과 만료 시 AI 요청 차단 | §3.4, §8 |
| BILL-4 | 상태별 안내와 구독 신청 화면 결제 전 고지·동의 기록 | §4.1, §4.2 |
| BILL-5 | 토스 빌링 카드 등록·첫 결제, 첫 결제 성공 시에만 Basic 부여 | §4.3, §6.1, §6.2 |
| BILL-6 | 월 자동결제(기준일·월말 규칙, 결제일 03:00 = 기간 종료 하루 전 시도)와 정기 작업 | §5.2, §6.3 |
| BILL-7 | 해지 예약·해지 취소·카드 변경·결제내역(마이페이지) | §4.4, §5.1 |
| BILL-8 | 결제 실패·응답 유실·중복 청구 방지·대사 복구 | §5.1, §6.5 |
| BILL-9 | 결제 데이터 서버 전용 보관(빌링키 암호화, RLS 차단) | §6.4, §7.2 |
| BILL-10 | 환불 처리(결제 취소와 권한 조정) | §5.1, Q2 |
| BILL-11 | 만 19세 미만 학생 결제 + 보호자(법정대리인) 동의 | §4.5, §7.1 `guardian_consents`, §8 |
| BILL-12 | 이용약관 v1.1(7일 체험)·v1.2(유료 조항)와 개인정보처리방침 개정 고지 | §3.3, §7.3, §9 일정 |
| BILL-13 | Apple 인앱결제(iOS 앱): 서명 거래 검증, 서버 알림 V2, 결제사 공통 권한 판정, 결제사 간 중복 구독 방지 | §6A, §4.4, §7.1, §8, §9 Phase 3A |

---

## 1. 배경과 목표

### 1.1 배경
수풀잉은 현재 무료로 운영하고 있다. 오픈 무료 운영 기간이 끝난 뒤 월 정액 구독(Basic)으로 전환한다. 카드는 가입할 때 받지 않고 **체험이 끝난 뒤 사용자가 직접 구독을 시작할 때** 받는다. 그래서 체험이 끝나도 자동으로 결제되지 않는다.

### 1.2 핵심 구조
> **7일 무료 체험 → 체험 종료 → 사용자가 카드 등록·정기결제에 동의하고 첫 결제 → 이후 매월 27,000원 자동결제**
>
> 결제 경로는 채널마다 하나다. 웹은 토스페이먼츠, iPad/iOS 앱(App Store 배포)은 Apple 인앱결제다(§6A). 이용 권한 판정은 결제사와 관계없이 같다.

### 1.3 목표
- G1. 무료 운영 → 체험 → 유료 전환까지 사용자가 헷갈리지 않고 이해할 수 있는 흐름을 만든다.
- G2. 첫 결제, 다음 달 갱신, 해지, 실패 복구가 **중복 청구나 누락 없이** 동작한다.
- G3. 이용 권한은 언제나 서버가 판정한다. 화면을 우회해도 무료 이용·구독 상태를 벗어날 수 없다.

### 1.4 이번 범위에서 하지 않는 것 (Non-goals)
- 연간 요금제, 쿠폰, 프로모션 코드, 가족·기관 요금제
- 카드 외 결제수단(간편결제, 계좌이체, 휴대폰 결제)
- 갱신 실패 시 자동 재시도(초기에는 사용자가 직접 재시도)
- (2026-11-29 Q16 결정으로 변경) 사용량 한도: 체험 중(7일 체험·오픈 무료 운영)과 유료(Basic)는 AI 사용 횟수 제한이 없다(분당 요청 제한만 유지). 체험이 끝나고 구독이 없으면 기존대로 새 AI 이용을 전면 차단한다(§3.4 `expired`). 하루 횟수 한도·소프트 캡 경고는 두지 않는다. 과다 사용 방어(남용 감지 등)는 별도 정책으로 다룬다.
- Google Play 결제(Android 앱). Apple 인앱결제는 2026-11-23 범위에 넣었다(§6A).
- iOS 앱 자체(Capacitor 래핑, StoreKit 구매 화면, App Store 심사) 명세. 별도 트랙에서 다루고, 이 문서는 서버 측 Apple 결제 연동과 화면 규칙만 정한다.
- App Store 소개 혜택(무료 체험·할인)·프로모션 혜택·오퍼 코드, 가족 공유. 무료 체험은 서버의 7일 체험(§3.2)만 쓴다.

---

## 2. 용어

| 용어 | 정의 |
|---|---|
| 오픈 무료 운영 | 2026-11-02 00:00 ~ 2026-12-29 23:59:59 KST. 모든 사용자가 카드 없이 무료로 이용한다. |
| 유료 운영 시작 | **2026-12-30(수) 00:00 KST** (Q20 재결정, 2026-11-23. 이전 결정 12/1) |
| Free 체험 | 계정당 최초 1회, 가입 시점부터 7일(168시간). 이용약관 v1.1(2026-10-29 시행) 기준. v1.1 시행 전 가입자만 경과 조치로 30일(§3.3) |
| Basic | 월 27,000원(부가세 포함 최종 결제금액) 구독. App Store 가격은 Apple 가격 등급에서 고른다(Q23) |
| 이용 기간(Period) | 결제 1건으로 이용할 수 있는 기간. `[period_start, period_end)` |
| 결제 기준일(Anchor day) | 첫 결제일의 '일(day)'. 다음 결제일 계산에 쓴다. |
| 빌링키 | 토스페이먼츠가 발급하는 자동결제용 키. 서버에만 보관한다. |
| customerKey | 수풀잉이 사용자별로 생성하는 무작위 식별자(UUID v4). 토스에 전달하고, Apple 구매의 `appAccountToken`으로도 쓴다(§6.2). |
| 결제사(provider) | 구독을 결제한 곳. `toss`(웹) 또는 `apple`(iOS 앱) |
| originalTransactionId | Apple이 자동 갱신 구독 1건에 붙이는 고정 식별자. 갱신해도 바뀌지 않는다. |
| 무료 이용 종료일 | `max(체험 종료 시각, 오픈 무료 운영 종료 시각)` |

---

## 3. 요금·이용 정책

### 3.1 요금표

| 구분 | 요금 | 이용 기간·전환 방식 |
|---|---|---|
| 오픈 무료 운영 | 무료 | 11월 2일~12월 29일, 카드 등록 없이 이용 |
| Free 체험 | 무료 | 계정당 최초 7일, 카드 등록 없이 이용 |
| Basic | 월 27,000원 | 체험 종료 후 직접 구독 시작, 이후 매월 자동결제(웹: 토스, iOS 앱: Apple) |
| 체험 종료·미결제 | 무료 이용 종료 | 기존 기록 열람 가능. 새 AI 풀이·후속 질문 제한 |

- 27,000원은 사용자가 실제로 내는 **최종 금액**이다. 과세 구분(과세/면세)과 부가세 표기는 사업자 설정을 따른다 → [미결정 사항 Q3](#11-미결정-사항-오픈-이슈).
- 가격은 `plans` 테이블에서 서버가 결정한다. 브라우저가 보낸 금액은 절대 그대로 청구하지 않는다.
- Apple 인앱결제 가격은 App Store Connect에서 Apple이 정한 원화 가격 등급 중 하나를 골라야 한다. 목표는 같은 27,000원이며, 정확한 등급은 App Store Connect에서 확인한다(Q23). 실제 청구액은 Apple이 정하고, 화면에는 StoreKit이 주는 가격을 그대로 보여준다.
- (오너·회계 참고, 설계 변경 아님) Apple은 판매 대금에서 수수료를 뗀다. App Store Small Business Program에 가입하면 15%, 아니면 30%다. 같은 27,000원이라도 Apple 결제의 정산액은 토스보다 적다. 부가세 처리와 정산 방식은 Q3과 함께 회계가 확인한다.

### 3.2 무료 이용 종료일 계산 규칙

```
trial_end         = trial_started_at + 7일   (v1.1 시행 전 가입자만 30일, §3.3)
open_promo_end    = 2026-12-30 00:00 KST   (billing_settings.open_promo_end_at)
free_access_end   = max(trial_end, open_promo_end)
```

- 체험은 **가입 시점에 시작**한다(오픈 무료 운영 기간에 가입해도 체험 시계는 그때부터 돈다).
- 무료 운영이 끝난 뒤 모든 사용자에게 7일을 다시 주지 않는다.
- 체험은 계정당 1회다. 탈퇴 후 재가입으로 체험을 다시 받는 것을 막을 방법은 [Q5](#11-미결정-사항-오픈-이슈)에서 정한다.

#### 예시 (기준 테스트 케이스로 사용)

| # | 가입 시각(KST) | trial_end | free_access_end | 이유 |
|---|---|---|---|---|
| E1 | 11/02 10:00 | 11/09 10:00 | **12/30 00:00** | 무료 운영 종료가 더 늦음 |
| E2 | 12/24 15:00 | 12/31 15:00 | **12/31 15:00** | 체험이 무료 운영보다 1일 15시간 더 김 |
| E3 | 12/27 15:00 | 2027-01-03 15:00 | **2027-01-03 15:00** | 체험이 더 늦음 |
| E4 | 12/30 15:00 | 2027-01-06 15:00 | **2027-01-06 15:00** | 유료 운영 기간 가입, 7일 체험 |
| E5 | 기존 회원(10/26 이전 가입, 예: 10/01) | 10/31 (가입 + 30일, 경과 조치) | **12/30 00:00** | 무료 운영 기간 보장 후 구독 안내 |
| E6 | 10/27 12:00 (약관 v1.0 가입) | 11/26 12:00 (경과 조치 30일) | **12/30 00:00** | 30일 체험이어도 무료 운영 종료가 더 늦음 |
| E7a | 10/28 23:59:59 | 11/27 23:59:59 (30일) | **12/30 00:00** | 약관 v1.1 시행 직전 가입 → 30일 |
| E7b | 10/29 00:00:00 | 11/05 00:00 (7일) | **12/30 00:00** | 약관 v1.1 시행 시각 가입 → 7일 |

- 유료 시작을 12/30으로 옮기면서(2026-11-23) E2~E4의 가입 시각을 29일 뒤로 옮겼다. 무료 운영 종료와의 상대 위치(종료 5일 9시간 전 가입, 2일 9시간 전 가입, 종료 당일 가입)는 이전 예시와 같다. 연도를 적지 않은 날짜는 2026년이다.

### 3.3 기존 체험 정책 이전
- **결정(2026-10-28): 무료 체험은 가입 후 7일이다.** 이를 위해 이용약관을 v1.1로 개정했다(`apps/web/public/terms.html` 제6조, 시행 2026-10-29). v1.0(2026-10-26 시행)은 "가입하면 30일 동안 무료 체험"이었다.
- **경과 조치:** v1.1 시행 전(2026-10-29 00:00 KST 전) 가입자는 v1.0에 동의했으므로 가입 + 30일을 유지한다(약관 부칙). 해당 가입자는 10/26~10/28 3일간의 가입자이고, 30일 체험이 늦어도 11/27에 끝나 오픈 무료 운영(12/29까지) 안에 들어가므로 **실제로 무료 기간이 늘어나는 사용자는 없다.** 동의한 조건을 고지 없이 줄이는 위험(약관 제3조의 불리한 변경 30일 전 고지)만 없앤다.
- v1.1 시행 이후 가입자는 v1.1에 동의하고 가입하므로 별도 고지 기간 없이 7일이 적용된다.
- 기준 시각은 `billing_settings.trial_7d_effective_at = 2026-10-29 00:00 KST`에 둔다. 가입 트리거는 가입 시각이 이 값 이후면 7일, 이전이면 30일로 정한다. 실제 배포일이 다르면 약관 시행일·이 값·`CONSENT_POLICY_VERSION`을 같은 날짜로 맞춘다.
- 코드의 15일(`profiles.sql` 트리거, 운영 DB에 적용됨 — Q15)은 이용자에게 알린 적이 없는 값이므로 쓰지 않는다.
- 이미 약속한 만료일은 줄이지 않는다.
- 체험 정보는 기존 서버 전용 `profiles` 테이블(`supabase/migrations/20260909000000_profiles.sql`)을 확장해 보관한다(§7.1). 별도 `user_trials` 테이블은 만들지 않는다.
- 가입 트리거 `handle_new_user`의 `interval '15 days'`를 `billing_settings.trial_days`(7) 기준으로 바꾼다.
- `profiles` 행이 없는 회원(profiles 마이그레이션 전 가입자)은 백필에서 같은 규칙으로 행을 **새로 만든다**(insert). 백필 전에 들어온 요청은 서버가 가입 시각(`auth.users.created_at`)으로 같은 규칙을 계산해 판정한다(2026-11-23 Phase 1 구현).
- 백필: v1.1 시행 전 가입자는 `trial_ends_at = greatest(기존 trial_ends_at, created_at + 30일)`, `trial_source = 'terms_v1_30d'`. 시행 이후 가입자는 `created_at + 7일`, `trial_source = 'signup_7d'`. 모두 `trial_started_at = auth.users.created_at`. 15일 값이 들어 있는 행이 있어도 늘어나기만 하고 줄지 않는다. 마이그레이션 전후로 만료일이 줄어든 사용자 수가 0명인지 검증한다.
- **운영 DB 확인(Q15, 2026-11-23):** 운영 DB에 `profiles`가 적용돼 있고 10행이 있다(오너 본인 계정 4개 포함). 위 백필 규칙을 그대로 10행 모두에 적용하고, 오너 계정도 예외를 두지 않는다. 백필 전후로 행별 `trial_ends_at`을 비교해 남긴다.
- 주의: 10/29 이후 가입자 행에 15일 값이 들어 있으면 "시행 이후 가입자는 `created_at + 7일`"과 "줄지 않는다"가 충돌한다. 처리는 Q22에서 정한다(기본안: `greatest(기존 trial_ends_at, created_at + 7일)`). 이 행들은 늦어도 12월 중순에 체험이 끝나 `free_access_end`는 어느 쪽이든 12/30 00:00이다.

### 3.4 이용 권한(Entitlement) 상태

서버가 요청마다 아래 순서로 판정한다.

| 우선순위 | 상태 | 조건 | 새 AI 풀이·후속 질문 | 기존 기록 열람 |
|---|---|---|---|---|
| 1 | `basic_active` | `subscriptions.status IN ('active','cancel_scheduled','past_due') AND now < current_period_end`. `incomplete`·`expired`·`refunded`는 기간이 남아 있어도 해당하지 않는다 | 허용 (횟수 무제한, Q16) | 허용 |
| 2 | `open_promo` | `open_promo_start_at <= now < open_promo_end_at`, 또는 `paid_mode_enabled = false` | 허용 (횟수 무제한, Q16) | 허용 |
| 3 | `trial` | `now < trial_end` | 허용 (횟수 무제한, Q16) | 허용 |
| 4 | `expired` | 위 조건 모두 아님 | **차단** (402, `{ error: { code: "subscription_required", message } }`) | 허용 |

- `paid_mode_enabled` 초기값은 `false`다. 12/29 최종 점검 때 오너가 `true`로 바꾼다(서버 60초 캐시, 늦어도 60초 뒤 반영 — 2026-11-23 Phase 1 오너 결정 O1).
- 판정용 DB 조회가 일시적으로 실패하면 요청을 **허용**하고 서버 로그를 남긴다. 결제 테이블이 아직 없으면(마이그레이션 전) 코드 기본값(`paid_mode_enabled = false`)으로 판정한다(O2).
- `paid_mode_enabled`는 유료 전환 스위치다. `false`이면 기간과 관계없이 모든 사용자를 `open_promo`로 판정한다(긴급 시 유료 전환을 끄는 용도). 날짜에 따른 전환은 `open_promo_end_at`으로만 한다.
- `open_promo_start_at` 이전 시각은 운영상 발생하지 않지만, 이 경우에도 `open_promo`가 아니라 `trial`/`expired` 규칙을 따른다.
- 오류 코드는 기존 규약(`packages/shared-types/src/index.ts` `ErrorCode`, `docs/API_SPEC.md`의 소문자 snake_case)에 `"subscription_required"`를 추가해 쓴다.
- 판정 함수는 하나(`getEntitlement(userId, now)`)로 두고, 아래 AI 호출 라우트가 모두 `requireEntitlement` 미들웨어로 이 함수를 거친다.
- `getEntitlement`는 결제사를 보지 않는다. 토스 구독과 Apple 구독 모두 `subscriptions.status`와 `current_period_end`만으로 판정한다. Apple 구독의 두 값은 Apple 거래·알림을 검증해 서버가 채운다(§6A.4). 웹에서 결제한 사용자는 iOS 앱에서도, Apple로 결제한 사용자는 웹에서도 같은 Basic 권한을 쓴다.

| 라우트 (현재 코드) | 근거 | 판정 |
|---|---|---|
| `POST /api/problems/recognize` | `modules/recognition/recognition.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/work-lines` | `modules/work/work.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/diagnose` | `modules/diagnosis/diagnosis.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/solve` (SSE) | `modules/solutions/solutions.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/resume` (SSE) | `modules/resume/resume.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/chat` | `modules/chat/chat.router.ts` | 차단 대상 |
| `POST /api/problems/:problemId/suggestions` | `modules/suggestions/suggestions.router.ts` | 차단 대상 |
| `GET /api/problems`, `GET /api/problems/:problemId`, `POST /api/problems/:problemId/reopen` | `modules/problems/problems.router.ts` | 허용 (AI를 호출하지 않는 기록 열람) |
| `POST /api/problems/bulk-delete`, `DELETE /api/account/unconsented` | `problems.router.ts`, `account.router.ts` | 허용 (본인 데이터 삭제) |

- 미들웨어 순서는 `authenticate` → `requireEntitlement` → `rateLimiter` → 검증·핸들러다. SSE 라우트(solve, resume)는 응답 헤더를 보내기 전에 402를 반환해야 한다.
- 새 AI 호출 라우트를 추가하면 이 표에 넣고 같은 미들웨어를 붙인다.
- 화면용 상태 API(`GET /api/billing/status`)도 같은 함수 결과를 쓴다. 화면과 API의 판정이 달라지면 안 된다.
- 이용 기간 경계는 반열린 구간 `[start, end)`로 통일한다. `end` 시각 정각에는 이미 만료다.

---

## 4. 사용자 화면 흐름

### 4.1 상태별 화면

| 시점 | 화면 안내 | 주요 버튼 |
|---|---|---|
| 오픈 무료 운영 중 | "오픈 기념 무료 이용 중 · {M월 D일}까지" | 문제 풀기 |
| 7일 체험 중 | "무료 체험이 N일 남았어요" / "무료 체험이 오늘·내일 HH:MM에 끝나요" | 문제 풀기 |
| 체험 종료 | "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." | 월 27,000원으로 시작하기 (iOS 앱은 StoreKit이 주는 App Store 가격 표시, §6A.2) |
| 풀이 화면 AI 요청 402 (2026-11-29 오너 승인) | 결제 유도 팝업(Figma `501:7693`): "Basic 구독이 필요해요" / "Basic으로 학습을 이어가세요." + 플랜·요금·결제 방식, 하단 "지금까지의 풀이 기록은 계속 볼 수 있어요. 새 AI 풀이와 후속 질문은 구독 후 이용할 수 있어요." 결제 닫힘이면 버튼 없이 닫기만(`519:897`) | 월 27,000원으로 시작하기(서버 금액) → (연령 미신고면 같은 화면 위 연령 확인 팝업 `517:1208` → 저장) → 구독 신청 · 닫기(X, 연령 확인 팝업의 X도 팝업 전체 닫기) |
| 구독 신청 | 오늘 결제금액, 매월 결제금액, 다음 결제일, 해지·환불 안내 | 동의하고 카드 등록·결제하기 |
| 결제 처리 중 | "결제를 확인하고 있어요" (버튼 비활성) | — |
| 결제 성공 | "Basic 구독이 시작되었어요" | 문제 풀기 |
| 결제 실패 | 실패 사유와 재시도 안내 | 결제 다시 시도 |
| 갱신 실패·만료 | "결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요." | 구독 다시 시작하기 (2026-11-29 정정, 오너 승인 D-6 — 만료 후에는 새 구독 흐름이다) |
| 갱신 실패·만료 — Apple (V-5, 2026-11-29 오너 결정) | "App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요." | 구독 다시 시작하기 |
| 해지 후 기간 종료 (V-5, 2026-11-29 오너 결정) | "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." (해지 출처 user·app_store·admin·card_deleted·guardian_revoked 공통) | 구독 다시 시작하기 |
| 환불로 종료 (V-5, 2026-11-29 오너 결정) | "환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." (구독 관리 화면 환불 안내와 같은 문구) | 구독 다시 시작하기 |
| 그 밖의 종료 (V-5, 2026-11-29 오너 결정) | "Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요." (사유를 알 수 없을 때의 중립 문구) | 구독 다시 시작하기 |

- 만료(`expired`) 문구는 사유별이다(V-5). 판정(§3.4)은 바뀌지 않고, 서버가 마지막 유료 구독으로 사유(`trial_ended`·`payment_failed`·`canceled`·`refunded`·`ended`)를 정해 402 응답 `message`와 `GET /api/billing/status`의 `notice.message`에 같은 문구를 쓴다. 무료 이용 종료가 마지막 구독 종료보다 늦으면 체험 종료 문구다. 규칙 표는 `docs/API_SPEC.md` "이용 권한 게이트"에 있다. 풀이 화면 결제 유도 팝업 부제는 Figma 고정 문구 그대로 둔다(D-7).
- 화면의 모든 날짜는 서버(`GET /api/billing/status`)가 `billing_settings`와 `profiles` 값으로 만들어 내려준다. 화면 코드에 "11월 15일" 같은 날짜를 고정으로 쓰지 않는다(무료 운영 연장 시 설정값만 바꾼다).
- 오픈 무료 운영 문구의 `{M월 D일}`은 `open_promo_end_at - 1초`의 KST 날짜다(기본값 12월 29일).
- 남은 기간 문구는 **KST 달력 날짜** 기준이다. `D = (free_access_end - 1초 의 KST 날짜) - (now의 KST 날짜)`
  - `D = 0` → "무료 체험이 오늘 HH:MM에 끝나요"
  - `D = 1` → "무료 체험이 내일 HH:MM에 끝나요"
  - `D ≥ 2` → "무료 체험이 D일 남았어요"
  - `free_access_end`가 00:00 정각이면 시각을 "00:00" 대신 "자정"으로 표기한다(예: 11/20 00:00 종료를 11/19에 보면 "오늘 자정에 끝나요").
- 권한 판정(§3.4 우선순위)과 문구 기준은 다를 수 있다. 예: E2는 12/29에 판정은 `open_promo`지만 문구는 더 늦게 끝나는 체험 기준이다.
- 무료 운영과 체험이 겹치면 `free_access_end`를 만든 쪽의 문구를 쓴다. 무료 운영 종료가 더 늦으면 무료 운영 문구, 체험 종료가 더 늦으면 체험 문구다.
- 문구 경계(2026-11-23 Phase 1 오너 결정 O9): ① 체험 종료와 무료 운영 종료가 같으면 무료 운영 문구 ② `basic_active`면 배너 없음 ③ `paid_mode_enabled = false`이고 무료 운영 기간이 지났으면 배너 없음. 배너는 Phase 1에서 마이페이지에만 둔다(O3).

#### 기대 문구 (E1~E6, 테스트 기준)

| # | 확인 시각(KST) | 문구 기준 (권한 판정) | 기대 문구 |
|---|---|---|---|
| E1 | 12/19 12:00 | 무료 운영 (`open_promo`) | "오픈 기념 무료 이용 중 · 12월 29일까지" |
| E2 | 12/29 12:00 | 체험, 종료가 더 늦음 (`open_promo`) | "무료 체험이 2일 남았어요" |
| E2 | 12/30 09:00 | 체험 (`trial`) | "무료 체험이 내일 15:00에 끝나요" |
| E2 | 12/31 09:00 | 체험 (`trial`) | "무료 체험이 오늘 15:00에 끝나요" |
| E3 | 12/30 12:00 | 체험 (`trial`) | "무료 체험이 4일 남았어요" |
| E4 | 2027-01-05 20:00 | 체험 (`trial`) | "무료 체험이 내일 15:00에 끝나요" |
| E5 | 12/29 12:00 | 무료 운영 (`open_promo`) | "오픈 기념 무료 이용 중 · 12월 29일까지" |
| E5 | 12/30 00:00 | 종료 (`expired`) | "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." |
| E6 | 11/25 12:00 | 무료 운영, 체험(11/26 12:00)보다 늦음 (`open_promo`) | "오픈 기념 무료 이용 중 · 12월 29일까지" |

- 계산 근거(2026-11-23 재계산): E2 `free_access_end` 12/31 15:00 → 12/29 기준 D=2, 12/30 기준 D=1, 12/31 기준 D=0. E3 2027-01-03 15:00 → 12/30 기준 D=4. E4 2027-01-06 15:00 → 1/5 기준 D=1. E6은 체험(11/26 12:00)과 무료 운영이 함께 유효한 시각이어야 하므로 확인 시각을 옮기지 않았다.

### 4.2 구독 신청 화면 필수 고지 (결제 전 표시)

> 오늘 **27,000원**이 결제되며, 이후 매월 **{결제 기준일}일**에 등록한 카드로 자동결제됩니다.
> 다음 결제일: **{YYYY년 M월 D일}**
> 다음 결제일 전에 구독을 해지하면 이후 결제는 진행되지 않습니다.
> 환불 기준: {확정된 환불 정책 요약 + 링크}

- 동의 체크박스: ① 정기결제(자동결제) 동의 ② 이용약관·환불정책 동의. 둘 다 체크해야 버튼이 켜진다. 미리 체크해 두지 않는다.
- 만 19세 미만 학생은 이 화면에 오기 전에 보호자 동의(§4.5)를 받아야 한다. 보호자 동의가 유효하지 않으면 "동의하고 카드 등록·결제하기" 버튼 대신 "보호자 동의 요청하기"를 보여준다.
- 동의 시각, 약관 버전, 화면에 보여준 금액·주기를 `subscription_consents`에 저장한다.
- 다음 결제일 문구는 서버가 계산해 내려준다(월말 규칙 반영, 5.2).
- 위 고지는 웹(토스) 기준이다. iOS 앱(Apple)의 결제 전 고지와 동의는 §6A.2를 따른다.

### 4.3 결제 성공 판정
- **카드 등록 성공 ≠ 결제 성공.** 첫 결제가 승인(`DONE`)되어야 Basic 권한을 준다.
- 카드 등록은 됐는데 첫 결제가 실패하면: 빌링키는 보관하되 구독은 `incomplete`로 두고, "결제 다시 시도" 버튼으로 같은 카드에 재결제하거나 카드를 바꿀 수 있게 한다.

### 4.4 마이페이지 > 구독 관리

| 항목 | 내용 |
|---|---|
| 현재 플랜 | 오픈 무료 / 무료 체험 / Basic / Basic(해지 예약) / 이용 종료 |
| 날짜 | 무료 이용 종료일 **또는** 다음 결제일. 해지 예약 상태면 "M월 D일까지 이용 가능" |
| 등록 카드 | 카드사 + 마스킹 번호 (예: 신한 ****1234) |
| 결제내역 | 결제일, 이용 기간, 금액, 상태(완료/실패/취소/환불), 영수증 링크 |
| 보호자 동의 | 만 19세 미만이면 동의 상태(대기·완료·거절·철회)와 동의 일시, 보호자 이름(일부 마스킹) |
| 카드 변경 | 토스 카드 등록창 재호출 → 새 빌링키로 교체 |
| 구독 해지 | 확인 모달("M월 D일까지 이용할 수 있고, 이후 결제는 진행되지 않아요") → 해지 예약 |
| 해지 취소 | 해지 예약 상태에서 이용 기간이 남아 있으면 "구독 계속하기"로 해지 취소 |

위 표는 토스(웹) 구독자 기준이다. **Apple 구독자**(`provider = 'apple'`)에게는 같은 구독 관리 영역에서 아래처럼 보여준다. 결제 수단·해지·환불은 Apple이 관리하므로 수풀잉 화면에서 직접 처리하지 않는다.

| 항목 | Apple 구독자 표시 |
|---|---|
| 현재 플랜 | Basic / Basic(해지 예약) / 이용 종료. 결제 방법 "App Store 결제" 표시 |
| 날짜 | 다음 갱신 예정 "M월 D일"(`current_period_end`의 KST 날짜). 해지 예약 상태면 "M월 D일 HH:MM까지 이용 가능" |
| 결제 수단 | 카드 정보 없음. "App Store 결제" |
| 결제내역 | 서버가 검증·저장한 Apple 거래(`apple_transactions`): 구매·갱신 일시, 이용 기간, 금액(거래 정보에 있을 때), 상태(완료/환불). 영수증은 "Apple 구매 내역에서 확인할 수 있어요" 안내 |
| 카드 변경 | 표시하지 않는다. 대신 "결제 수단은 App Store에서 바꿀 수 있어요" 안내 |
| 구독 해지·해지 취소 | iOS 앱: "App Store에서 구독 관리" 버튼(시스템 구독 관리 화면 열기). 웹: 같은 문구와 iPad 설정 경로 안내(설정 > Apple 계정 > 구독). `POST /api/billing/cancel`·`cancel/undo`는 쓰지 않는다 |
| 환불 | "환불은 Apple에 요청할 수 있어요" 안내. iOS 앱은 StoreKit 환불 요청 화면을 열 수 있다 |
| 보호자 동의 | 토스 구독자와 같다 |

- 결제 경로는 채널마다 하나다. 웹에는 토스 구독 신청만, iOS 앱에는 Apple 구매만 보여준다. 이미 다른 결제사로 구독 중이면 구독 신청 버튼을 보여주지 않고 "웹에서 결제한 구독이 이용 중이에요" / "App Store에서 결제한 구독이 이용 중이에요"를 보여준다(서버 판정은 §6A.3).
- iOS 앱 안에서 토스 구독자에게 보여주는 내용(상태만 보여줄지, 웹 관리 안내를 넣을지)은 App Store 심사 지침과 관련돼 Q25에서 정한다. 기본안은 상태와 날짜만 보여주고 외부 결제 링크·버튼은 넣지 않는다.



### 4.5 만 19세 미만 학생의 결제 — 학생 결제 + 보호자(법정대리인) 동의 (Q11 결정, 2026-10-28)

**결정:** 결제는 학생 계정에서 학생이 진행하고, 만 19세 미만이면 결제 전에 보호자가 결제 조건에 동의해야 한다. 약관 제6조(`apps/web/public/terms.html:62`)의 "만 19세 미만은 법정대리인의 명시적인 동의" 약속을 이행하는 절차다.

**흐름**

| 단계 | 학생 화면 | 보호자 화면 | 서버 |
|---|---|---|---|
| 1. 연령 확인 | 구독 시작 시 "만 19세 이상이에요 / 만 19세 미만이에요" 중 하나를 고른다(미리 선택 없음) | — | 자기 신고 값과 시각 저장. 19세 이상이면 §4.2로 바로 이동 |
| 2. 보호자 정보 입력 | 보호자 이름, 관계(부·모·그 밖의 법정대리인), 보호자 연락처(이메일, Q19) 입력 | — | `guardian_consents` 행 생성(`pending`), 1회용 토큰 발급(해시만 저장), 동의 요청 발송 |
| 3. 대기 | "보호자 동의를 기다리고 있어요" + 다시 보내기·정보 수정 | — | 토큰 유효 기간 7일 |
| 4. 보호자 동의 | — | 링크를 열면 결제 조건을 본다: 서비스명, 학생 닉네임과 마스킹 이메일, 플랜·월 27,000원·매월 자동결제(결제 방법: 카드 또는 App Store), 해지 방법, 환불 기준, 미성년자 계약 안내. 보호자 이름 확인 후 "동의합니다" / "동의하지 않습니다" | 결과·시각·IP·UA·보여준 조건(금액·주기·약관 버전) 저장. 토큰 폐기 |
| 5. 결제 | 동의가 확인되면 §4.2 구독 신청 화면 → 카드 등록·결제 | 동의 완료 안내 | 결제 시 `subscription_consents.guardian_consent_id`로 연결 |

**규칙**
- 보호자 동의는 **플랜·가격·주기 단위**로 유효하다. 가격이나 주기가 바뀌면 다시 동의를 받는다. 같은 조건이면 해지 후 재구독할 때 다시 받지 않는다. App Store 가격이 27,000원과 다르면(Q23) Apple 구매용 동의는 App Store 가격을 보여주고 따로 받는다.
- **Apple 구매에도 같은 절차를 적용한다(2026-11-23).** iOS 앱은 StoreKit 구매 버튼을 보여주기 전에 서버의 구매 자격 확인(§6A.3)을 거치고, 서버는 웹과 같은 기준으로 보호자 동의를 확인한다. Apple의 가족 공유·구매 요청·스크린 타임 같은 보호자 기능이 이 절차를 대신하거나 바꾸는지는 법률 검토로 정한다(Q24).
- 카드는 학생 본인 카드와 보호자 카드 모두 쓸 수 있다. 카드 명의자 확인은 하지 않는다(토스 카드 등록창의 카드사 인증에 맡긴다).
- 보호자가 "동의하지 않습니다"를 고르거나 링크가 만료되면 학생은 결제할 수 없고 무료 이용 종료 후 `expired` 상태가 된다. 학생은 동의를 다시 요청할 수 있다.
- 보호자는 동의 완료 안내에 있는 링크로 언제든 동의를 철회할 수 있다. 철회하면 구독을 해지 예약(`cancel_scheduled`)으로 바꾸고, 이미 결제한 기간은 끝까지 이용한다.
- Apple 구독은 수풀잉 서버가 해지하거나 다음 결제를 멈출 수 없다. 철회하면 철회를 기록하고, 보호자 철회 완료 화면과 학생 화면에 App Store 구독 해지 방법을 안내한다. 철회 뒤에도 Apple 갱신이 일어나면 운영 알림을 보내고 Apple 환불 요청 방법을 안내한다. 이 처리의 적정성은 Q24에서 법률 검토를 받는다.
- App Store에서 결제한 만 19세 미만 사용자도 웹에서 보호자 동의를 요청할 수 있다(기기 설정 재구독 등으로 동의 없이 구독된 경우의 사후 동의).
- 보호자 동의를 받고 맺은 계약은 미성년자라는 이유로 취소할 수 없다는 점(민법 제5조)을 보호자 동의 화면에 안내한다. 동의 없이 결제가 이뤄지는 경로가 없어야 한다.
- 19세 이상 자기 신고가 사실과 다를 수 있다. 신고 값과 시각을 남기고, 보호자가 미동의 결제를 알려오면 환불 정책(Q2)에 따라 처리한다.
- 보호자 연락처는 동의 요청·동의 기록·철회 안내에만 쓴다. 마케팅이나 다른 안내에 쓰지 않는다.
- 보호자 동의 화면은 로그인 없이 토큰으로 연다. 토큰은 추측할 수 없는 값(128비트 이상)으로 만들고, URL 경로에 넣되 보호자·학생 개인정보는 URL에 넣지 않는다.

---

## 5. 결제·구독 정책

### 5.1 처리 규칙

> §5.1~§5.3의 결제일·갱신 시각·실패 유예·재시도·해지 규칙은 **토스(웹) 구독**에만 적용한다. Apple 구독은 결제일·갱신·결제 재시도·유예를 Apple이 정하며, 상태 반영은 §6A.4를 따른다.

| 항목 | 규칙 |
|---|---|
| 첫 결제 | 체험 종료 후 사용자가 구독을 시작한 시점에 즉시 27,000원 |
| 체험 중 구독 | 허용(Q1 결정, 2026-11-29 — §11). 체험·무료 운영 중에도 구독을 시작할 수 있고 즉시 결제하며, 남은 무료 기간은 사라진다. 이 점을 결제 전에 고지한다 |
| 다음 결제 | 첫 결제일 기준 매월 같은 날짜(결제일). 결제일 03:00 KST에 시도하고, 이용 기간은 결제일 다음 날 00:00에 끝난다. 즉 **이용 기간이 끝나기 하루 전에 결제를 시도한다** (Q13 결정, §5.2) |
| 월말 결제 | 해당 날짜가 없는 달은 말일에 결제하고, 그다음 달은 원래 기준일로 복원 |
| 늦게 구독 시작 | 체험 종료 후 지난 기간은 청구하지 않는다. 구독 시작일이 새 기준일이 된다 |
| 구독 해지 | 즉시 다음 자동결제를 중단(해지 예약). 이미 결제한 이용 기간 끝까지 사용. 화면 안내는 "결제일 전날까지 해지하면 다음 결제가 진행되지 않아요". 서버는 결제 시도 직전까지 해지를 반영한다(§6.3) |
| 환불 | 해지와 별도로 처리. 확정된 환불 정책에 따라 결제 취소 및 권한 조정 **[Q2]** |
| 첫 결제 실패 | Basic을 활성화하지 않고 재시도 안내 |
| 갱신 결제 실패 | `past_due`로 바꾸고 결제일 당일(이용 기간 끝, 결제일 다음 날 00:00)까지는 Basic을 유지한다. 실패 즉시 화면에 카드 확인·변경 안내. 기간이 끝나면 새 AI 요청 제한, 기존 기록 유지 |
| 결제 재시도 | 초기에는 사용자가 직접 재시도. **기간이 끝나기 전(`past_due`)에 성공**하면 원래 기간에 이어서 다음 기간을 시작하고 기준일은 그대로 둔다. **기간이 끝난 뒤(`expired`)에 성공**하면 성공 시점부터 새 이용 기간을 시작하고 기준일을 성공일로 바꾼다 |
| 응답 유실 | 실패로 단정해 다시 청구하지 않는다. 주문번호로 결제 상태를 먼저 조회한다 (6.5) |

### 5.2 다음 결제일 계산

```
anchor_day = 첫 결제일(KST)의 day
next_billing_date(year, month) = min(anchor_day, 해당 월의 말일)
```

| 첫 결제일 | 이후 결제일 |
|---|---|
| 1월 15일 | 2/15 → 3/15 → 4/15 |
| 1월 31일 | 2/28 (윤년 2/29) → 3/31 → 4/30 → 5/31 |
| 3월 30일 | 4/30 → 5/30 → 6/30 |

**이용 기간과 결제 시도 시각 (Q4·Q9·Q13 결정, 2026-10-28: 하루 전 시도)**

```
결제일 D          = min(anchor_day, 해당 월의 말일)          (KST 날짜)
period_end        = (다음 결제일 D' + 1일) 00:00 KST          = 결제일 D'이 끝나는 시각
next_billing_at   = period_end - 1일 = D' 00:00 KST          (이 시각부터 결제 대상)
결제 시도         = D' 03:00 KST 정기 작업                     (기간 종료 21시간 전)
첫 이용 기간      = [첫 결제 시각, period_end)
갱신 이용 기간    = [직전 period_end, 다음 period_end)         (기간 사이에 빈틈 없음)
```

| 첫 결제 | 첫 이용 기간 | 갱신 시도 | 갱신 이용 기간 |
|---|---|---|---|
| 1/15 14:00 | 1/15 14:00 ~ 2/16 00:00 | 2/15 03:00 | 2/16 00:00 ~ 3/16 00:00 |
| 1/31 09:00 | 1/31 09:00 ~ 3/1 00:00 | 2/28 03:00 | 3/1 00:00 ~ 4/1 00:00 (다음 시도 3/31 03:00) |

- 화면의 "다음 결제일"과 해지 예약의 "M월 D일까지 이용 가능"은 모두 결제일 D'이다(같은 날짜). 예: 1/15 구독 → "다음 결제일 2월 15일", 해지하면 "2월 15일까지 이용 가능".
- 첫 이용 기간은 한 달보다 결제 당일의 남은 시간만큼 길다. 추가 청구는 없다.
- 결제일 03:00 시도가 실패하면 `past_due`로 두고, 그날 24:00(`period_end`)까지 Basic을 유지한다. 이 시간이 갱신 실패 유예 기간이다(별도 유예 일수는 두지 않는다).
- 정기 작업이 03:00에 돌지 못한 경우에도 `next_billing_at <= now` 조건으로 같은 날 다음 실행에서 처리한다. 결제일이 끝날 때까지 처리되지 않으면 운영 알림을 보낸다.
- 갱신 결제 실패로 만료된 뒤 사용자가 직접 재결제하면 `anchor_day`를 재결제일로 다시 정한다.

### 5.3 구독 상태 전이

```
            카드 등록 + 첫 결제 요청
 (없음) ──────────────────────────▶ incomplete
                                       │ 첫 결제 승인
                                       ▼
   ┌──────────── 갱신 승인 ────────── active ◀──── 해지 취소 ────┐
   │                                   │  │                      │
   └──────────────────────────────────▶│  └── 해지 요청 ──▶ cancel_scheduled
                                       │                         │ period_end 도달
                         갱신 결제 실패 ▼                         ▼
                                   past_due ── period_end 도달 ─▶ expired
                                       │                         ▲
                                       └── 재결제 성공 ─▶ active  │
                                  incomplete ─ 결제 미완료 방치 ──┘ (권한 없음 상태 유지)
```

| 상태 | 의미 | Basic 권한 |
|---|---|---|
| `incomplete` | 카드 등록·첫 결제 진행 중이거나 첫 결제 실패 | 없음 |
| `active` | 결제된 이용 기간 안, 다음 결제 예정 | 있음 |
| `cancel_scheduled` | 해지 예약. 다음 결제 없음 | 기간 끝까지 있음 |
| `past_due` | 갱신 결제 실패(결제일 03:00). 결제일 24:00(`period_end`)까지 이용 가능 | 기간 끝까지 |
| `expired` | 이용 기간 종료, 결제 없음 | 없음 |
| `refunded` | 환불로 권한 회수 | 없음 |

- Apple 구독도 같은 상태값을 쓴다. 다만 전이는 서버 작업이 아니라 Apple 거래·알림 검증 결과로 일어난다(§6A.4).

---

## 6. 토스페이먼츠 빌링 연동

> 자동결제(빌링)는 토스페이먼츠 **추가 검토·계약**이 필요하다. 오픈 무료 운영 기간에 계약과 테스트를 병행한다. 계약 전에도 테스트 키로 개발할 수 있다. 아래 API 경로·필드명은 구현 시 토스페이먼츠 개발자센터 최신 문서로 다시 확인한다.

### 6.1 처리 순서 (첫 구독)

```
브라우저                    수풀잉 서버                         토스페이먼츠
   │ 1. 구독 신청 화면 요청      │                                   │
   │──────────────────────────▶│ 가격·다음 결제일 계산(plans)        │
   │◀──────────────────────────│                                   │
   │ 2. 동의 + "카드 등록·결제"   │                                   │
   │──────────────────────────▶│ consent 저장, customerKey 조회/생성 │
   │◀── customerKey, success/fail URL ─│                            │
   │ 3. requestBillingAuth(카드 등록창) ───────────────────────────▶│
   │◀────────────── successUrl?authKey=...&customerKey=... ─────────│
   │ 4. authKey, customerKey 전달 │                                   │
   │──────────────────────────▶│ customerKey가 로그인 사용자 것인지 검증│
   │                           │ 5. 빌링키 발급 요청 ───────────────▶│
   │                           │◀──────── billingKey, 카드 정보 ─────│
   │                           │ 빌링키 암호화 저장                   │
   │                           │ 6. payment_order 생성(orderId)      │
   │                           │ 7. 빌링 결제 요청(27,000원) ────────▶│
   │                           │◀──────────── 승인 결과 ─────────────│
   │                           │ 8. 트랜잭션: attempt/order/subscription│
   │◀── 결과(성공/실패 사유) ────│     /이용 기간 저장                  │
```

| 단계 | API (확인 필요) | 비고 |
|---|---|---|
| 카드 등록창 | SDK v2 `payment.requestBillingAuth` (method: 카드, `customerKey` 필요) | successUrl / failUrl은 서버가 정한 고정 경로 |
| 빌링키 발급 | `POST /v1/billing/authorizations/issue` `{ authKey, customerKey }` | 시크릿 키 Basic 인증, 서버에서만 호출 |
| 빌링 결제 | `POST /v1/billing/{billingKey}` `{ customerKey, amount, orderId, orderName }` | `Idempotency-Key` 헤더에 `orderId` 기반 값 사용(최대 300자, 유효 15일(토스 문서 확인)). `orderId`는 6~64자 영문·숫자·`-`·`_` |
| 결제 조회 | `GET /v1/payments/orders/{orderId}` | 응답 유실·대사용 |
| 결제 취소 | `POST /v1/payments/{paymentKey}/cancel` `{ cancelReason, cancelAmount? }` | 환불용. `Idempotency-Key` = 환불 요청 키(토스: 모든 POST 지원, 15일 유효, 같은 키 재요청은 첫 응답 재생, 처리 중이면 409 `IDEMPOTENT_REQUEST_PROCESSING`). 같은 키 재전송 때는 처음 저장한 금액·사유를 그대로 보낸다(같은 키·다른 body 동작은 문서에 없음) |
| 웹훅 | 빌링키 삭제 이벤트 `BILLING_DELETED`(data `billingKey`, `reason`)만 처리한다. 자동결제 승인·취소에는 웹훅이 오지 않는다(토스 문서) — 승인·취소 결과는 API 응답·조회·일일 대조로 확정한다 | 수신 `POST /api/billing/webhook`. **서명 필수**: `HMAC_SHA256(보안 키, 원문 + ":" + transmission-time)`이 `tosspayments-webhook-signature`의 `v1:` 값 중 하나와 같아야 하고, 전송 시각이 5분 넘게 차이 나면 거부. 키 해석(문자열/hex)은 테스트 MID 실수신으로 확정한다. 중복 제거는 `eventId`(없으면 본문 해시). 빌링키는 무작위 IV로 암호화돼 있어 **빌링키 지문**(HMAC, 암호화 키에서 파생)으로 카드를 찾아 `billing_methods.status = 'deleted'`. 구독 상태는 바꾸지 않고(다음 갱신이 카드 없음 → past_due) 사용 중 카드였으면 운영 알림과 구독 화면 안내(문구는 §4 화면 결정). 그 밖의 이벤트는 저장만 한다. 수신 후 10초 안 200(토스는 실패 시 7회 재전송) |

### 6.2 customerKey
- 서버가 사용자별로 **무작위 값(UUID v4)**을 만든다. 이메일·전화번호·user_id를 그대로 쓰지 않는다. Apple `appAccountToken`이 UUID 형식만 받으므로 UUID v4로 고정한다(2026-11-23).
- 사용자당 1개를 `profiles.customer_key`에 보관하고 카드 변경 시에도 재사용한다.
- successUrl로 돌아온 `customerKey`가 로그인 사용자의 값과 다르면 즉시 거부하고 로그를 남긴다.
- **Apple `appAccountToken`도 이 값을 그대로 쓴다(2026-11-23 결정).** 이유: 두 값 모두 "서버가 만든, 개인정보가 아닌, 사용자당 하나인 무작위 값으로 외부 결제를 우리 사용자에 되돌려 연결한다"는 같은 역할이다. 하나로 두면 컬럼·고유 제약·검증 코드가 하나로 끝나고, 이미 본인에게 보이는 값이라 새로 노출되는 정보도 없다. 토스와 Apple은 서로의 값을 보지 못하므로 같은 값을 써도 두 결제사 사이에 연결되는 정보는 없다. 토스 결제를 한 적 없는 사용자도 Apple 구매 전에 서버가 이 값을 만든다.

### 6.3 정기 결제 스케줄
- **토스페이먼츠는 매월 결제 일정을 관리하지 않는다.** 수풀잉 서버가 스케줄을 관리하고 빌링 API를 호출한다.
- 정기 작업(cron): 매일 KST 03:00(UTC 18:00) 실행. 대상은 `provider = 'toss' AND status = 'active' AND next_billing_at <= now AND now < current_period_end`인 구독(Apple 구독은 대상이 아니다, §6A). `next_billing_at = current_period_end - 1일`이므로 결제일 당일에 시도한다(§5.2). 실행 환경은 Q14 결정(2026-11-28)에 따라 Render Cron Job이 10분마다 `POST /internal/billing/tick`을 호출하고 Supabase pg_cron을 보조로 둔다. 결제일 03:00 이후의 tick에서만 청구한다.
- 결제 성공: 새 `payment_order`의 기간을 `[current_period_end, 다음 period_end)`로 저장하고, 구독의 `current_period_*`와 `next_billing_at`을 다음 기간으로 옮긴다.
- 결제 실패: 구독을 `past_due`로 바꾸고 `next_billing_at`은 그대로 둔다(같은 기간을 다시 자동 청구하지 않는다. 재시도는 사용자가 직접 한다).
- 구독마다:
  1. 행 잠금(`SELECT ... FOR UPDATE SKIP LOCKED`) 또는 advisory lock 획득
  2. 해지 예약 여부 재확인 (해지와 청구가 동시에 실행될 때를 대비)
  3. 다음 이용 기간에 대한 `payment_order`를 `(subscription_id, period_start)` 고유 제약으로 생성. 이미 있으면 재사용(새로 만들지 않음)
  4. 결제 요청 → 결과 반영
- 작업이 중간에 죽어도 다시 실행하면 같은 주문을 이어서 처리한다(멱등).

### 6.4 카드 정보 보안
- 카드번호·유효기간·CVC는 수풀잉 서버·DB·로그에 **들어오지 않는다.** 토스 등록창에서만 입력한다.
- 빌링키는 서버 전용 저장소에 **암호화**해 저장(애플리케이션 레벨 AES-GCM 또는 Supabase Vault). 키는 환경변수/시크릿 매니저로 관리.
- 빌링키·시크릿 키는 브라우저 응답, 클라이언트 로그, 에러 리포팅 도구에 절대 실리지 않게 한다(로그 마스킹).
- 화면에는 카드사명과 마스킹 번호만 보여준다.

### 6.5 응답 유실·장애 복구

| 상황 | 처리 |
|---|---|
| 결제 요청 후 타임아웃·네트워크 끊김 | attempt를 `unknown`으로 기록 → `orderId`로 결제 조회 → `DONE`이면 성공 처리, 결제 없음이면 실패 처리. **조회 전에는 재청구 금지** |
| 토스 승인 후 DB 저장 실패 | 대사(reconciliation) 작업이 `pending`/`unknown` 주문을 조회해 상태를 맞춘다 |
| 사용자가 결제 버튼 연타 | 버튼 비활성 + 서버에서 사용자별 진행 중 주문이 있으면 그 주문을 반환(새 주문 생성 안 함) |
| 브라우저가 successUrl로 두 번 돌아옴 | `authKey` 처리 결과를 저장해 두고 두 번째 요청은 같은 결과 반환 |
| 웹훅과 동기 응답이 동시에 도착 | 주문 상태 전이를 조건부 UPDATE(`WHERE status = 'pending'`)로 처리해 한 번만 반영 |
| 환불(취소) 요청 후 응답 유실·5xx·409·429 | 환불을 `unknown`으로 두고 **같은 Idempotency-Key로 처음 저장한 금액·사유를 다시 보낸다**(생성 2분 뒤부터, 결과를 못 받으면 10분 → 30분 → 2시간 → 6시간 → 24시간 간격). 4xx 확정 거절이면 먼저 조회(이미 취소면 완료, 아니면 실패). 같은 5xx가 3회 이어지면 조회해서 취소가 없으면 실패 + 운영 알림(이 경우에만 새 키로 재요청). 생성 14일 뒤(멱등키 유효 15일 안)에는 다시 보내지 않고 조회만 해서 반영이 없으면 실패 + 운영 알림. 진행 중 환불은 주문별 잠금이라 같은 주문의 새 환불은 거절한다 |
| 토스 쪽 취소가 우리 기록보다 많음(콘솔 취소·늦게 반영된 요청) | 일일 대조가 토스 취소 합계와 주문 취소액을 비교해 **주문만** 맞춘다(구독·권한은 바꾸지 않음, 운영 알림). 같은 금액의 실패 처리된 환불이 있으면 그 기록을 완료로 맞춘다 |

- 대사 작업: 10분마다 `pending`/`unknown` 상태로 5분 이상 지난 주문을 조회하고 미확정 환불을 위 규칙으로 다시 보낸다.
- 일일 전체 대조: KST 04:30 이후 하루 1회, 전일 KST 하루(밀렸으면 최대 7일)를 본다. 토스 거래 조회(`GET /v1/transactions`)는 **대상 찾기**에만 쓰고 판정은 개별 결제 조회(`GET /v1/payments/orders/{orderId}`)로 한다. 판정: 토스에만 있는 주문·DB만 결제된 주문·금액 불일치·취소액 불일치·환불 장부 불일치는 운영 알림, DB 미반영 승인은 기존 복구, 토스 쪽 추가 취소는 주문 반영. 결과는 매일 보고서로 남긴다(불일치 0건도 기록). 시간 예산을 넘기거나 토스가 429를 주면 30분 뒤 이어서 한다.

---

## 6A. Apple 인앱결제 연동 (BILL-13, 2026-11-23 추가)

> iPad/iOS 앱은 기존 웹앱을 Capacitor로 감싸 App Store로 배포한다. 앱 자체(래핑, StoreKit 구매 화면, 심사)는 별도 트랙이다. 이 절은 **서버 측 연동**과 앱이 지켜야 할 결제 규칙만 정한다. 아래 API 이름·필드명은 구현 시 Apple 개발자 문서(StoreKit 2, App Store Server API, App Store Server Notifications V2) 최신판으로 다시 확인한다.

### 6A.1 원칙
- iOS 앱의 결제 경로는 Apple 인앱결제(자동 갱신 구독) 하나다. iOS 앱에는 토스 결제를 넣지 않는다. 웹에는 Apple 결제를 넣지 않는다.
- 이용 권한은 `getEntitlement` 하나로 판정한다(§3.4). Apple 구독도 `subscriptions` 행 하나로 저장한다.
- 앱이 보낸 거래와 Apple이 보낸 알림은 **신호로만 쓴다.** 서명(JWS)을 검증하고, App Store Server API로 다시 조회한 결과만 반영한다(토스 웹훅과 같은 원칙, §8).
- 결제일·갱신·결제 재시도·유예 기간은 Apple이 관리한다. §5.2의 기준일 계산과 03:00 정기 결제 작업은 Apple 구독에 쓰지 않는다. `current_period_end`는 Apple 거래의 `expiresDate`(유예 중이면 유예 종료 시각)다.
- 해지·결제 수단 변경·환불은 사용자가 Apple에서 한다. 수풀잉은 결과 알림을 받아 상태만 맞춘다.
- App Store 소개 혜택(무료 체험)은 설정하지 않는다. 무료 체험은 서버의 7일 체험(§3.2)만 쓴다. 가족 공유도 켜지 않는다.
- Apple 결제 개시는 iOS 앱이 App Store 승인을 받는 시점이며, 웹 유료 시작(12/30)과 묶지 않는다. 그 전에는 `billing_settings.apple_iap_enabled = false`로 Apple 구매 자격 확인을 막는다.
- 약관 v1.2·개정 처리방침 시행 전에는 Apple 구매 자격 확인도 막는다(BILL-12).
- 예외(App 심사): 서버 설정 `APPLE_SANDBOX_ALLOWED_USER_IDS`에 등록한 계정(심사·데모 계정)은 위 두 조건(`apple_iap_enabled`, 약관 시행일)을 건너뛰고 구매 자격 확인을 받는다.
  약관·환불 정책 버전 값은 있어야 하며, 이 계정도 **Sandbox 거래에만** 이용 권한이 생긴다(Q26). 허용 목록 밖 계정의 Sandbox 거래는 저장만 하고 권한을 주지 않는다.
  `apple_iap_enabled`는 구매 자격 확인에만 쓰고, 이미 Apple이 청구한 거래의 반영·알림 처리는 서버 스위치(`APPLE_IAP_SERVER_ENABLED`)만 본다.

### 6A.2 처리 순서 (첫 구매)

```
iOS 앱                        수풀잉 서버                            Apple
  │ 1. 구매 자격 확인            │                                     │
  │───────────────────────────▶│ 약관 시행·apple_iap_enabled·다른 결제사  │
  │                            │ 구독·연령 신고·보호자 동의 확인(§6A.3)   │
  │◀── productId, appAccountToken(= customer_key) ─│                  │
  │ 2. 결제 전 고지·동의 → 동의 저장(provider = apple) ─▶│               │
  │ 3. Product.purchase(appAccountToken) ──────────────────────────────▶│
  │◀──────────────────────────── 서명 거래(JWS) ─────────────────────────│
  │ 4. 서명 거래 전달 ──────────▶│ JWS 검증(인증서 체인·bundleId·환경)     │
  │                            │ appAccountToken = 로그인 사용자 확인    │
  │                            │ 5. 거래·구독 상태 조회 ────────────────▶│
  │                            │◀─────── 검증된 거래·구독 상태 ──────────│
  │                            │ 6. 트랜잭션: apple_transactions,        │
  │                            │    subscriptions(provider = apple) 저장 │
  │◀── 결과(Basic 시작/실패 사유) ─│                                     │
  │ 7. 서버 확인 후 transaction.finish()                                │
```

- 결제 전 고지: 앱은 StoreKit 상품 정보로 실제 App Store 가격(`displayPrice`), 매월 자동 갱신, "갱신·해지는 App Store 구독 관리에서 할 수 있어요", "환불은 Apple에 요청해요", 이용약관·처리방침 링크를 보여준다. 동의 체크 규칙은 §4.2와 같다. 서버는 `subscription_consents`에 `provider = 'apple'`, 보여준 가격·주기를 저장한다.
- 앱은 서버가 거래를 확인한 뒤에만 `finish()`한다. 확인 전에 앱이 꺼지면 다음 실행 때 `Transaction.updates`로 다시 받은 거래를 같은 API로 보낸다. 서버는 `transactionId`로 멱등 처리한다.
- 구매 복원(다른 기기, 앱 재설치)도 같은 `POST /api/billing/apple/transactions`로 처리한다.

### 6A.3 서버 검증 규칙
- 서명 거래·알림은 Apple 루트 인증서까지 인증서 체인을 검증하고, `bundleId`가 수풀잉 앱과 같은지, `productId`가 `plans.apple_product_id`인지 확인한다.
- 거래의 `appAccountToken`이 요청한 로그인 사용자의 `customer_key`와 다르면 거부한다(`409 apple_transaction_owned_by_other_user`).
- 사용자 연결은 `originalTransactionId` 기준으로 한 번 정해지면 바뀌지 않는다. 같은 Apple 계정의 구독을 다른 수풀잉 계정이 복원해도 다른 계정에 붙이지 않는다.
- 검증 후 App Store Server API(거래 정보 조회, 구독 상태 조회)로 다시 확인하고 그 결과를 저장한다. 요청 본문의 만료 시각·상태는 쓰지 않는다.
- **결제사 간 중복 방지:** 사용자당 진행 중 구독(`incomplete`·`active`·`cancel_scheduled`·`past_due`)은 결제사를 통틀어 1개다(§7.1 부분 고유 인덱스). 토스 구독이 진행 중인 사용자가 Apple 구매 자격을 확인하면 `409 subscription_exists_other_provider`, 반대로 Apple 구독이 진행 중인 사용자가 토스 구독 신청(`checkout/start`·`checkout/confirm`·`retry`)을 하면 같은 오류를 준다. 앱·웹은 이 오류를 받으면 구매 버튼 대신 다른 결제사 구독 안내를 보여준다(§4.4).
- 구매 자격 확인 뒤에도 Apple에서 결제가 일어날 수 있다(예: 기기 설정의 만료된 구독에서 재구독). 이미 Apple이 청구한 거래가 들어오면 다음과 같이 처리한다.
  - 다른 결제사 구독이 진행 중이면 Apple 거래를 저장하고 운영 알림을 보낸다. 권한은 하나만 판정되므로 이중 혜택은 없다. 사용자에게 한쪽 해지와 Apple 환불 요청 방법을 안내한다.
  - 만 19세 미만인데 보호자 동의가 없으면 거래를 저장하고 Basic을 주되, 학생 화면에 보호자 동의 요청을 띄우고 운영 알림을 보낸다. 보호자가 동의하지 않으면 Apple 환불 요청 방법을 안내한다. 이 기본안은 Q24에서 법률 검토를 받는다.
- 운영 서버에 샌드박스 거래가 오면(App Store 심사, TestFlight) 지정한 심사·테스트 계정에만 권한을 준다(기본안, Q26). 샌드박스 거래는 `apple_environment = 'Sandbox'`로 저장하고 매출·지표에서 뺀다.
- App Store Server API 키(.p8), Key ID, Issuer ID, Bundle ID는 서버 환경변수/시크릿으로만 관리한다(§6.4와 같은 수준). Apple 공식 서버 라이브러리 등 새 의존성은 추가 전에 승인을 받는다.

### 6A.4 Apple 상태 → `subscriptions` 반영

알림을 받으면 서명을 검증하고, `notificationUUID`로 중복을 거른 뒤, `originalTransactionId`로 구독 상태를 다시 조회해 아래처럼 반영한다.

| Apple 알림(V2) / 상태 | `status` | `current_period_end` | 비고 |
|---|---|---|---|
| `SUBSCRIBED`(첫 구매·재구독), `DID_RENEW` | 자동 갱신 켬 `active`, 끔 `cancel_scheduled` | 새 `expiresDate` | 거래를 `apple_transactions`에 추가 |
| `DID_RENEW`(`BILLING_RECOVERY`) | `active` | 새 `expiresDate` | 결제 재시도 성공 |
| `DID_CHANGE_RENEWAL_STATUS` 자동 갱신 끔 / 켬 | `cancel_scheduled` / `active` | 그대로 | Apple 설정에서 해지·해지 취소 |
| `DID_FAIL_TO_RENEW`(`GRACE_PERIOD`) | `past_due` | 유예 종료 시각 | 유예 중 Basic 유지. 유예 사용 여부는 Q27 |
| `DID_FAIL_TO_RENEW`(유예 없음, 결제 재시도 중) | `past_due` | 그대로(`expiresDate`가 지나 권한 없음) | 화면에 "App Store 결제 수단을 확인해 주세요" |
| `GRACE_PERIOD_EXPIRED` | `past_due` | 그대로(유예 종료 시각이 지나 권한 없음) | Apple 재시도는 계속될 수 있다 |
| `EXPIRED`(모든 하위 유형) | `expired` | 그대로 | |
| `REFUND`(현재 이용 기간 거래) | `refunded` | 환불 시각(`revocationDate`) | 즉시 권한 회수. 해당 거래 상태를 환불로 기록 |
| `REFUND`(지난 기간 거래) | 변경 없음(다시 조회한 상태 — 보통 Active) | 그대로 | 해당 거래만 환불로 기록(결제내역 "환불"). 현재 기간 권한은 유지 |
| `REFUND_REVERSED` | 다시 조회한 상태 | 다시 조회한 `expiresDate` | 환불 취소 |
| `REVOKE` | `expired` | `revocationDate` | 가족 공유를 쓰지 않으므로 예외 상황. 운영 알림 |
| `PRICE_INCREASE` | 변경 없음 | 그대로 | 기록. 만 19세 미만은 새 가격으로 보호자 재동의 필요(§4.5) |
| `CONSUMPTION_REQUEST`, `TEST`, 그 밖 | 변경 없음 | 그대로 | 기록만. `TEST`는 연결 확인용 |

- `past_due`는 Apple 구독에서 "Apple이 결제를 재시도하는 중"을 뜻한다. 토스와 달리 `period_end`가 지나도 바로 `expired`가 되지 않고 Apple의 `EXPIRED` 알림을 기다린다. 이 동안 진행 중 구독으로 남으므로 토스 구독 신청은 `409 subscription_exists_other_provider`다. 화면은 "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요"를 보여준다.
- 알림 순서가 뒤바뀌어도 결과가 같도록, 알림 본문이 아니라 매번 다시 조회한 최신 상태로 덮어쓴다. 같은 `notificationUUID`는 한 번만 처리한다.
- 표의 "변경" 열은 정상적인 경우의 기대값이다. 다시 조회한 Apple 상태(1 Active·2 Expired·3 Billing Retry·4 Grace·5 Revoked)가 기준이며, 알림 유형과 결과가 다르면 조회 결과를 따르고 운영 알림을 남긴다.
  더 이른 시각에 서명된 조회 결과는 반영하지 않는다(늦게 도착한 오래된 상태로 되돌아가지 않는다).
- 알림 엔드포인트는 서명 검증·저장 후 바로 200을 돌려준다. 처리에 실패해도 저장된 알림을 대사 작업이 다시 처리한다. 서명 검증에 실패하면 상태를 바꾸지 않는다.
- 대사: 하루 1회 진행 중인 Apple 구독 전체의 상태를 다시 조회하고, Apple 알림 이력 조회 API로 놓친 알림을 채운다.
- `POST /api/billing/cancel`·`cancel/undo`·`card/change/*`를 Apple 구독자가 호출하면 `409 managed_by_app_store`를 반환한다(`retry`는 §6A.3의 `subscription_exists_other_provider`).
- 환불 요청은 Apple이 받고 결정한다. Q2 환불 정책과 `POST /admin/billing/refund`는 Apple 구독에 쓰지 않는다.

---

## 7. 데이터 모델 (Supabase / Postgres)

> 모든 결제 관련 테이블은 **서버 전용**이다. 사용자 JWT로는 조회·수정 불가(RLS로 차단, service role만 접근). 사용자 화면은 서버 API가 필요한 필드만 골라 내려준다.

### 7.1 테이블

**billing_settings** (전역 1행)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| open_promo_start_at | timestamptz | 2026-11-02 00:00 KST |
| open_promo_end_at | timestamptz | 2026-12-30 00:00 KST (반열린 구간 끝, 2026-11-23 변경) |
| paid_mode_enabled | boolean | 유료 전환 스위치 |
| trial_days | int | 7 |
| legacy_trial_days | int | 30 (약관 v1.0 가입자 경과 조치) |
| trial_7d_effective_at | timestamptz | 2026-10-29 00:00 KST (약관 v1.1 시행). 이 시각 전 가입자는 30일 |
| apple_iap_enabled | boolean | Apple 구매 자격 확인 스위치. iOS 앱 App Store 승인 전 `false` (§6A.1) |
| updated_at | timestamptz | |

**plans**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | text PK | `basic_monthly` |
| name | text | Basic |
| currency | text | KRW |
| amount | int | 27000 (토스 청구액) |
| apple_product_id | text | App Store Connect 자동 갱신 구독 상품 ID. App Store 가격 등급은 Q23 |
| interval | text | `month` |
| usage_limits | jsonb | Basic 제공량. Q16(2026-11-29) 뒤로 하루 횟수 한도는 없고 분당 요청 제한만 의미가 있다. 1단계 값의 `recognize_daily_soft`는 쓰지 않는다 |
| is_active | boolean | |

**profiles** (기존 테이블 확장 — `supabase/migrations/20260909000000_profiles.sql`)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK FK | 기존. `auth.users.id`와 같은 값(이 문서의 다른 테이블 `user_id`에 대응). 실제 PK 컬럼 이름이 `id`다 |
| trial_ends_at | timestamptz | 기존. 체험 종료 시각 |
| plan | text | 기존(`trial`/`paid`/`expired`). **권한 판정에 쓰지 않는다.** 제거 여부는 Q18 |
| trial_started_at | timestamptz | 신규. 기본 `auth.users.created_at` (Q10) |
| trial_source | text | 신규. `terms_v1_30d` / `signup_7d` |
| customer_key | text UNIQUE | 신규. 토스 customerKey이자 Apple `appAccountToken`(UUID v4, 사용자당 1개, §6.2) |

- 기존 RLS(본인 SELECT만 허용, 쓰기 정책 없음)는 유지한다. 쓰기는 서버(service role)만 한다.

**subscriptions**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| plan_id | text FK | |
| provider | text | `toss` / `apple` (2026-11-23 추가, 기본 `toss`) |
| status | text | 5.3 상태값 |
| billing_anchor_day | int null | 1~31. 토스만. Apple은 null |
| current_period_start | timestamptz | |
| current_period_end | timestamptz | |
| next_billing_at | timestamptz | 토스만. 해지 예약 시 null. Apple은 항상 null(Apple이 갱신) |
| cancel_requested_at | timestamptz | |
| cancel_source | text | `user` / `guardian_revoked` / `card_deleted` / `admin` / `app_store`(App Store에서 자동 갱신 끔) |
| billing_method_id | uuid FK null | 토스만 |
| apple_original_transaction_id | text UNIQUE null | Apple 구독 식별자. 한 번 연결되면 다른 사용자로 바꾸지 않는다 |
| apple_product_id | text null | |
| apple_environment | text null | `Production` / `Sandbox` |
| apple_auto_renew | boolean null | Apple 자동 갱신 상태 |
| apple_synced_signed_at | timestamptz | 반영한 재조회 결과의 서명 시각(이보다 이른 결과는 반영하지 않음) |
| apple_status_code | smallint | App Store 구독 상태 1~5 |
| apple_grace_expires_at | timestamptz | 결제 유예 종료(Q27 켰을 때) |
| apple_last_transaction_id | text | 마지막으로 반영한 거래 |
| attention | text | 운영 확인 표시: `minor_without_guardian`(만 19세 미만, 승인 동의 없이 Apple 구독 — 권한은 주고 안내·알림, §6A.3) / `other_provider_conflict` |
| created_at / updated_at | timestamptz | |
| 제약 | | 사용자당 `status IN ('incomplete','active','cancel_scheduled','past_due')` 구독 1개 (부분 고유 인덱스, **결제사를 통틀어** 1개). `provider = 'apple'`이면 `apple_original_transaction_id` NOT NULL, `provider = 'toss'`이면 `billing_anchor_day` NOT NULL(첫 결제 승인 후) |

- Apple 행은 `apple_original_transaction_id`·`provider`를 바꿀 수 없고, `user_id`는 계정 삭제(null)로만 바뀐다(DB 트리거).

**billing_methods**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| billing_key_encrypted | bytea/text | 암호화된 빌링키 |
| card_company | text | |
| card_number_masked | text | `****1234` |
| card_type | text | 신용/체크 |
| status | text | `active` / `replaced` / `deleted` |
| created_at | timestamptz | |

**payment_orders**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| order_id | text UNIQUE | 토스에 보내는 주문번호 (6~64자 규칙 확인) |
| user_id / subscription_id | uuid FK | |
| kind | text | `initial` / `renewal` / `retry` |
| period_start / period_end | timestamptz | 이 결제로 사는 이용 기간 |
| amount | int | 서버가 plans에서 가져온 금액 |
| status | text | `pending` / `paid` / `failed` / `unknown` / `canceled` / `partial_canceled` |
| paid_at | timestamptz | |
| 제약 | | `UNIQUE (subscription_id, period_start)` — 같은 기간 이중 청구 방지 |

**payment_attempts**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| payment_order_id | uuid FK | |
| idempotency_key | text | |
| payment_key | text | 토스 paymentKey |
| status | text | `requested` / `done` / `failed` / `unknown` |
| error_code / error_message | text | 토스 오류 |
| raw_response | jsonb | 민감정보 제거 후 저장 |
| canceled_amount / cancel_reason | int / text | |
| requested_at / responded_at | timestamptz | |

**subscription_consents**
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| consented_at | timestamptz | |
| terms_version / refund_policy_version | text | |
| shown_amount / shown_interval / shown_next_billing_date | int / text / date | 화면에 보여준 값 |
| ip / user_agent | text | 분쟁 대응용 동의 증빙. 처리방침에 수집 항목으로 고지(§7.3) |
| age_declaration | text | `adult_19_plus` / `minor_under_19` (자기 신고) |
| age_declared_at | timestamptz | |
| guardian_consent_id | uuid FK null | 만 19세 미만이면 필수. `guardian_consents` 참조 |
| provider | text | `toss` / `apple`. 어느 결제 화면에서 동의했는지 |
| shown_display_price | text | Apple: StoreKit `displayPrice`(보여 준 가격 문자열) |
| apple_product_id | text | Apple 동의면 필수 |

**guardian_consents** (신규, §4.5)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK (on delete set null) | 학생 |
| guardian_name | text | 보호자 이름 |
| guardian_relation | text | `father` / `mother` / `legal_guardian` |
| guardian_contact | text | 보호자 연락처(이메일). 애플리케이션 레벨 암호화 |
| token_hash | text UNIQUE | 1회용 동의 링크 토큰의 해시. 원문은 저장하지 않음 |
| token_expires_at | timestamptz | 요청 후 7일 |
| status | text | `pending` / `approved` / `declined` / `expired` / `revoked` |
| shown_plan_id / shown_amount / shown_interval / terms_version | text / int / text / text | 보호자에게 보여준 조건 |
| decided_at / revoked_at | timestamptz | |
| decided_ip / decided_user_agent | text | 동의 증빙 |
| created_at | timestamptz | |
| 제약 | | 학생당 `pending` 1건(부분 고유 인덱스). 같은 조건의 `approved`가 있으면 재사용 |

**apple_subscription_bindings** (신규, 3A, §6A.3)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| original_transaction_id | text PK | Apple `originalTransactionId` |
| user_id | uuid FK(`on delete set null`) | 처음 연결된 사용자. **다른 사용자로 바꿀 수 없다**(DB 트리거). 계정 삭제로 null이 되면 다시 연결하지 않는다 |
| app_account_token | uuid | 연결 시 거래의 값 |
| environment | text | `Production` / `Sandbox`(바꿀 수 없음) |
| bound_via | text | `transaction` / `notification` / `reconcile` |
| bound_at | timestamptz | |

- 결제사 충돌로 구독 행을 만들지 못해도 연결은 남긴다(같은 otid를 다른 계정이 가져가지 못하게).

**apple_transactions** (신규, 2026-11-23, §6A)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| transaction_id | text UNIQUE | Apple `transactionId`. 같은 거래 중복 반영 방지 |
| original_transaction_id | text | Apple `originalTransactionId` |
| user_id / subscription_id | uuid FK | |
| product_id | text | |
| purchase_date / expires_date | timestamptz | 이 거래로 산 이용 기간 |
| price / currency | int / text | 통화 기본 단위 정수(KRW면 원). Apple `price`(1/1000 단위)를 1000으로 나눠 저장. 원래 값은 raw_payload |
| environment | text | `Production` / `Sandbox` |
| revocation_date / revocation_reason | timestamptz / text | 환불·취소 |
| app_account_token | uuid | 거래에 실린 값(`profiles.customer_key`와 대조) |
| raw_payload | jsonb | 검증·디코딩한 거래 정보 |
| status | text | `paid` / `refunded` / `revoked`(가족 공유 철회) |
| signed_date | timestamptz | 이 정보의 Apple 서명 시각. 더 늦게 서명된 정보만 덮어쓴다 |
| transaction_reason / web_order_line_item_id / in_app_ownership_type | text | Apple 거래 정보 |
| entitlement_note | text | 권한에 반영되지 않은 이유: `sandbox_not_allowed` / `other_provider_conflict` / `other_apple_subscription` / `owned_by_other_user` / `unbound`. 반영되면 null |
| created_at | timestamptz | |
| updated_at | timestamptz | |

- 권한에 반영되지 않은 거래도 결제 사실이므로 결제내역에 보인다.

**apple_notifications** (신규, 2026-11-23, §6A.4)
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| notification_uuid | text UNIQUE | 같은 알림 중복 처리 방지 |
| notification_type / subtype | text | |
| original_transaction_id | text | |
| environment | text | |
| signed_date / received_at / processed_at | timestamptz | |
| status | text | `received` / `processing` / `processed` / `failed` / `ignored` |
| attempts / last_error / next_attempt_at / locked_until | int / text / timestamptz / timestamptz | 처리 잠금(TTL)·재시도(10분×2^(n−1), 상한 24시간, 최대 8회) |
| source | text | `webhook` / `history`(알림 이력 대사) / `test` |
| outcome | text | 처리 결과 요약 |
| raw_payload | jsonb | 서명 검증 후 디코딩한 본문 |

- **계정 삭제와 결제 기록 (Q12 결정)**: 결제 테이블(`subscriptions`, `billing_methods`, `payment_orders`, `payment_attempts`, `subscription_consents`, `guardian_consents`, `apple_transactions`)의 `user_id` FK는 `on delete set null`이다. 계정을 삭제하면 학습 기록은 지금처럼 지우고, 결제·동의 기록은 사용자와 연결을 끊은 채 법정 보관 기간(전자상거래법상 대금결제·계약 기록 5년)까지 분리 보관한 뒤 파기한다. 빌링키는 계정 삭제 즉시 토스에서 삭제 요청하고 DB에서도 지운다. Apple 구독은 수풀잉이 해지할 수 없으므로, 진행 중인 Apple 구독이 있으면 계정 삭제 전에 App Store에서 해지하라고 안내한다.

### 7.2 RLS·권한
- `profiles`를 뺀 결제 테이블(`billing_settings`, `plans`, `subscriptions`, `billing_methods`, `payment_orders`, `payment_attempts`, `subscription_consents`, `guardian_consents`, `apple_transactions`, `apple_notifications`, `apple_subscription_bindings`, 그리고 3단계에서 추가한 `billing_checkout_sessions`, `billing_job_leases`, `payment_refunds`, `toss_webhook_events`, `billing_reconcile_reports`)은 `anon`/`authenticated` 역할에 SELECT/INSERT/UPDATE/DELETE 정책을 두지 않는다(=전부 거부).
- 프론트엔드에서 Supabase 클라이언트로 위 테이블을 직접 읽는 코드가 있으면 서버 API로 바꾼다.
- `profiles.plan`은 권한 판정에 쓰지 않는다. 판정은 `getEntitlement`만 한다. `profiles`의 본인 SELECT 정책으로 `customer_key`가 본인에게 보이는 것은 허용한다(빌링키가 아니며 카드 등록창 호출에 쓰는 값).

### 7.3 개인정보처리방침·이용약관 개정 (Q12 결정, 2026-10-28)

**결정:** 결제에 필요한 정보를 수집하도록 개인정보처리방침을 개정하고, **시행 7일 전**에 서비스 화면으로 고지한다(방침 제13조, `privacy.html:140`). 개정 방침이 시행되기 전에는 결제·보호자 동의 정보를 수집하지 않는다.

| 개정 항목 | 내용 |
|---|---|
| 수집 항목 추가 | 결제 기록(주문번호, 결제 금액·일시, 결제 상태, 카드사, 마스킹된 카드번호, 결제대행사 거래번호), 자동결제 고객 식별값(customerKey, Apple 구매의 appAccountToken과 같은 값), Apple 인앱결제 기록(Apple 거래 식별값 originalTransactionId·transactionId, 상품 ID, 구매·만료·환불 일시, 결제 환경, 결제 금액), 정기결제 동의 기록(동의 일시, 약관 버전, 고지 금액·주기, IP, 브라우저 정보), 연령 자기 신고(만 19세 이상/미만), 보호자 동의 기록(보호자 이름·관계·연락처, 동의 일시·결과, IP, 브라우저 정보) |
| 수집하지 않는 항목 | 카드번호 전체, 유효기간, CVC, 카드 비밀번호(결제대행사 결제창에서만 입력), Apple 계정 정보와 App Store 결제 수단 |
| 이용 목적 | 요금 결제·정기결제, 결제 분쟁 대응, 만 19세 미만 이용자의 법정대리인 동의 확인 |
| 처리 위탁·제공 | 토스페이먼츠(웹 결제 처리, 자동결제 빌링키 관리), Apple(iOS 앱 인앱결제 처리 — 이용자가 Apple 계정으로 직접 결제하고 수풀잉은 Apple에서 거래 식별값·구독 상태를 받는다. 위탁인지 제3자 제공인지 표기 방식은 법률 검토), 보호자 동의 메일 발송 업체(Q19 결정 후 기재) |
| 보관 기간 | 대금결제·계약 기록 5년(전자상거래법), 그 밖의 결제 관련 정보는 목적 달성 후 파기. 탈퇴 시 학습 기록은 즉시 삭제하고 결제 기록은 분리 보관 |
| 기존 문구 교체 | `privacy.html:61`("결제 승인 결과와 거래 번호만 보관")을 위 내용으로 바꾼다 |

- L0 AUTH-4(수집 최소화)에 결제·보호자 동의 기록을 예외로 추가한다(L0와 같은 커밋).
- **이용약관은 두 번 개정한다.**
  1. **v1.1 (완료, 2026-10-29 시행):** 무료 체험 7일, 무료 운영 기간, 무료 이용 종료 후 안내. v1.0 가입자 경과 조치(30일 유지)를 부칙에 둬서 기존 이용자에게 불리한 변경이 없게 했다.
  2. **v1.2 (유료 조항):** 요금(월 27,000원), 정기결제, 해지, 청약철회·환불 기준(Q2), 만 19세 미만 법정대리인 동의 절차, **App Store 결제 조항**(iOS 앱 결제는 Apple이 처리하고 갱신·해지·환불은 Apple 정책과 App Store 구독 관리를 따른다는 점). Apple 결제는 12/30 뒤에 열리지만, 나중에 약관을 다시 고치지 않도록 v1.2와 이번 처리방침 개정에 미리 넣는다. 구독은 이용자가 직접 신청할 때만 성립하고 자동으로 청구되지 않으므로, 기본안은 **시행 7일 전 고지**다. 불리한 변경(30일 전)에 해당하는지 법률 검토를 받는다(Q21).
- 처리방침 개정과 약관 v1.2는 같은 날 고지하고 같은 날 시행한다.
- 처리방침 제13조는 "이용자 권리에 중요한 변경은 30일 전"이라고도 정한다. 보호자 연락처 같은 새 항목 추가가 여기에 해당하는지도 함께 검토한다(Q21). 30일이 필요하다고 판단되면 고지일을 앞당기거나 시작일을 늦춘다.

---

## 8. 서버 API (Express)

| 메서드·경로 | 설명 | 인증 |
|---|---|---|
| `GET /api/billing/status` | 현재 상태, 무료 이용 종료일, 남은 일수, `checkoutAvailable`. 카드·다음 결제일 등 구독 관리 정보는 아래 `GET /api/billing/subscription`이 준다 | 사용자 |
| `GET /api/billing/subscription` | 구독 관리 화면(8A/8B/8D) 데이터: 플랜·금액, 이용 기간 끝, 다음 결제일, 해지 예약·past_due 이용 가능 마지막 날, 카드 표시 정보(마스킹)·상태, 보호자 동의 요약, 화면이 쓸 `actions`(해지·해지 취소·카드 변경·재결제·App Store 관리), 서버 안내 문구, 최근 결제 1건. 모든 날짜는 서버가 KST로 계산한다 | 사용자 |
| `GET /api/billing/checkout-preview` | 오늘 결제금액, 매월 금액, 다음 결제일, 약관 버전 | 사용자 |
| `POST /api/billing/checkout/start` | 동의 저장, customerKey 반환, success/fail URL 반환 | 사용자 |
| `POST /api/billing/checkout/confirm` | authKey·customerKey 검증 → 빌링키 발급 → 첫 결제 | 사용자 |
| `POST /api/billing/retry` | 첫 결제 실패(incomplete)·갱신 실패(past_due) 후 재결제. past_due는 기간 안에서만, **원래 기간에 이어서(기준일 유지)** 결제한다. 기간이 끝났으면 `409 period_ended`(새로 구독 신청) | 사용자 |
| `POST /api/billing/card/change/start`·`confirm` | 카드 변경(새 빌링키 발급, 기존 것은 `replaced`). 진행 중 토스 구독의 이용 기간 안에서만. 같은 `authKey` 재방문은 토스를 다시 부르지 않고 저장 결과를 돌려준다 | 사용자 |
| `POST /api/billing/cancel` | 해지 예약(`active`·`past_due`, 이미 예약이면 멱등). 이용 가능 마지막 날과 안내 문구를 반환 | 사용자 |
| `POST /api/billing/cancel/undo` | 해지 예약 취소 (기존 이어풀기 `/problems/:problemId/resume`와 이름이 겹치지 않게 함). 기간 안에서만, 미성년이면 같은 조건의 승인 동의가 있어야 한다(`403 guardian_consent_required`). 결제 시각이 이미 지났으면 즉시 갱신을 1건 시도한다 | 사용자 |
| `GET /api/billing/payments` | 결제내역(커서 페이지네이션 `cursor`·`limit` 1~50, 기본 20). 날짜·이용 기간·금액·상태(완료/실패/취소/환불)·영수증 링크. 진행 중 주문은 제외 | 사용자 |
| `POST /api/billing/webhook` | 토스 웹훅 수신(`BILLING_DELETED`만 처리). 서명 검증 필수 | 공개(토스 서명) |
| `POST /internal/billing/tick` | 정기 작업 일괄 실행(대사 → 만료 스윕 → 갱신). 스케줄러가 10분마다 호출. 작업 잠금(lease)으로 중복 호출이 무해하다 | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `POST /internal/billing/run-renewals` | 정기 결제 작업(`tick`의 갱신 단계만) | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `POST /internal/billing/reconcile` | 대사 작업(`tick`의 대사 단계만) | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `GET /internal/billing/renewal-preview` | 갱신 미리보기(읽기 전용, 기본 72시간·최대 14일). claim과 같은 조건의 예상 결과, 사용자 id는 앞 4자만 | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `GET /internal/billing/reconcile-report` | 일일 전체 대조 보고서 요약(최근 7일 또는 하루) | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `POST /admin/billing/refund` | 환불(결제 취소 + 권한 조정). 금액(없으면 남은 전액)·`entitlementAction`(`revoke_now`\|`keep_until_period_end`)·`idempotencyKey`를 관리자가 정한다. 정책 의존 계산은 Q2 확정 뒤 3-3 | 관리자(`X-Admin-Token` 헤더 **및** 관리자 Supabase JWT `Authorization: Bearer` **및** 사용자 id 허용 목록) |
| `POST /api/billing/age-declaration` | 만 19세 이상/미만 자기 신고 저장 | 사용자 |
| `POST /api/billing/guardian-consents` | 보호자 정보 저장, 동의 요청 발송(재발송 포함) | 사용자 |
| `GET /api/billing/guardian-consents/current` | 학생의 현재 보호자 동의 상태 | 사용자 |
| `GET /api/guardian-consents/:token` | 보호자 동의 화면 데이터(결제 조건, 학생 닉네임·마스킹 이메일) | 토큰 |
| `POST /api/guardian-consents/:token/decision` | 보호자 동의/거절 | 토큰 |
| `POST /api/guardian-consents/:token/revoke` | 보호자 동의 철회 → 구독 해지 예약(Apple 구독은 철회 기록 + App Store 해지 안내, §4.5) | 토큰(철회용, 동의 완료 안내에 포함) |
| `GET /api/billing/apple/purchase-eligibility` | Apple 구매 자격 확인(약관 시행, `apple_iap_enabled`, 다른 결제사 구독, 연령 신고·보호자 동의) 요청: `productId`·`appAccountToken`(= customer_key)·약관 버전 → `productId`, `appAccountToken` 반환 (§6A.3) | 사용자 |
| `POST /api/billing/apple/purchase-start` | 결제 전 동의 저장(`provider = 'apple'`, 보여 준 금액·displayPrice 기록), 자격 다시 확인 | 사용자 |
| `POST /api/billing/apple/transactions` | 서명 거래 검증 → App Store Server API 재조회 → 저장·권한 반영. 첫 구매·미완료 거래·구매 복원 공통, `transactionId` 기준 멱등 | 사용자 |
| `POST /api/billing/apple/notifications` | App Store Server Notifications V2 수신 → 서명 검증, `notificationUUID` 중복 제거, 재조회 결과만 반영 (§6A.4) | 공개(Apple 서명 JWS 검증) |
| `POST /internal/billing/apple/reconcile` | Apple 알림 재처리·일 1회 Apple 대사(`tick`의 Apple 단계만) | 내부(`Authorization: Bearer ${CRON_SECRET}`) |
| `POST /admin/billing/apple/test-notification`, `GET …/:token` | 샌드박스 알림 수신 확인용 테스트 알림 | 관리자(3중 인증) |

공통 규칙
- 요청 본문의 `amount`, `planId` 이외의 가격 정보는 무시한다. 금액은 항상 서버가 계산한다.
- 결제를 만드는 모든 엔드포인트는 사용자별 잠금 + 진행 중 주문 재사용으로 중복 클릭을 막는다.
- **해지·해지 취소·결제내역·구독 조회는 결제 열림 스위치(`requireBillingOpen`)와 이용 권한(`requireEntitlement`)을 거치지 않는다.** 결제를 긴급히 닫거나 체험이 끝나도 사용자는 해지하고 내역을 볼 수 있어야 한다. 카드 변경은 토스 키가 필요하므로 env 결제 설정이 유효할 때만 열린다(DB `checkout_opens_at`과는 무관).
- 정기 작업은 결제일 03:00 KST 이후(`next_billing_at` + 3시간)에만 청구한다. 결제일 00:00~03:00에 해지하면 그날 결제는 일어나지 않는다. 갱신은 서버 env 스위치와 DB 스위치(`renewals_enabled`·`renewal_dry_run`)가 모두 열려야 청구하며 기본은 닫힘이다. 자동 재시도는 없다(L0 범위 제외).
- 내부·관리자 엔드포인트는 시크릿이 비어 있으면 닫힌다(`CRON_SECRET` 비면 503, 관리자 토큰·허용 목록이 비면 401). 비교는 상수 시간 비교로 하고 값은 로그에 남기지 않는다. 관리자 호출은 `[billing-admin]`, 운영 알림은 `[billing-alert]` 접두사 로그로 남긴다(1차 채널은 Render 로그).
- `checkout/start`·`checkout/confirm`·`retry`는 연령 신고가 `minor_under_19`이면 같은 조건의 `approved` 보호자 동의가 있는지 서버에서 확인하고, 없으면 `403 guardian_consent_required`를 반환한다.
- 토큰 엔드포인트는 토큰 해시로만 조회하고, 시도 횟수 제한을 둔다. 응답에 보호자·학생의 전체 이메일을 넣지 않는다.
- §3.4 표의 AI 호출 라우트 7개에 `requireEntitlement` 미들웨어를 붙인다.
- 오류 응답은 기존 형식 `{ error: { code, message } }`을 따른다. 결제 관련 코드는 `ErrorCode`에 추가한다(`subscription_required` 등).
- 사용자별 잠금은 기존 `rate-limiter`처럼 메모리로 하지 않고 DB(부분 고유 인덱스, advisory lock)로 한다. 서버 인스턴스가 늘거나 재시작돼도 유지되어야 한다.
- 웹훅: 토스 웹훅은 모든 이벤트에 서명 헤더가 있다(토스 문서). **서명이 맞지 않거나 전송 시각이 5분 넘게 차이 나면 401로 거부하고 저장하지 않는다.** 서명 키(`TOSS_WEBHOOK_SECRET`)가 없으면 웹훅은 닫힌다(503 — 토스가 재전송). 웹훅으로 바꾸는 상태는 `BILLING_DELETED`의 카드 상태(`deleted`)뿐이며 결제·주문 상태는 바꾸지 않는다(승인·취소는 웹훅이 오지 않는다). 서명 실패만 IP별로 세서 제한하고(정상 서명 요청은 막지 않음) 원문·billingKey는 로그에 남기지 않는다. 웹훅 수신 라우트는 원문 바이트로 서명을 검증해야 하므로 전역 JSON 파서보다 앞에 둔다.
- 결제사 관련 오류 코드(2026-11-23 추가): `subscription_exists_other_provider`(409, 다른 결제사로 진행 중인 구독이 있음), `managed_by_app_store`(409, Apple 구독은 App Store에서 관리), `apple_transaction_invalid`(400, 서명·번들·상품 검증 실패), `apple_transaction_owned_by_other_user`(409), `apple_iap_disabled`(403, Apple 결제 개시 전).
- 구독 관리 오류 코드(결제 Phase 3 추가): `subscription_not_found`(404, 관리할 토스 구독 없음), `not_cancellable`(409, incomplete·expired·refunded·기간 종료), `cancel_not_scheduled`(409), `period_ended`(409, 이용 기간 종료 — 해지 취소·카드 변경·재결제), `order_not_found`(404, 관리자 환불), `refund_exceeds_amount`(409), `refund_in_progress`(409), `admin_unauthorized`(401 토큰·설정 / 403 허용 목록), `internal_unavailable`(503, `CRON_SECRET` 미설정). `managed_by_app_store`는 Apple 구독의 해지·해지 취소·카드 변경에 적용한다.
- 웹훅 오류 코드(3-2 추가): `webhook_unavailable`(503, 웹훅 서명 키 미설정), `webhook_signature_invalid`(401).
- 토스 결제 엔드포인트(`checkout/start`·`checkout/confirm`·`retry`)도 Apple 구독이 진행 중이면 `409 subscription_exists_other_provider`를 반환한다.
- 이 절의 엔드포인트는 `docs/API_SPEC.md`의 billing 절에도 같은 내용으로 적는다.

---

## 9. 구현 단계와 완료 기준

진행 순서: **plan-agent → design-agent → development-agent → stage-qa-agent**

### Phase 1. 정책·DB·권한 판정
- 범위: `profiles` 확장·백필(운영 10행, Q15·Q22), `billing_settings`, `plans` 및 결제 테이블 마이그레이션(`subscriptions.provider`와 Apple 컬럼, `subscription_consents.provider`, `apple_transactions`, `apple_notifications` 포함), RLS, 기존 체험(15일) 이전, `getEntitlement`(결제사 공통), `requireEntitlement`, `GET /api/billing/status`, 체험·무료 운영 안내 배너
- 완료 기준
  - [ ] 3.2의 E1~E7과 4.1 기대 문구가 단위 테스트로 통과
  - [ ] 마이그레이션 후 만료일이 줄어든 기존 회원 0명
  - [ ] 만료 사용자가 API를 직접 호출해도 AI 요청이 402로 차단됨
  - [ ] `authenticated` 역할로 결제 테이블 SELECT/UPDATE 시도가 모두 거부됨
  - [ ] `provider = 'apple'` 테스트 행으로도 `getEntitlement`가 같은 규칙으로 판정됨. 결제사가 달라도 사용자당 진행 중 구독 2개를 넣을 수 없음

### Phase 2. 구독 신청·첫 결제
- 범위: 체험 종료 화면, 구독 신청 화면(고지·동의), 연령 신고·보호자 동의, 토스 카드 등록창, 빌링키 발급, 첫 결제, 성공·실패 화면 (테스트 키)
- 완료 기준
  - [ ] 테스트 키로 카드 등록 → 첫 결제 → Basic 활성화
  - [ ] 카드 등록 성공 + 결제 실패 시 Basic 미활성화, 재시도 가능
  - [ ] 결제 버튼 연타·successUrl 새로고침에도 결제 1건
  - [ ] 동의 기록(약관 버전, 금액, 주기, 시각) 저장

### Phase 3. 정기 운영 (3-1 · 3-2 · 3-3으로 나눈다)

근거: 갱신 엔진의 테스트 환경 검증을 12/30 전에 끝내야 L0 출시 기준을 지킨다. 운영에서 갱신을 켜는 일만 1/29 전으로 미룬다. 첫 갱신은 12/30 결제자 기준 1/30 03:00이다(12/29 최종 점검일에 결제한 사용자가 있으면 1/29 03:00).

#### Phase 3-1 (12/30 필수)
- 범위: 구독 관리 조회, 해지·해지 취소, 카드 변경, 결제내역·영수증, 대사 작업(진행 중 주문·실패→DONE 복구·세션 고착 정리), 만료 스윕, 스케줄러 연결(`/internal/billing/tick`), **정기 결제 엔진(월말 규칙, past_due 재결제 포함)의 테스트 환경 검증**, 관리자 수동 환불(정책 독립부), 웹 8A/8B/8C/8E/8F·설정 10C/10D·전체 결제내역
- 운영 상태: 정기 결제 스위치는 **닫힘**. 대사·만료 스윕은 켬
- 완료 기준
  - [ ] 시간을 앞당긴 테스트 환경에서 다음 달 갱신 성공, 기간 사이에 빈틈 없음(`period_start == 직전 period_end`)
  - [ ] 1/31 기준 구독이 2/28 → 3/31로 갱신(윤년 2/29, 3/30 포함)
  - [ ] 해지 예약 후 다음 결제가 진행되지 않고 기간 끝까지 이용. 결제일 00:00~03:00에 해지해도 결제되지 않음
  - [ ] 갱신 실패 → past_due(결제일 24:00까지 이용) → 만료 → 새 카드로 재결제 → 새 기준일로 활성화
  - [ ] past_due에서 기간 안에 재결제하면 기준일을 유지하고 원래 기간에 이어짐
  - [ ] 토스 승인 후 DB 저장을 강제로 실패시켜도 대사 작업이 복구. failed 주문이 토스에서 DONE인 경우, 세션 processing 고착도 복구. 이중 청구 0
  - [ ] 해지 취소는 기간 안에서만, 미성년이고 동의가 철회됐으면 403
  - [ ] 카드 변경 성공 시 다음 갱신이 새 카드로 청구됨. 같은 `authKey` 재방문은 토스 호출 0회
  - [ ] 관리자 수동 환불: 토스 취소는 `Idempotency-Key`로 1회, 응답 유실 시 조회로 확정, 권한 조정 반영
  - [ ] 같은 tick을 동시에 두 번 실행해도 결제 1건

#### Phase 3-2 (운영 투입 1/29)
- 범위: **운영 갱신 스위치 켜기**(1/27~1/28 dry-run → 1/29 실제 청구, 첫 대상은 1/30 03:00), 토스 웹훅, 일 1회 전체 대조, 운영 알림 보강, 빌링키 삭제 웹훅 처리, 결제일 미처리 알림
- 완료 기준
  - [ ] 서명이 틀리거나 5분 넘게 지난 웹훅은 401로 거부하고 저장·상태 변경 0. `BILLING_DELETED` 외 이벤트는 저장만(결제·주문 상태 불변). 같은 이벤트 중복·순서 뒤바뀜에도 최종 상태 동일. 위조 요청이 아무리 많아도 정상 서명 웹훅은 처리됨
  - [ ] 운영 dry-run 결과의 대상 구독 목록과 금액이 기대와 일치하고 청구는 0
  - [ ] 결제일 KST 12:00까지 결제가 반영되지 않은 구독이 운영 알림(critical, 결제일당 1회)으로 나감 — 24:00 이용 종료 전에 대응할 시간을 둔다
  - [ ] 일 1회 전체 대조의 불일치 0건이 지표로 남음
  - [ ] 미확정 환불은 같은 키 재전송으로만 정리되고, 늦게 반영되는 부분 환불에도 과환불 0

#### Phase 3-3 (Q2 결정 뒤)
- 범위: 환불의 정책 의존부(금액 계산, 청약철회 기간, 사용자 환불 요청 화면이 있다면 그것). Q2(12/11) 결정 내용에 따른다. 청약철회 조항이 12/30부터 적용되면 3-1의 관리자 수동 환불로 대응한다

### Phase 3A. Apple 인앱결제 서버 연동 (Phase 3과 병행)
- 일정: 3-1이 우선이라 서버 연동은 12/7~12/23에 진행한다(서버 완료 12/23).
- 의존성: Apple 공식 서버 라이브러리 `@apple/app-store-server-library` 추가를 오너가 승인했다(2026-11-28). 3A 착수 때 추가한다.
- 범위: 구매 자격 확인, 결제 전 동의 저장(`provider = 'apple'`), 서명 거래 검증(JWS)·App Store Server API 재조회, `POST /api/billing/apple/notifications`(Notifications V2), 상태 반영(§6A.4), Apple 대사, 결제사 간 중복 방지, 마이페이지 구독 관리의 Apple 표시 데이터(`GET /api/billing/subscription`·`payments`. `GET /api/billing/status`는 결제사를 보지 않으므로 변경 없음)
- 전제: App Store Connect의 유료 앱 계약·세금·계좌 정보, 자동 갱신 구독 상품(가격 등급 Q23), App Store Server API 키, 알림 URL(운영·샌드박스) 설정. 오너가 준비한다.
- 서버 테스트: 서명 거래·알림 고정 데이터(fixture) 단위 테스트, App Store Server API의 테스트 알림 요청으로 샌드박스 알림 수신 확인. StoreKit으로 실제 샌드박스 구매·갱신·해지·환불을 끝까지 확인하는 것은 iOS 앱 빌드가 있어야 하므로 iOS 앱 트랙 QA에서 한다.
- 완료 기준
  - [ ] 인증서 체인이 틀리거나, 다른 `bundleId`·`productId`이거나, `appAccountToken`이 로그인 사용자와 다른 서명 거래는 거부되고 Basic이 생기지 않음
  - [ ] 같은 거래·같은 알림을 두 번 보내도 한 번만 반영
  - [ ] §6A.4 표의 알림 유형별로 `status`·`current_period_end`가 기대값과 일치. `REFUND` 수신 즉시 AI 요청 402
  - [ ] 토스 구독자의 Apple 구매 자격 확인, Apple 구독자의 토스 `checkout/start`가 모두 `409 subscription_exists_other_provider`
  - [ ] Apple 구독자의 `POST /api/billing/cancel`이 `409 managed_by_app_store`
  - [ ] 19세 미만 신고 후 보호자 동의 없이 구매 자격 확인 → 403. `apple_iap_enabled = false`이면 403 `apple_iap_disabled`
  - [ ] 새 Apple 테이블에 `authenticated` 역할 접근 거부

Apple 결제 개시: iOS 앱 트랙의 샌드박스 구매·갱신·해지·환불 확인과 App Store 승인 뒤 `apple_iap_enabled = true`로 켠다. 12/30 웹 유료 시작과 묶지 않으며, Apple 트랙이 늦어도 웹 유료 시작은 그대로 간다.

### Phase 4. QA (stage-qa-agent)

| 영역 | 시나리오 |
|---|---|
| 무료 기간 경계 | 12/29 23:59:59 vs 12/30 00:00:00, 체험 종료 정각, 약관 v1.1 경계 10/28 23:59:59 vs 10/29 00:00:00, E1~E7 |
| 월말 결제 | 1/31, 3/31, 윤년 2/29 기준 구독 |
| 결제 시각 | 결제일 03:00 시도 성공 시 기간 연속(빈틈 없음), 실패 시 결제일 24:00까지 이용 후 만료, 해지 예약을 결제일 00:00~03:00 사이에 해도 결제되지 않음 |
| 보호자 동의 | 19세 미만 신고 후 동의 없이 결제 API 직접 호출 → 403, 링크 만료·거절·재요청, 동의 철회 → 해지 예약, 토큰 재사용 불가, 가격 변경 시 재동의 |
| 약관 경계 | 약관 v1.1 시행(10/29 00:00) 직전·직후 가입자의 체험 30일/7일 |
| 중복 클릭 | 결제 버튼 연타, 탭 2개에서 동시 결제, successUrl 재방문 |
| 응답 유실 | 결제 요청 타임아웃 → 조회 후 성공/실패 분기, 재청구 없음 |
| 동시 실행 | 해지 요청과 정기 결제 작업 동시 실행, cron 2개 동시 실행 |
| 권한 우회 | 만료 계정으로 AI API 직접 호출, 요청 본문 금액 조작, Supabase 클라이언트로 결제 테이블 직접 접근 |
| 결제사 충돌 | 토스 구독자가 Apple 구매 자격 확인 → 409, `provider = 'apple'` 테스트 구독 사용자가 토스 구독 신청 → 409, Apple 구독자 웹 접속 시 Basic 권한·App Store 관리 안내 표시 |
| 기기 | **iPad Safari** 카드 등록창(팝업 차단, 리다이렉트 복귀, 세션 유지), iOS Safari, Android Chrome, 데스크톱 Chrome |
| 화면 문구 | 남은 일수, 다음 결제일, 해지 예약 문구가 서버 계산과 일치 |

### 출시 기준
"카드가 등록된다"가 아니라 **첫 결제 · 다음 달 갱신 · 해지 · 실패 복구**가 테스트 환경에서 모두 검증되어야 출시한다. 여기에 토스페이먼츠 자동결제 계약 완료와 라이브 키 소액 실결제·취소 확인을 더한다.

Apple 결제는 따로 출시한다. Phase 3A 완료 기준, iOS 앱 트랙의 샌드박스 구매·갱신·해지·환불 확인, App Store 승인이 모두 끝나야 연다.

### 일정 (2026-11-23 재결정, Q20)

**유료 시작: 2026-12-30(수) 00:00 KST (2026-11-23 재결정).** 오픈 무료 운영은 11/2(월) ~ 12/29(화)로 늘리고 `open_promo_end_at = 2026-12-30 00:00 KST`로 둔다.

이전 결정(2026-10-28, 12/1 시작)은 결제 코드가 아직 없어(Phase 1 미착수) 지킬 수 없으므로 이 일정으로 바꾼다. 무료 운영 연장은 이용자에게 유리한 변경이고, 약관 v1.1이 무료 운영 기간을 "운영자가 화면에 알린 기간"으로 정하므로 사전 고지 기간 제약이 없다.

무료 체험을 7일로 바꾼 약관 v1.1(10/29 시행)에 경과 조치를 둬서, **약관 30일 전 고지는 시작일을 막지 않는다.** 시작일은 개발·QA·토스 계약이 정한다.

| 조건 | 필요한 기간 | 가장 이른 날짜 |
|---|---|---|
| 약관 v1.1 (7일 체험) | 신규 가입자는 동의 시점 적용 | **10/29 시행 (완료)** |
| 약관 v1.2 (유료 조항) + 처리방침 개정 | 시행 7일 전 고지 (Q21 법률 검토) | 개정안 12/11 확정. 12/30 시행이면 **12/23(수)까지 고지** |
| 토스페이먼츠 자동결제 계약 | 승인 필요(라이브 전제) | 라이브 키 소액 결제(12/19~12/28) 전까지 승인 |
| 개발 Phase 1~3-1 + 보호자 동의 | 약 3.5주 | 12/16 (3A 서버 12/23, 3-2 1/26) |
| QA + 라이브 키 소액 결제·취소 확인 | 약 1.5주 | 12/28 |
| Apple 인앱결제 (Phase 3A + iOS 앱 트랙) | 서버는 12/23까지. 개시는 App Store 승인 후 | 12/30과 무관 |

| 기간 | 작업 |
|---|---|
| 11/24(화)~11/30(월) | Phase 1: `profiles` 확장·백필, `billing_settings`, `plans`, 결제 테이블(결제사 컬럼 포함), RLS, `getEntitlement`, `requireEntitlement`, `GET /api/billing/status`, 안내 배너(무료 운영 중이라 차단 없음) · design-agent: 체험 종료(결제 유도)·구독 신청·보호자 동의·마이페이지 구독 관리 Figma 프레임 |
| 12/1(화)~12/11(금) | Phase 2: 토스 구독 신청, 연령 신고·보호자 동의, 카드 등록, 첫 결제 (테스트 키) |
| 12/1(화)~12/16(수) | Phase 3-1: 구독 관리·해지·카드 변경·결제내역·대사·만료·정기 결제 엔진(테스트 환경 검증)·관리자 수동 환불, 웹 8A~8F·10C/10D(design 사전 검토 12/1~12/3) |
| 12/7(월)~12/23(수) | **Phase 3A**(병행): Apple 서버 연동 |
| **12/11(금)까지** | Q14: API 유료 인스턴스 전환 + Render Cron Job(10분 `tick`) 결정·준비(오너). 12/30 첫 결제부터 대사가 필요하다 |
| **12/11(금)까지** | Q2 환불 정책 확정, 약관 v1.2·처리방침 개정안 확정 |
| **12/23(수)까지** | 약관 v1.2·처리방침 개정 고지 (시행 12/30) |
| 12/17(목)~12/28(월) | Phase 3-1 QA(12/17~), Phase 4 QA(12/19~12/28), 토스 라이브 키 소액 결제·취소 확인 |
| 12/29(화) | 최종 점검, 설정값 확인 |
| **12/30(수) 00:00** | 약관 v1.2·처리방침 시행, 유료 운영 시작(웹·토스) |
| 1/4(월)~1/15(금) | Phase 3-2 개발(웹훅·일 1회 대조·알림) |
| 1/16(토)~1/26(화) | Phase 3-2 QA |
| 1/27(수)~1/28(목) | 운영 갱신 dry-run(`BILLING_RENEWALS_ENABLED=true`, DB `renewals_enabled=true`, `renewal_dry_run=true`) |
| **1/29(금) 가장 이른 갱신 대상의 03:00 전** | `renewal_dry_run=false`로 실제 청구 켬. 12/30 결제자의 첫 갱신은 1/30 03:00, 12/29 결제자는 1/29 03:00 |
| iOS 앱 App Store 승인 후 | `apple_iap_enabled = true`, Apple 결제 시작 |

무료 이용이 끝나는 시점(유료 시작 12/30 기준):
- 10/29 이후 가입자: `free_access_end = max(가입 + 7일, 12/30 00:00)`. 12/23 00:00 이전 가입자는 12/30 00:00에, 그 이후 가입자는 가입 7일 뒤에 끝난다.
- 10/26~10/28 가입자(경과 조치 30일): 늦어도 11/27에 체험이 끝나므로 12/30 00:00에 끝난다. 7일 가입자와 차이가 없다.
- 12/30 이후 가입자: 가입 + 7일.

오픈 무료 운영을 유지하는 이유: 결제 기능이 준비되기 전에 체험이 끝나면 사용자가 결제할 방법 없이 막힌다(예: 11/2 가입자는 11/9에 만료). 무료 운영은 결제가 열리는 날까지 이 공백을 메운다.

지연 시나리오:
- 개발·QA가 늦어지거나 토스 자동결제 계약 승인이 늦어지면 `open_promo_end_at`만 늦춰 무료 운영을 연장한다(코드 배포 없이 설정만 변경, 이용자에게 유리한 변경이라 사전 고지 기간 제약 없음). 약관 v1.2·처리방침 시행일도 새 시작일에 맞춘다.
- 개발이 일정보다 빠르면 시작일을 앞당길 수 있다. 이때도 약관 v1.2·처리방침은 시행 7일 전에 고지해야 한다.
- Apple 트랙(Phase 3A, iOS 앱 심사)이 늦어져도 웹 유료 시작은 미루지 않는다. 그동안 iOS 앱 사용자는 무료 이용 종료 후 구매 버튼 없이 "이용 종료" 상태가 될 수 있으므로, iOS 앱 공개는 Apple 결제 개시와 함께 하는 것을 기본으로 한다(앱 트랙에서 확정).


---

## 10. 지표

| 지표 | 정의 |
|---|---|
| 체험 → 유료 전환율 | 무료 이용 종료 후 14일 안에 첫 결제 성공한 사용자 비율 |
| 결제 시도 성공률 | 첫 결제·갱신 각각 승인/시도 |
| 구독 신청 이탈률 | 구독 신청 화면 진입 → 결제 성공까지 단계별 이탈 |
| 월 해지율 | 해지 예약 수 / 월초 활성 구독 수 |
| 중복 청구 건수 | 같은 `(subscription_id, period)`에 승인 2건 이상 — **목표 0** |
| 대사 불일치 건수 | 토스·Apple 내역과 DB 상태가 다른 건 — **목표 0** |

- 모든 지표는 결제사(`toss`/`apple`)별로 나눠서도 본다. Apple 샌드박스 거래는 뺀다.

---

## 11. 미결정 사항 (오픈 이슈)

| # | 질문 | 기본안 | 결정 주체 |
|---|---|---|---|
| Q1 | ~~체험 중(또는 오픈 무료 운영 중)에도 구독 시작을 허용하나?~~ | **결정(2026-11-29):** 허용. 체험·무료 운영 중에도 구독을 시작할 수 있고 즉시 결제하며, 남은 무료 기간이 사라진다는 점을 결제 전에 고지한다 | 대표 |
| Q2 | ~~환불 정책 (전액/부분/미사용 시 기준, 청약철회 기간)~~ | **결정(2026-11-29):** 관리자 수동 환불로 처리한다(3-1 `POST /admin/billing/refund`). 정책 자동 계산·사용자 환불 요청 화면은 만들지 않는다. 약관 v1.2의 환불 조항과 결제 화면 환불 요약(`billing_settings.refund_notice`)은 오너가 준비한다 | 대표·법률 |
| Q3 | ~~과세 구분과 부가세 표기~~ | **결정(2026-11-29):** Apple 정책(부가세 처리·수수료·정산)을 확인한 뒤 확정한다 — 오너 확인 중 | 회계 |
| Q4 | ~~이용 기간 경계~~ | **결정(2026-10-28):** 이용 기간은 결제일 다음 날 00:00 KST에 끝난다(§5.2) | 대표 |
| Q5 | ~~탈퇴 후 재가입 시 체험 재지급 방지 기준~~ | **결정(2026-11-29):** 탈퇴 후 재가입하면 무료 체험을 다시 주지 않는다(동일 인증 수단 기준). 구현 필요 | 대표 |
| Q6 | ~~Basic 이용 한도 수치~~ | **결정(2026-11-29):** Q16으로 대체 — Basic은 횟수 무제한 | 대표 |
| Q7 | ~~결제 영수증·결제 안내 메일/알림 발송 여부~~ | **결정(2026-11-29):** 기본안대로: 토스 영수증 링크 + 결제 성공·실패 이메일(메일 발송 업체 선정 뒤 구현) | 대표 |
| Q8 | ~~정기결제 관련 법적 고지(가격 변경 사전 고지, 해지 방법 안내 등) 요건~~ | **결정(2026-11-29):** 법적 고지(가격 변경 사전 고지, 해지 방법 안내 등)를 서비스 **공지**로 내보내는 기능을 별도로 기획한다 | 법률 |
| Q9 | ~~갱신 실패 시 유예 기간~~ | **결정(2026-10-28):** 결제일 03:00 실패 후 그날 24:00까지 이용. 별도 유예 일수 없음(§5.2) | 대표 |

**plan-agent 검증(2026-10-28)에서 추가된 항목** — 근거와 수정 제안은 [`L1_BILLING_REVIEW.md`](L1_BILLING_REVIEW.md)

| # | 질문 | 기본안 | 결정 주체 |
|---|---|---|---|
| Q10 | ~~체험 시작 기준: 가입 시점(`auth.users.created_at`) vs 서버가 확인한 첫 동의 시점~~ | **결정(2026-11-29):** 가입 시점(`auth.users.created_at`) 유지 | 대표 |
| Q11 | ~~만 19세 미만 결제~~ | **결정(2026-10-28):** 학생이 결제하고 보호자(법정대리인)가 결제 전에 동의한다(§4.5). 동의 확인 수단은 Q19 | 대표 |
| Q12 | ~~결제 기록 보관 범위~~ | **결정(2026-10-28):** 처리방침을 개정해 결제·동의·보호자 정보를 수집 항목에 넣고 시행 7일 전 고지(§7.3). 결제 기록 5년 분리 보관, `on delete set null`. AUTH-4 예외 추가 | 대표 |
| Q13 | ~~`next_billing_at`과 `period_end` 관계~~ | **결정(2026-10-28):** 하루 전 시도. `next_billing_at = period_end - 1일`, 결제일 03:00 시도, `past_due`는 period_end까지 이용(§5.2) | 대표 |
| Q14 | ~~정기 작업 실행 환경 (현재 api `plan: free`는 유휴 시 잠듦)~~ | **결정(2026-11-28):** `pocketq-api`를 유료 인스턴스로 전환, Render Cron Job이 10분마다 `POST /internal/billing/tick` 호출(보조로 pg_cron 선택). 인스턴스 변경·Cron Job 생성은 오너가 대시보드에서 한다(2026-11-29 오너 재확인) | 대표(결정 완료) |
| Q15 | ~~운영 DB에 `profiles`가 적용됐는지~~ | **확인(2026-11-23):** 적용돼 있고 10행(오너 본인 계정 4개 포함). §3.3 백필 규칙을 그대로 적용한다. 10/29 이후 가입자의 15일 값 처리는 Q22 | 대표 |
| Q16 | ~~하루 사용량 경계(현재 UTC 자정)를 KST로 바꿀지, Basic의 하루 10회를 계속 "경고만"으로 둘지~~ | **결정(2026-11-29):** 체험 중(7일 체험·오픈 무료 운영 포함)과 유료(Basic)는 AI 사용 횟수 무제한. 체험 종료 후 미구독은 기존대로 전면 차단(402, BILL-3 유지) — "무료 하루 10회"는 적용 대상이 없어 두지 않는다. 기존 하루 10회 소프트 캡 경고는 없앤다. 하루 경계(KST 자정)는 횟수 한도가 없으므로 해당 없음 | 대표 |
| Q17 | ~~무료 운영 연장 시 사용자 공지 채널과 시점~~ | **결정(2026-11-29):** 무료 운영을 12/29까지(유료 12/30 시작) 연장한다. 공지는 안내 배너 날짜 설정값으로 한다 | 대표 |
| Q18 | ~~기존 `profiles.plan` 컬럼 제거 vs 판정에 쓰지 않는 컬럼으로 유지~~ | **결정(2026-11-29):** 기본안대로: `profiles.plan`은 판정에 쓰지 않고 컬럼은 유지 | plan-agent |
| Q19 | ~~보호자 동의 확인 수단: 이메일 링크 vs 휴대폰 문자 링크 vs 휴대폰 본인인증~~ | **결정(2026-11-29):** 기본안대로: 이메일 링크(1회용 토큰). 휴대폰 본인인증은 필요할 때 나중에 도입. 메일 발송 업체 선정은 남음 | 대표·법률 |
| Q20 | ~~유료 시작일~~ | **재결정(2026-11-23):** 2026-12-30(수) 00:00 KST. 오픈 무료 운영 11/2~12/29. 약관 v1.2·처리방침 고지 12/23(수)까지 (§9 일정). 이전 결정(2026-10-28: 12/1 시작, 고지 11/24)은 결제 코드 미착수로 대체(2026-11-29 오너 재확인) | 대표 |
| Q21 | ~~약관 v1.2(유료 조항)가 "불리한 변경"(30일 전)인지, 처리방침의 보호자 연락처 수집이 "중요한 변경"(30일 전)인지~~ | **결정(2026-11-29):** 약관 v1.2·처리방침 개정안은 12/30 전에 준비하고, 진행 상황을 오너에게 알린다. 7일 전 고지 기준이면 12/23까지 고지해야 한다 | 법률 |

**2026-11-23 오너 결정(유료 시작 12/30, Apple 인앱결제 추가)에서 추가된 항목**

| # | 질문 | 기본안 | 결정 주체 |
|---|---|---|---|
| Q22 | ~~10/29 이후 가입자 행에 15일 체험 값이 있을 때, §3.3 백필(`created_at + 7일`)이 만료일을 줄이는 문제~~ | **결정(2026-11-29):** 기본안대로: `greatest(기존 trial_ends_at, created_at + 7일)`로 줄이지 않는다(백필 SQL에 구현됨) | 대표·plan-agent |
| Q23 | ~~App Store 가격 등급: 27,000원과 같은 원화 가격 등급을 고를 수 있는지~~ | **결정(2026-11-29):** 가장 가까운 원화 가격 등급을 고르고 웹(27,000원)과 가격이 다를 수 있음을 허용한다. 다르면 Apple용 금액(`plans.apple_amount`)과 보호자 동의 금액 처리(A11)를 추가 개발한다 | 대표 |
| Q24 | ~~Apple 구매와 보호자 동의: Apple 가족 공유·구매 요청·스크린 타임이 BILL-11 절차를 바꾸는지, 앱 밖(기기 설정의 재구독)에서 보호자 동의 없이 결제된 경우 처리, 보호자 철회 시 수풀잉이 Apple 결제를 멈출 수 없는 점~~ | **결정(2026-11-29):** 기본안대로: 동의 없이 들어온 Apple 결제도 권한을 주고 보호자 동의 요청·운영 알림, 미동의 시 Apple 환불 안내. 철회 시 App Store 해지 안내(구현됨). 법률 검토는 계속 | 법률 |
| Q25 | ~~iOS 앱 안에서 토스(웹) 구독자에게 무엇을 보여줄지 (App Store 심사 지침의 외부 결제 안내 제한)~~ | **결정(2026-11-29):** 기본안대로: iOS 앱에서는 토스 구독자에게 플랜·다음 결제일 등 상태만 보여주고, 웹 결제·관리 링크와 버튼은 넣지 않는다(해지·카드 변경은 웹에서) | 대표 |
| Q26 | ~~운영 서버에 들어온 샌드박스 거래(App Store 심사·TestFlight) 처리~~ | **결정(2026-11-29):** 기본안대로: 지정한 심사·테스트 계정(`APPLE_SANDBOX_ALLOWED_USER_IDS`)에만 권한, 나머지는 기록만 하고 매출·지표에서 제외(구현됨) | 대표 |
| Q27 | ~~App Store 결제 유예 기간(Billing Grace Period) 사용 여부~~ | **결정(2026-11-29):** 켜지 않는다(토스의 유예 일수 없음과 맞춤). App Store Connect에서 Billing Grace Period 끔 | 대표 |
