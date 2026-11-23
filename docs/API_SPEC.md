# 수풀잉 API 계약 — 풀이(solve)·이어풀기(resume)

이 문서는 **풀이·이어풀기 스트리밍 엔드포인트만** 다룬다(Stage 3 결정 D7). 다른 엔드포인트(recognize, chat, suggestions, work, diagnose, problems)는 아직 이 문서에 정리하지 않았으며 각 라우터(`apps/api/src/modules/*/*.router.ts`)와 요청 스키마(`packages/validation/src/index.ts`)가 기준이다.

- 요구사항: `docs/PRD_WHYMATH.md` §4.4(SOLVE), §4.7(RESUME), §4.12(FIG, FIG-11)
- 도형 데이터 계약: `docs/FIGURE_SPEC.md`(§2 응답 위치, §16 AI 생성)
- 기능 플래그: 서버 환경변수 `FIGURES_ENABLED`(정확히 `"true"`일 때만 on, 기본 off). Stage 5 영속 플래그 `FIGURES_PERSIST_ENABLED`·`RESUME_PERSIST_ENABLED`(같은 규칙). 4종 조합은 `docs/DEPLOYMENT.md`
- Stage 5에서 chat·상세 조회의 도형 관련 계약을 이 문서 끝에 더했다(§ Stage 5 추가).
- **결제·구독(BILL)**: Phase 1(`GET /api/billing/status`, AI 라우트 7개의 402 게이트)과 Phase 2(구독 신청·첫 결제·연령 신고·보호자 동의)는 이 문서 끝 § 결제·구독 Phase 1·Phase 2에 적었다. 나머지(해지·카드 변경·결제내역·웹훅·`/internal/billing/*`·Apple)는 구현될 때까지 L1 결제 PRD(`docs/prd/L1_BILLING.md` §8)가 기준이다.

---

## 공통

| 항목 | 값 |
|---|---|
| 인증 | `Authorization: Bearer <Supabase access token>` 필수. 없거나 무효면 `401 unauthorized` |
| 속도 제한 | `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` |
| 스트림 전 오류 | JSON `{ "error": { "code", "message", "details"? } }` + HTTP 상태(400 `validation_error`, 401, 404, 429, 500 `internal_error`). 무료 이용·구독이 끝난 사용자는 402 `subscription_required`(스트림 시작 전, L1 결제 PRD §3.4 — 아래 § 결제·구독 Phase 1) |
| 스트림 응답 | `200`, `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive` |

SSE 블록 형식은 `event: <이름>\ndata: <JSON 한 줄>\n\n`이다. `:`로 시작하는 줄만 있는 블록(예: `: keep-alive`)은 **주석**이며 클라이언트는 무시한다(`apps/web/src/shared/api/parseSse.ts`는 data가 없는 블록을 버린다).

### SSE 이벤트

| 이벤트 | data | 횟수 | 설명 |
|---|---|---|---|
| `chunk` | `{ "delta": string }` | 0회 이상 | 모델 출력 텍스트 조각(마크다운) |
| `done` | `Solution` 또는 `ResumeSolution` | 0~1회 | 텍스트 풀이 완료. **도형 키(`figures`·`stepFigureRefs`)를 넣지 않는다** — 플래그 on/off와 무관하게 같은 모양 |
| `figures` | `{ "figures": FigureSpec[], "stepFigureRefs": StepFigureRef[] }` | 0~1회 | **on 전용, done 뒤.** 서버 검증을 통과한 도형이 1개 이상일 때만 보낸다. 형식은 `docs/FIGURE_SPEC.md` §3 |
| `error` | `{ "code": "provider_error", "message": string }` | 0~1회 | 텍스트 풀이 실패. **done 뒤에는 보내지 않는다(on)** |
| `: keep-alive`(주석) | — | 0회 이상 | on 전용, done 뒤 도형 단계 동안 주기적으로(기본 15초, 결정 필요) |

### done 이후 규칙(FIGURES on)

1. `done`을 먼저 보내고(저장도 done 시점에 끝난다), 그다음 별도의 비스트리밍 구조화 호출로 도형을 만든다.
2. 도형 단계는 **어떤 경우에도 `event: error`를 보내지 않는다.** 생성 실패·타임아웃·incomplete·거부·JSON 실패·검증 실패는 모두 "figures 이벤트 없음"으로 끝난다.
3. 받아들인 도형이 없으면 `figures` 이벤트 없이 스트림이 끝난다. 거부 사유는 서버 로그에만 남는다(내용 없이 개수·코드만).
4. 클라이언트가 연결을 끊으면 진행 중인 도형 호출을 취소하고, 이후 아무것도 쓰지 않는다.
5. 도형 생성은 요청당 1회, 실패한 도형만 도형당 최대 1회 보정한다(SDK 자동 재시도 없음, 호출별 타임아웃 30초, 도형 단계 전체 상한 60초 — 상한은 결정 필요).
6. `figures`의 각 도형은 서버의 zod 출력 객체다. AI가 준 `verified`·스타일 등 스키마에 없는 키는 그 도형을 거부하게 만들며 그대로 전달되지 않는다.
7. 클라이언트는 `done`에서 결과를 확정하고(후속 동작 시작), 이후 `figures`가 오면 결과에 병합한다. done 이후의 오류는 결과를 지우지 않는다.
8. **(Stage 4) 하드 데드라인**: 도형 단계 전체 상한이 지나면 어댑터 응답과 관계없이 도형 단계를 끝내고 스트림을 닫는다. 상한이 보정 중에 지나면 이미 1차 검증을 통과한 도형만 `figures`로 보낸다. 클라이언트가 끊긴 경우는 보내지 않는다.
9. **(Stage 4) 클라이언트 중단**: 웹은 새 요청·reset·화면 이탈 때 요청을 abort한다. 서버는 연결 종료로 이를 알고 진행 중인 도형 호출을 취소한다(규칙 4와 같다).

> **Stage 4 의미 변화 메모(계약 불변)**: SSE 이벤트 이름·순서·`Solution`/`ResumeSolution`/`FigureSpec` 스키마는 바뀌지 않았다. 바뀐 의미는 두 가지다. ① 비정상 모델 출력 정상화 — 개념 분류 JSON이 응답 끝이 아닌 곳에 있으면 `done.answerMd`에서 JSON을 지우고 `conceptTags`를 살린다(JSON만 있는 답은 풀이의 마지막 `\boxed{…}` 또는 빈 값). 이어풀기 `answerMd`에서는 줄 맨 앞 단계 표지·개념 JSON 줄을 지운다. 정상 출력은 변경 전과 같다. ② 위 규칙 8의 하드 데드라인과 만료 시 1차 통과 도형만 전송. off 경로는 여전히 기준값과 바이트 동일하다(`figuresOff.baseline.test.ts` 무수정 통과).

### FIGURES off(기본)

프롬프트·요청·SSE가 Stage 3 이전과 **바이트 단위로 같다**(기준값 `apps/api/src/contracts/__baseline__/figuresOff.baseline.json`, 테스트 `figuresOff.baseline.test.ts`). 단계 표지 지시·도형 호출·keep-alive·figures 이벤트 모두 0. 플래그를 지우고 서버만 재시작하면 복귀한다.

---

## POST `/api/problems/:problemId/solve`

최초 풀이(SOLVE).

요청 본문(`solveRequestSchema`):

```json
{ "options": { "concept": true, "solution": true }, "confirmedText": "선택 — 학생이 고친 문제 텍스트" }
```

- `problemId`가 없거나 다른 사용자 소유면 `404 validation_error`.
- `done` data = `Solution`: `{ conceptMd: string|null, solutionMd: string|null, answerMd: string, conceptTags: string[], aiProvider, aiModel }`.
- 저장: done 시점에 서버 메모리 저장소와 Supabase `solutions`에 저장한다(도형은 저장하지 않는다 — Stage 5).
- on이면 풀이 프롬프트가 `## 풀이` 섹션의 각 단계를 줄 맨 앞 `**N단계**`로 시작하도록 요청한다. `sN`은 `Solution.solutionMd`(헤더 제외) 안의 N번째 단계다.

예(on, 도형 1개):

```
event: chunk
data: {"delta":"## 풀이\n**1단계** ..."}

event: done
data: {"conceptMd":"...","solutionMd":"**1단계** ...\n**2단계** ...\n**3단계** ...","answerMd":"최솟값은 -1입니다.","conceptTags":["이차함수 > 최대·최소"],"aiProvider":"openai","aiModel":"..."}

: keep-alive

event: figures
data: {"figures":[{"schemaVersion":1,"figureId":"fig-f07", ...}],"stepFigureRefs":[{"stepId":"s1","figureId":"fig-f07"}, ...]}

```

## POST `/api/problems/:problemId/resume`

이어풀기(RESUME). 진단(DIAG)이 끝난 문제만 가능하다.

요청 본문(`resumeRequestSchema`): `{ "mode": "own" | "alternative" }`

- 문제가 없거나 다른 사용자 소유, 또는 진단 결과가 없으면 `404`. `mode: "own"`인데 진단이 `isMethodApplicable: false`면 `400`.
- 순서: `chunk*` → (CAS 최종 답 검증) → `done` → (on) `: keep-alive`* → `figures`? → 종료.
- `done` data = `ResumeSolution`: `{ mode, methodName, solutionMd, answerMd, verified }`. `verified`는 CAS 검증 결과. 저장(`setResumeSolution`) 시점·내용은 플래그와 무관하다.
- on이면 `## 이어풀기` 섹션에 `**N단계**` 표지를 요청한다. `sN`은 `ResumeSolution.solutionMd` 안에서 s1부터 센다 — own 모드에서도 학생 풀이의 줄 번호(`lineNo`)와 무관하며 s1은 이어서 쓴 첫 단계다. `## 최종 답`은 계속 순수 LaTeX(CAS 파싱 대상)이며 표지를 넣지 않는다.
- 도형 생성에는 own 모드만 학생 풀이의 유효 구간(`lineNo ≤ diagnosis.lastValidLine`, stallLine 이후 제외, 줄 수·길이 상한)을 데이터로 넘긴다. alternative는 넘기지 않는다.

---

## Stage 5 추가 — 저장·재조회·CHAT

### solve·resume 저장(SSE 바이트는 그대로)

- solve: `FIGURES_PERSIST_ENABLED` on + 컬럼 탐지면 done 직전 텍스트 upsert에 도형 null·새 run id를 함께 쓰고, `event: figures`를 보낸 뒤 같은 도형을 run id 조건으로 update한다. off면 payload가 Stage 5 전과 같다.
- resume: `RESUME_PERSIST_ENABLED` on + 테이블 탐지면 `verified === true`인 결과만 **done 직전** `resume_solutions`에 upsert(문제당 1행, 진단에 쓴 줄 `workContext` 포함). off면 저장소 호출 0. 저장 실패·throw는 done·SSE에 영향 없음(error 0).
- 저장 규칙 상세: `docs/FIGURE_SPEC.md` §10.

### GET `/api/problems/:problemId` (상세)

응답(`problemHistoryDetailSchema`)에 선택 키가 생길 수 있다. 키가 없으면 기존 응답과 바이트 동일하며, 예전 웹 스키마(모르는 키 제거)로도 파싱된다.

- `solution.figures?`·`solution.stepFigureRefs?` — 도형 저장 on·탐지·서버 재파싱 수용 ≥1일 때만.
- `resumeSolution?` — 이어풀기 저장 on·탐지·행 있음일 때만(**nullable 아님**, 없으면 키 생략): `{ mode, methodName, solutionMd, answerMd, verified, figures?, stepFigureRefs?, workContext? }`. `workContext = { lines: {lineNo, latex}[], lastValidLine, stallLine | null }`(엄격 검사 통과 시만). resume 조회 실패는 키만 생략(상세 500 아님).
- 목록 `GET /api/problems`는 바뀌지 않았다.

### POST `/api/problems/:problemId/chat`

- 요청에 선택 `figureContext: { step: number | null }`(정수 1~99 또는 null). 범위 밖·정수 아님·문자열이면 `400 validation_error`. 그 밖의 키는 버려진다(도형·탐색 상태를 받지 않는다).
- 서버 `FIGURES_ENABLED` on이고 맥락 결과에 검증 도형이 있을 때만 어댑터에 도형 맥락을 넘기고 history를 최근 12개·8,000자로 자른다. off면 기존과 같다. 응답은 `{ answerMd }`로 불변. 상세 `docs/FIGURE_SPEC.md` §17.

---

## 결제·구독 Phase 1 (L1 `docs/prd/L1_BILLING.md` §3.4·§4.1·§8)

### 이용 권한 게이트 — 402 `subscription_required`

아래 7개 라우트는 `authenticate` 바로 뒤에 `requireEntitlement`(`apps/api/src/middleware/require-entitlement.ts`)를 거친다. 업로드·검증·SSE 헤더보다 앞이므로 solve·resume도 스트림을 열기 전에 JSON으로 응답한다.

| 라우트 |
|---|
| `POST /api/problems/recognize` |
| `POST /api/problems/:problemId/work-lines` |
| `POST /api/problems/:problemId/diagnose` |
| `POST /api/problems/:problemId/solve` (SSE) |
| `POST /api/problems/:problemId/resume` (SSE) |
| `POST /api/problems/:problemId/chat` |
| `POST /api/problems/:problemId/suggestions` |

- 권한 없음(`expired`): `402` + `{ "error": { "code": "subscription_required", "message": "무료 체험이 종료되었어요. Basic으로 학습을 이어가세요." } }`. AI 어댑터를 부르지 않는다.
- 판정 조회가 실패하면(DB 일시 오류 등) **허용**하고 서버 로그만 남긴다(오너 결정 O2). 결제 테이블이 아직 없으면 코드 기본값(유료 전환 off)으로 판정한다.
- 무료 운영 중(`paid_mode_enabled = false` 또는 `[open_promo_start_at, open_promo_end_at)` 안)이면 사용자 행을 읽지 않고 바로 허용한다.
- 허용(게이트 없음): `GET /api/problems`, `GET /api/problems/:problemId`, `POST /api/problems/:problemId/reopen`, `POST /api/problems/bulk-delete`, `DELETE /api/account/unconsented`, `GET /api/billing/status`.
- 웹은 별도 처리 없이 기존 오류 모달에 서버 `message`를 그대로 보여준다(`parseApiErrorBody`).

### GET `/api/billing/status`

인증 필수(없으면 401), 속도 제한 적용, 권한이 없어도 조회할 수 있다. 응답 `200`(`BillingStatusResponse`, `packages/shared-types`):

| 필드 | 타입 | 설명 |
|---|---|---|
| `entitlement` | `"basic_active" \| "open_promo" \| "trial" \| "expired"` | L1 §3.4 우선순위 판정(결제사 무관) |
| `canUseAi` | boolean | AI 라우트의 402 판정과 같은 값 |
| `freeAccessEndAt` | ISO string \| null | `max(체험 종료, 무료 운영 종료)` |
| `trialEndsAt` | ISO string \| null | `profiles.trial_ends_at`(행이 없으면 가입 시각으로 계산) |
| `openPromoEndAt` | ISO string | `billing_settings.open_promo_end_at` |
| `notice` | `{ kind: "open_promo" \| "trial" \| "expired", message }` \| null | 화면 안내 문구(서버가 KST로 만든다, L1 §4.1). Basic 구독 중·유료 전환 off이고 무료 운영 기간이 지났으면 null |
| `subscription` | `{ provider: "toss" \| "apple", status, currentPeriodEnd }` \| null | `basic_active`를 만든 구독 |
| `serverNow` | ISO string | 판정 기준 시각 |

- 판정 조회 실패 시 `500 internal_error`(웹은 배너만 숨긴다).
- `billing_settings`는 서버가 60초 캐시한다 — `paid_mode_enabled` 등을 바꾸면 늦어도 60초 뒤 반영된다.

---

## 결제·구독 Phase 2 (L1 `docs/prd/L1_BILLING.md` §4.2·§4.3·§4.5·§6.1·§6.5·§8, 계획 `.omc/plans/billing_phase2.md`)

타입은 모두 `packages/shared-types`(`CheckoutPreviewResponse`, `CheckoutStartResponse`, `CheckoutResult`, `GuardianConsentView` 등). 금액·날짜·고지 문구는 모두 서버 값이며 화면은 그대로 보여 준다.

### 결제 열림(기능 스위치, 기본 닫힘)

아래가 **모두** 참일 때만 열린다(오너 결정 Q-O1). 하나라도 아니면 닫힘이며, 닫혀 있는 동안 서버는 토스 클라이언트를 만들지도 부르지도 않는다.

1. env `BILLING_CHECKOUT_ENABLED=true`
2. `TOSS_SECRET_KEY`·`TOSS_CLIENT_KEY`가 API 개별 연동 키(`test_sk_`/`test_ck_`, `live_sk_`/`live_ck_`) 한 쌍이고 같은 환경. live 키는 `TOSS_LIVE_KEYS_ALLOWED=true`일 때만
3. `BILLING_ENCRYPTION_KEY`가 base64 32바이트
4. `BILLING_WEB_ORIGIN`이 origin(운영은 https, 끝 슬래시·경로 없음)
5. DB `billing_settings.checkout_opens_at`이 있고 now ≥ 그 값, `paid_terms_version`·`refund_policy_version`·`refund_notice`가 비어 있지 않음(2단계 SQL 미적용이면 닫힘). 60초 캐시

| 닫힘일 때 | 응답 |
|---|---|
| `GET /api/billing/checkout-preview` | `200 { "available": false }` |
| 그 밖의 사용자 결제 API | `403 billing_unavailable` |
| 공개 보호자 API(`/api/guardian-consents/*`) | `404 guardian_token_invalid` |
| `GET /api/billing/status` | `checkoutAvailable: false` |

### 공통

- 사용자 API 체인: `authenticate → rateLimiter → requireBillingOpen → validate → handler`. `requireEntitlement`는 붙이지 않는다(만료 사용자가 결제해야 하므로).
- 요청 본문의 금액·가격 값은 무시한다(z.object가 모르는 키를 버림). 금액은 항상 `plans.amount`.
- 새 오류 코드: `billing_unavailable`(403), `guardian_consent_required`(403), `age_declaration_required`(409), `subscription_exists_other_provider`(409), `already_subscribed`(409), `checkout_session_invalid`(409), `customer_key_mismatch`(403), `billing_provider_error`(502), `guardian_token_invalid`(404), `guardian_token_expired`(410), `guardian_notifier_unavailable`(503). 기존 `validation_error`(400)·`conflict`(409)·`rate_limited`(429) 재사용.
- **결제 실패는 HTTP 오류가 아니다.** confirm·retry는 `200`에 `CheckoutResult.outcome`으로 알린다: `succeeded` | `payment_failed` | `processing` | `auth_failed`.

### GET `/api/billing/status` (Phase 2 추가 필드)

`checkoutAvailable: boolean` — 위 "결제 열림" 판정. false면 웹은 구독 신청 CTA·설정의 구독 신청 행을 그리지 않는다. (타입은 Phase 1 웹 픽스처 호환을 위해 선택 필드 `checkoutAvailable?`로 두었고 서버는 항상 채운다.)

### GET `/api/billing/checkout-preview`

진행 중 주문이 있으면 먼저 정리한다. 열려 있으면 `CheckoutPreviewOpen`:

| 필드 | 설명 |
|---|---|
| `available` | `true` |
| `blocker` | `null`(신청 가능) \| `age_declaration_required` \| `guardian_consent_required` \| `guardian_pending` \| `other_provider` \| `already_subscribed` |
| `ageDeclaration` | `adult_19_plus` \| `minor_under_19` \| null |
| `plan` | `{ id, name, amount, interval }` |
| `todayAmount` | 오늘 결제 금액(원) |
| `nextBillingDate` | `"YYYY-MM-DD"`(KST, 오늘 결제 가정, 월말 규칙 §5.2) |
| `anchorDay` | 결제 기준일 1~31 |
| `termsVersion`·`refundPolicyVersion`·`refundNotice`·`refundPolicyUrl` | `billing_settings` 값(Q-O13) |
| `freeAccessNotice` | `{ willForfeit, freeAccessEndAt, message }` — 체험·무료 운영 중이면 소멸 고지 문구(Q-O14) |
| `retry` | incomplete 구독 + active 카드면 `{ available, card{company,numberMasked}, lastFailureMessage, consentRequired }`, 아니면 null |
| `otherProvider` | `"apple"` \| null |

### POST `/api/billing/age-declaration`

본문 `{ declaration: "adult_19_plus" | "minor_under_19" }` → `200 { declaration, declaredAt }`. 미성년 → 성인 재신고는 `409 conflict`(Q-O3). 같은 값 재전송은 처음 시각 유지.

### POST `/api/billing/guardian-consents`

본문 `{ guardianName(1~30자), relation: father|mother|legal_guardian, email }`.

- 미성년 신고가 아니면 `409 age_declaration_required`.
- 같은 조건(플랜·금액·주기) 승인 동의가 있으면 `200 { status: "approved", ... }`(재사용).
- 발송기가 없으면(운영 기본) `503 guardian_notifier_unavailable`.
- pending이 있으면 정보 수정 + 토큰 재발급(이전 링크 무효). 재발송 60초 쿨다운·KST 하루 5회 → 초과 `429 rate_limited`(쿨다운이면 `details.resendAvailableAt`).
- 성공 `201 { status: "pending", guardianNameMasked, contactMasked, expiresAt(7일), resendAvailableAt }`. 링크 원문은 응답에 없다.

### GET `/api/billing/guardian-consents/current`

`200 { status: none|pending|approved|declined|expired|revoked, guardianNameMasked?, contactMasked?, decidedAt?, expiresAt?, resendAvailableAt? }`. 만료된 pending은 조회 시 expired로 바뀐다.

### POST `/api/billing/checkout/start`

본문 `{ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "YYYY-MM-DD" }`(동의 두 개가 true가 아니면 400).

검사 순서: 열림 → Apple 진행 중 `409 subscription_exists_other_provider` → active·cancel_scheduled·past_due `409 already_subscribed` → 연령 미신고 `409 age_declaration_required` → 미성년 + 같은 조건 승인 없음 `403 guardian_consent_required` → 진행 중 주문이 남아 있으면 `409 conflict`.

통과하면 동의 기록(`subscription_consents`: 약관·환불 버전, 보여 준 금액·주기·다음 결제일, IP·UA, 연령 신고, 보호자 동의 id) → `customerKey`(UUID v4) 없으면 생성 → 이전 started 세션 대체 → 새 세션(60분).

`200 { checkoutId, customerKey, clientKey, successUrl, failUrl }` — `successUrl = ${BILLING_WEB_ORIGIN}/billing/checkout/success?checkoutId=…`, `failUrl = …/billing/checkout/fail?checkoutId=…`. 다른 세션이 결제 중이면 `409 conflict`.

### POST `/api/billing/checkout/confirm`

본문 `{ checkoutId, authKey, customerKey }`(successUrl 쿼리 그대로). 결과 `200 CheckoutResult`.

- 세션이 없거나 남의 것·만료·대체 → `409 checkout_session_invalid`.
- **같은 authKey 재방문**(새로고침·중복 복귀): 토스를 다시 부르지 않고 저장한 결과를 돌려준다. `processing`이면 진행 중 주문을 다시 조회해 정리한 결과.
- `customerKey`가 로그인 사용자의 값과 다르면 `403 customer_key_mismatch`(토스 호출 없음, 마스킹 경고 로그).
- 다른 결제사·이미 구독·보호자 동의를 다시 검사.
- 동시 요청: 세션 CAS(started → confirming) 하나만 진행, 나머지는 최대 10초 결과를 기다렸다가 같은 결과(아니면 `processing`).
- 빌링키 발급 실패(카드 문제, 토스 4xx) → `200 { outcome: "auth_failed", failure }`. 토스 키 오류·5xx·네트워크 → `502 billing_provider_error`.
- 빌링키는 AES-256-GCM으로 암호화해 저장하고 incomplete 구독·주문(orderId, 금액 = plans)을 만든 뒤 빌링 결제(`Idempotency-Key = orderId`).
- `succeeded`: `{ outcome, subscription: { currentPeriodEnd, nextBillingDate }, card }` — 승인 시각 기준 실제 값(Q-O8: 미리보기 뒤 KST 날짜가 바뀌어도 결제는 진행).
- `payment_failed`: `{ outcome, failure: { code, message }, card }` — 구독은 incomplete, Basic 없음, 재시도 가능.
- `processing`: 응답 유실(타임아웃·5xx). 서버가 주문을 조회해 확인하기 전에는 다시 청구하지 않는다. 웹은 잠시 뒤 같은 authKey로 confirm을 다시 보낸다. 생성 5분이 지나도 토스에 결제가 없으면 `payment_failed`.

### POST `/api/billing/retry`

incomplete 구독 + active 카드로 재결제(아니면 `409 conflict`). start와 같은 검사. 본문은 `{ agreeRecurring: true, agreeTermsRefund: true }` 또는 `{}` — `{}`는 마지막 동의가 24시간 안이고 조건(약관·환불 버전·금액·주기)이 같을 때만(Q-O7), 아니면 `400 validation_error`(`details.consentRequired: true`). 진행 중 주문이 있으면 새로 청구하지 않고 그 결과. 응답 `200 CheckoutResult`.

### 보호자 공개 API (로그인 없음)

체인: `Cache-Control: no-store`·`Referrer-Policy: no-referrer` → IP rate limit(20회/10분, 초과 429) → 결제 열림(닫힘 404) → validate. 토큰은 32바이트 base64url(43자), DB에는 sha256만. 응답에 보호자·학생 전체 이메일, 토큰 원문을 넣지 않는다. **토큰이 두 종류다** — 동의 토큰(동의 요청 메일)과 철회 토큰(동의 완료 메일).

| 경로 | :token | 설명 |
|---|---|---|
| `GET /api/guardian-consents/:token` | 동의 토큰 | `200 GuardianConsentView { state, service, studentNickname, studentEmailMasked, plan{name,amount,interval}, paymentMethods:["card","app_store"], cancelGuide, refundNotice, refundPolicyUrl, termsVersion, minorContractNotice, guardianNameMasked }`. 없음 404, 만료 410 |
| `POST /api/guardian-consents/:token/decision` | 동의 토큰 | 본문 `{ decision: approve|decline, guardianNameConfirm }`. pending 아니면 `409 conflict`(`details.state`). 이름 불일치(공백 정규화) `400 validation_error`(`details.remainingAttempts`), 5회째 링크 만료 `410`. 성공 `200 { state: approved|declined, revokeAvailable }` — 승인 시 철회 링크는 동의 완료 메일로만 보낸다 |
| `POST /api/guardian-consents/:token/revoke` | **철회 토큰** | `200 { state: "revoked", provider: toss|apple|null, usableUntil? }`. 토스 active·past_due → 해지 예약(cancel_scheduled, 이미 결제한 기간까지 이용), incomplete → expired, Apple → 기록만. 이미 철회 409, 없음 404 |

