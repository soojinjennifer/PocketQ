# 수풀잉 API 계약 — 풀이(solve)·이어풀기(resume)

이 문서는 **풀이·이어풀기 스트리밍 엔드포인트만** 다룬다(Stage 3 결정 D7). 다른 엔드포인트(recognize, chat, suggestions, work, diagnose, problems)는 아직 이 문서에 정리하지 않았으며 각 라우터(`apps/api/src/modules/*/*.router.ts`)와 요청 스키마(`packages/validation/src/index.ts`)가 기준이다.

- 요구사항: `docs/PRD_WHYMATH.md` §4.4(SOLVE), §4.7(RESUME), §4.12(FIG, FIG-11)
- 도형 데이터 계약: `docs/FIGURE_SPEC.md`(§2 응답 위치, §16 AI 생성)
- 기능 플래그: 서버 환경변수 `FIGURES_ENABLED`(정확히 `"true"`일 때만 on, 기본 off). Stage 5 영속 플래그 `FIGURES_PERSIST_ENABLED`·`RESUME_PERSIST_ENABLED`(같은 규칙). 4종 조합은 `docs/DEPLOYMENT.md`. 오답노트 진단 저장 플래그는 `DIAGNOSIS_PERSIST_ENABLED`(같은 규칙). 이 플래그가 off여도 `DIAGNOSIS_PERSIST_USER_IDS`(쉼표 구분 user id)에 든 계정에는 on과 같게 동작한다
- Stage 5에서 chat·상세 조회의 도형 관련 계약을 이 문서 끝에 더했다(§ Stage 5 추가).
- **결제·구독(BILL)**: Phase 1(`GET /api/billing/status`, AI 라우트 7개의 402 게이트)과 Phase 2(구독 신청·첫 결제·연령 신고·보호자 동의), Phase 3-1(구독 관리·해지·해지 취소·결제내역·카드 변경·past_due 재결제·`/internal/billing/*`·관리자 환불)은 이 문서 끝 § 결제·구독 Phase 1·Phase 2·Phase 3-1에 적었다. 나머지(토스 웹훅·Apple)는 구현될 때까지 L1 결제 PRD(`docs/prd/L1_BILLING.md` §8)가 기준이다.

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
- `diagnosis?` — 진단 저장(`DIAGNOSIS_PERSIST_ENABLED`) on·테이블 탐지·엄격 검사를 통과한 행 있음일 때만: `{ lines: {lineNo, latex}[], lastValidLine, stallLine | null, errorTypeLabel | null, errorDetail | null, relatedConcepts: string[], reachedAnswerWithNotes, isLowConfidence }`(`savedDiagnosisSchema`). `solution`이 null이어도 있을 수 있다. 본인 소유를 확인한 뒤에만 읽고, 조회 실패·손상 행이면 키만 생략한다(상세는 200).

### GET `/api/problems` (목록) — 오답노트 필드(PRD MYPAGE-7)

응답(`problemHistoryListResponseSchema`)에 선택 키가 생길 수 있다. 진단 저장이 off면 추가 쿼리 0, 기존 응답과 바이트 동일하다.

- `items[].diagnosis?` — 저장된 진단의 요약 `{ stallLine | null, reachedAnswerWithNotes, isLowConfidence }`. 진단이 없거나 이 세 값이 손상됐으면 그 항목만 키가 없다. 목록은 풀이 줄까지 검사하지 않으므로, 목록에는 있는데 상세에는 `diagnosis`가 없을 수 있다(풀이 줄 손상·상세 조회 실패). 이때 웹은 "진단 기록을 불러오지 못했어요"와 다시 시도를 보인다.
- `wrongNoteAvailable?: true` — 진단 저장 on + 테이블 있음 + 진단 조회 성공일 때만(진단·이력이 0건이어도 `true`). 키가 없으면 화면은 오답노트 버튼을 숨긴다.
- 진단 조회만 실패하면 목록은 그대로 200이고 두 키를 모두 뺀다(빈 오답노트로 보이지 않게).

### POST `/api/problems/:problemId/diagnose` 저장(응답은 그대로)

`DIAGNOSIS_PERSIST_ENABLED` on이면 진단 성공 뒤 **응답 → 크레딧 확정 → 저장** 순서로 `diagnoses`에 upsert한다(문제당 최신 1행, 진단에 쓴 줄 포함). 저장 실패·지연은 응답·상태·크레딧에 영향이 없고, 로그에는 오류 코드·필드 경로만 남긴다. 응답이 저장보다 먼저 나가므로 바로 이어진 조회에는 새 진단이 아직 없을 수 있다. 줄이 50개를 넘거나 한 줄이 500자를 넘는 등 `savedDiagnosisSchema`에 맞지 않으면 저장하지 않고 이전 행을 그대로 둔다. 테이블: `docs/DATA_MODEL.md`.

### POST `/api/problems/:problemId/chat`

- 요청에 선택 `figureContext: { step: number | null }`(정수 1~99 또는 null). 범위 밖·정수 아님·문자열이면 `400 validation_error`. 그 밖의 키는 버려진다(도형·탐색 상태를 받지 않는다).
- 서버 `FIGURES_ENABLED` on이고 맥락 결과에 검증 도형이 있을 때만 어댑터에 도형 맥락을 넘기고 history를 최근 12개·8,000자로 자른다. off면 기존과 같다. 응답은 `{ answerMd }`로 불변. 상세 `docs/FIGURE_SPEC.md` §17.

---

## 결제·구독 Phase 1 (L1 `docs/prd/L1_BILLING.md` §3.4·§4.1·§8)

### 이용 권한 게이트 — 402 `subscription_required`

아래 7개 라우트는 `authenticate` → 국외 이전 동의 게이트 `requireOverseasConsent`(정책 2026-12 P1b, 아래 "국외 이전 동의" 절) → `requireEntitlement`(`apps/api/src/middleware/require-entitlement.ts`)를 거친다. 업로드·검증·SSE 헤더보다 앞이므로 solve·resume도 스트림을 열기 전에 JSON으로 응답한다.

| 라우트 |
|---|
| `POST /api/problems/recognize` |
| `POST /api/problems/:problemId/work-lines` |
| `POST /api/problems/:problemId/diagnose` |
| `POST /api/problems/:problemId/solve` (SSE) |
| `POST /api/problems/:problemId/resume` (SSE) |
| `POST /api/problems/:problemId/chat` |
| `POST /api/problems/:problemId/suggestions` |

- 권한 없음(`expired`): `402` + `{ "error": { "code": "subscription_required", "message": "<사유별 문구>", "details": { "reason": "<사유>" } } }`. AI 어댑터를 부르지 않는다. 판정(`expired`)은 바뀌지 않으며, expired일 때만 마지막 유료 구독(status in `active`·`cancel_scheduled`·`past_due`·`expired`·`refunded`, `current_period_end` 최신 1행)을 1회 더 읽어 사유를 정한다(V-5, `decideExpiredReason`). 같은 문구가 `GET /api/billing/status`의 `notice.message`에도 쓰인다. 웹은 `details.reason`으로 분기하지 않는다(결제 유도 팝업 부제는 Figma 고정 문구).

  | `details.reason` | 조건(위에서부터 먼저 맞는 것) | `message` |
  |---|---|---|
  | `trial_ended` | 결제 이력 없음, 또는 무료 이용 종료(`freeAccessEnd`)가 구독 종료 시각(환불이면 `refunded_at ?? current_period_end`)보다 늦음 | 무료 체험이 종료되었어요. Basic으로 학습을 이어가세요. |
  | `refunded` | 마지막 구독이 `refunded` | 환불이 처리되어 Basic 이용이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요. |
  | `canceled` | `cancel_source` 있음(user·app_store·admin·card_deleted·guardian_revoked) 또는 `cancel_scheduled`, Apple 자동 갱신 꺼짐 | Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요. |
  | `payment_failed`(토스) | `past_due`, 또는 `last_renewal_failed_at ≥ current_period_start` | 결제가 완료되지 않아 Basic 이용이 멈췄어요. 카드를 확인해 주세요. |
  | `payment_failed`(Apple) | `past_due`, 또는 `expired`이고 자동 갱신이 꺼지지 않음 | App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요. |
  | `ended` | 그 밖, 또는 사유 조회 실패(차단 유지 + 서버 로그, 오너 결정 D-4) | Basic 구독 기간이 끝났어요. 다시 구독하면 학습을 이어갈 수 있어요. |
- 판정 조회가 실패하면(DB 일시 오류 등) **허용**하고 서버 로그만 남긴다(오너 결정 O2). 결제 테이블이 아직 없으면 코드 기본값(유료 전환 off)으로 판정한다.
- 무료 운영 중(`paid_mode_enabled = false` 또는 `[open_promo_start_at, open_promo_end_at)` 안)이면 사용자 행을 읽지 않고 바로 허용한다.
- 허용(게이트 없음): `GET /api/problems`, `GET /api/problems/:problemId`, `POST /api/problems/:problemId/reopen`, `POST /api/problems/bulk-delete`, `DELETE /api/account/unconsented`, `GET /api/account/overseas-storage-withdrawal/preview`, `POST /api/account/overseas-storage-withdrawal`, `GET /api/billing/status`.
- 웹(2026-11-29): AI 훅 6개(recognize·work-lines·diagnose·solve·resume·chat)가 `ApiError.code`(스트림을 열기 전 응답과 SSE `error` 이벤트의 `code` 모두)를 `shared/api/aiErrorKind`의 `toAiErrorKind`로 나눠 `errorKind`(`subscription_required`/`rate_limited`/`connection`/`other`)로 노출한다. 풀이 화면(`/solve/pencilcanvas`·`/solve/landscape`)은 `subscription_required`면 기존 오류 모달·채팅 인라인 오류 대신 결제 유도 팝업 `SubscriptionRequiredModal`(Figma `501:7693`)을 띄운다 — 부제는 Figma 고정 문구라 서버 `message`는 표시하지 않고, 결제가 열려 있으면 "월 {금액}원으로 시작하기" → `/billing/subscribe`. `rate_limited`(429)는 기존 오류 모달 제목 + 서버 `message`. 그 밖의 실패는 기존 고정 문구 그대로다. 후속 질문 제안(suggestions) 실패는 지금처럼 조용히 숨긴다.
- 권한이 있으면(체험 중·유료 Basic) AI 사용 횟수 한도는 없다(분당 요청 제한만 적용). `POST /api/problems/recognize` 성공 응답은 `problemId`·`recognizedText`·`recognizedLatex`·`createdAt`만 담는다 — 하루 사용량 카운트·상한 필드와 하루 10회 소프트 캡 경고는 Q16(2026-11-29)로 제거했다(`docs/prd/L1_BILLING.md` §1.4).

### GET `/api/billing/status`

인증 필수(없으면 401), 속도 제한 적용, 권한이 없어도 조회할 수 있다. 응답 `200`(`BillingStatusResponse`, `packages/shared-types`):

| 필드 | 타입 | 설명 |
|---|---|---|
| `entitlement` | `"basic_active" \| "open_promo" \| "trial" \| "expired"` | L1 §3.4 우선순위 판정(결제사 무관) |
| `canUseAi` | boolean | AI 라우트의 402 판정과 같은 값 |
| `freeAccessEndAt` | ISO string \| null | `max(체험 종료, 무료 운영 종료)` |
| `trialEndsAt` | ISO string \| null | `profiles.trial_ends_at`(행이 없으면 가입 시각으로 계산) |
| `openPromoEndAt` | ISO string | `billing_settings.open_promo_end_at` |
| `notice` | `{ kind: "open_promo" \| "trial" \| "expired", message }` \| null | 화면 안내 문구(서버가 KST로 만든다, L1 §4.1). Basic 구독 중·유료 전환 off(`paid_mode_enabled = false`)이면 null |
| `subscription` | `{ provider: "toss" \| "apple", status, currentPeriodEnd }` \| null | `basic_active`를 만든 구독 |
| `serverNow` | ISO string | 판정 기준 시각 |
| `expiredReason` | `"trial_ended" \| "payment_failed" \| "canceled" \| "refunded" \| "ended"`(선택) | V-5. `expired`일 때만 넣는다(그 밖에는 키 없음). `notice.kind`는 사유와 무관하게 `"expired"`이고 `notice.message`가 사유별 문구(위 402 표). 웹은 분기하지 않는다 |

- 판정 조회 실패 시 `500 internal_error`(웹은 배너만 숨긴다). 사유 조회만 실패하면 `200` + `expiredReason: "ended"`(중립 문구).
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
- **만 19세 미만 결제 정책(2026-12-20, 약관 v1.2 제6조의8 제2항, 서버 `minorPaymentPolicy`):** 보호자 본인확인 절차를 제공하기 전에는 만 19세 미만(`minor_under_19`)이 Basic(토스·Apple) 결제를 **새로 시작할 수 없다** — 승인된 보호자 동의가 있어도. 열림 조건 = 본인확인 서비스 사용 가능(`IDENTITY_VERIFICATION_ENABLED` + PortOne 설정) **그리고** ~~코드 상수 `GUARDIAN_IDENTITY_FLOW_READY`~~ env `MINOR_BASIC_PURCHASE_ENABLED`(정확히 `"true"`, 기본 off — 2026-12-24 보호자 본인확인 연결, 아래 "보호자 본인확인"). **범위별(2026-12-24 D6):** 이 스위치는 Basic(토스)만 연다. Apple 구매 자격(`purchase-eligibility`·`purchase-start`)과 선불 충전은 env와 관계없이 계속 닫힘(같은 403 reason). 열려 있으면 새 결제(`checkout-preview`·`start`·`confirm`·`retry`, 보호자 동의 요청 POST의 "이미 승인" 판정)는 **보호자 본인확인을 거친 승인 동의만** 인정한다(D5 — 본인확인 전 예전 승인 동의는 새 결제에 쓰지 않고, 동의 요청 POST는 새 pending을 만든다). 정기 갱신은 그대로 예전 승인 동의로 계속된다. 닫혀 있으면 `403 guardian_consent_required` + `details.reason: "guardian_verification_unavailable"`, 메시지 "만 19세 미만은 보호자 본인확인 절차가 준비된 뒤 결제할 수 있어요."(새 ErrorCode 없음 — C2 충전 초안과 같은 이름). 미성년이면 **동의 조회보다 먼저** 막는다. 적용: `checkout-preview` blocker, `checkout/start`·`confirm`, `retry`(incomplete·past_due), `POST /api/billing/guardian-consents`, `GET /api/billing/apple/purchase-eligibility`·`purchase-start`. 바뀌지 않는 것: 보호자 공개 링크(조회·결정·철회), 카드 변경, 정기 갱신·해지 취소(SQL RPC는 승인 동의 기준 그대로).

### GET `/api/billing/status` (Phase 2 추가 필드)

`checkoutAvailable: boolean` — 위 "결제 열림" 판정. false면 웹은 구독 신청 CTA·설정의 구독 신청 행을 그리지 않는다. (타입은 Phase 1 웹 픽스처 호환을 위해 선택 필드 `checkoutAvailable?`로 두었고 서버는 항상 채운다.)

### GET `/api/billing/checkout-preview`

진행 중 주문이 있으면 먼저 정리한다. 열려 있으면 `CheckoutPreviewOpen`:

| 필드 | 설명 |
|---|---|
| `available` | `true` |
| `blocker` | `null`(신청 가능) \| `age_declaration_required` \| `guardian_verification_unavailable`(2026-12-20: 만 19세 미만 + 정책 닫힘 — 승인 동의가 있어도. 웹은 보호자 입력을 열지 않고 안내만) \| `guardian_consent_required` \| `guardian_pending` \| `other_provider` \| `already_subscribed` \| `free_access_active` |
| `ageDeclaration` | `adult_19_plus` \| `minor_under_19` \| null |
| `plan` | `{ id, name, amount, interval }` |
| `todayAmount` | 오늘 결제 금액(원) |
| `nextBillingDate` | `"YYYY-MM-DD"`(KST, 오늘 결제 가정, 월말 규칙 §5.2) |
| `anchorDay` | 결제 기준일 1~31 |
| `termsVersion`·`refundPolicyVersion`·`refundNotice`·`refundPolicyUrl` | `billing_settings` 값(Q-O13) |
| `freeAccessNotice` | `{ willForfeit, freeAccessEndAt, message }` — 체험·무료 운영 중이면 소멸 고지 문구(Q-O14) |
| `retry` | incomplete 구독 + active 카드면 `{ available, card{company,numberMasked}, lastFailureMessage, consentRequired }`, 아니면 null |
| `otherProvider` | `{ provider: "apple", status }` \| null — 진행 중 Apple 구독과 그 상태(3A DA7-5b: 웹이 active와 past_due를 구분한다). 미성년 Apple 구독자가 승인된 보호자 동의가 없으면 `blocker`는 `other_provider`보다 보호자 단계(`guardian_consent_required`·`guardian_pending`, 정책 닫힘이면 `guardian_verification_unavailable`)가 먼저 온다(3A DA7-5). 승인 동의가 있는 Apple 구독자는 정책과 무관하게 `other_provider`. Apple 구독자도 `POST /api/billing/guardian-consents`로 동의를 요청할 수 있다 |

### POST `/api/billing/age-declaration`

본문 `{ declaration: "adult_19_plus" | "minor_under_19" }` → `200 { declaration, declaredAt }`. 미성년 → 성인 재신고는 `409 conflict`(Q-O3). 같은 값 재전송은 처음 시각 유지.

### POST `/api/billing/guardian-consents`

본문 `{ guardianName(1~30자), relation: father|mother|legal_guardian, email }`.

- 미성년 신고가 아니면 `409 age_declaration_required`.
- (2026-12-20) 만 19세 미만 결제 정책이 닫혀 있으면 `403 guardian_consent_required` + `details.reason: "guardian_verification_unavailable"` — 발송기 `503`·승인 동의 재사용 `200`보다 먼저. 저장·발송 없음. 그래서 `GUARDIAN_NOTIFIER=ncp`를 켜도 미성년 결제는 열리지 않는다.
- 같은 조건(플랜·금액·주기) 승인 동의가 있으면 `200 { status: "approved", ... }`(재사용).
- `503 guardian_notifier_unavailable`: ① 발송기가 없을 때 — `GUARDIAN_NOTIFIER`가 비었거나(운영 기본) `ncp`인데 NCP 설정(키·발신 주소·https URL)이 틀렸을 때. ② 메일 발송이 실패했을 때 — NCP 타임아웃(10초)·연결 실패·5xx·인증/권한 오류·거부(4xx)·응답 형식 오류. 이때 발송 기록(`send_count`·`last_sent_at`)은 바뀌지 않아 쿨다운·하루 횟수에 세지 않는다. 자동 재시도는 없다(학생이 다시 누른다).
- pending이 있으면 정보 수정 + 토큰 재발급. **새 토큰·정보는 발송에 성공한 뒤에만 저장한다**(성공하면 이전 링크 무효, 발송 실패 503이면 이전 링크·이전 보호자 정보 그대로 유효). 발송 뒤 그 행이 그사이 pending이 아니게 됐으면(이전 링크로 결정됨 등) `409 conflict`. 재발송 60초 쿨다운·KST 하루 5회 → 초과 `429 rate_limited`(쿨다운이면 `details.resendAvailableAt`).
- 성공 `201 { status: "pending", guardianNameMasked, contactMasked, expiresAt(7일), resendAvailableAt, relation, requestedAt }`(`relation`은 관계 코드 father|mother|legal_guardian, `requestedAt` = 이번 발송 시각). 승인 재사용 `200`은 `relation`만 채우고 `requestedAt`은 null. 링크 원문은 응답에 없다.

### GET `/api/billing/guardian-consents/current`

`200 { status: none|pending|approved|declined|expired|revoked, guardianNameMasked?, contactMasked?, decidedAt?, expiresAt?, resendAvailableAt?, relation?, requestedAt? }`(`requestedAt` = 마지막 발송 시각, 없으면 생성 시각 — 다시 보내면 갱신). 만료된 pending은 조회 시 expired로 바뀐다.

### POST `/api/billing/checkout/start`

본문 `{ planId: "basic_monthly", agreeRecurring: true, agreeTermsRefund: true, shownNextBillingDate: "YYYY-MM-DD" }`(동의 두 개가 true가 아니면 400).

검사 순서: 열림 → Apple 진행 중 `409 subscription_exists_other_provider` → active·cancel_scheduled·past_due `409 already_subscribed` → 연령 미신고 `409 age_declaration_required` → 미성년 + 정책 닫힘 `403 guardian_consent_required` + `details.reason: "guardian_verification_unavailable"`(2026-12-20) → 미성년 + 같은 조건 승인 없음 `403 guardian_consent_required` → 진행 중 주문이 남아 있으면 `409 conflict`.

통과하면 동의 기록(`subscription_consents`: 약관·환불 버전, 보여 준 금액·주기·다음 결제일, 연령 신고, 보호자 동의 id — IP·UA는 정책 2026-12 P1b부터 저장하지 않음(컬럼은 null)) + 12/30부터 `consent_events` `paid_subscription` 1건 → `customerKey`(UUID v4) 없으면 생성 → 이전 started 세션 대체 → 새 세션(60분).

`200 { checkoutId, customerKey, clientKey, successUrl, failUrl }` — `successUrl = ${BILLING_WEB_ORIGIN}/billing/checkout/success?checkoutId=…`, `failUrl = …/billing/checkout/fail?checkoutId=…`. 다른 세션이 결제 중이면 `409 conflict`.

### POST `/api/billing/checkout/confirm`

본문 `{ checkoutId, authKey, customerKey }`(successUrl 쿼리 그대로). 결과 `200 CheckoutResult`.

- 세션이 없거나 남의 것·만료·대체 → `409 checkout_session_invalid`.
- **같은 authKey 재방문**(새로고침·중복 복귀): 토스를 다시 부르지 않고 저장한 결과를 돌려준다. `processing`이면 진행 중 주문을 다시 조회해 정리한 결과.
- `customerKey`가 로그인 사용자의 값과 다르면 `403 customer_key_mismatch`(토스 호출 없음, 마스킹 경고 로그).
- 다른 결제사·이미 구독·보호자 동의를 다시 검사(만 19세 미만 정책 닫힘이면 `403 guardian_consent_required` + `details.reason: "guardian_verification_unavailable"` — 정책이 열려 있을 때 만든 세션도, 청구 없음).
- 동시 요청: 세션 CAS(started → confirming) 하나만 진행, 나머지는 최대 10초 결과를 기다렸다가 같은 결과(아니면 `processing`).
- 빌링키 발급 실패(카드 문제, 토스 4xx) → `200 { outcome: "auth_failed", failure }`. 토스 키 오류·5xx·네트워크·**409·429(결제 3-2a: 처리 중·과다 요청)** → `502 billing_provider_error`(잠시 후 다시 시도).
- 빌링키는 AES-256-GCM으로 암호화해 저장하고 incomplete 구독·주문(orderId, 금액 = plans)을 만든 뒤 빌링 결제(`Idempotency-Key = orderId`).
- `succeeded`: `{ outcome, subscription: { currentPeriodEnd, nextBillingDate }, card }` — 승인 시각 기준 실제 값(Q-O8: 미리보기 뒤 KST 날짜가 바뀌어도 결제는 진행).
- `payment_failed`: `{ outcome, failure: { code, message }, card }` — 구독은 incomplete, Basic 없음, 재시도 가능.
- `processing`: 응답 유실(타임아웃·5xx). 서버가 주문을 조회해 확인하기 전에는 다시 청구하지 않는다. 웹은 잠시 뒤 같은 authKey로 confirm을 다시 보낸다. 생성 5분이 지나도 토스에 결제가 없으면 `payment_failed`.

### POST `/api/billing/retry`

incomplete 구독 + active 카드로 재결제(아니면 `409 conflict`). start와 같은 검사. 본문은 `{ agreeRecurring: true, agreeTermsRefund: true }` 또는 `{}` — `{}`는 마지막 동의가 24시간 안이고 조건(약관·환불 버전·금액·주기)이 같을 때만(Q-O7), 아니면 `400 validation_error`(`details.consentRequired: true`). 진행 중 주문이 있으면 새로 청구하지 않고 그 결과. 응답 `200 CheckoutResult`.

### 보호자 공개 API (로그인 없음)

체인: `Cache-Control: no-store`·`Referrer-Policy: no-referrer` → IP rate limit(20회/10분, 초과 429) → 결제 열림(닫힘 404) → validate. (2026-12-25) 열림은 동의 범위마다 본다 — 구독 동의는 Basic 결제 열림, 충전 동의는 충전 열림(`guardianLinkGate`). **예외: `revoke`는 결제 열림 게이트를 타지 않는다**(최종 QA M-1, 2026-12-09 오너 승인) — 정기결제는 `checkout_opens_at`과 무관하게 돌아가므로 긴급 닫기 중에도 보호자는 철회할 수 있어야 한다(구독 해지 API와 같은 원칙). 조회·결정은 그대로 닫힘 404. 토큰은 32바이트 base64url(43자), DB에는 sha256만. 응답에 보호자·학생 전체 이메일, 토큰 원문을 넣지 않는다(예외: 승인 응답의 `revokeToken` 1회 — Q-16 A안). **토큰이 두 종류다** — 동의 토큰(동의 요청 메일)과 철회 토큰(동의 완료 메일).

| 경로 | :token | 설명 |
|---|---|---|
| `GET /api/guardian-consents/:token` | 동의 토큰 | `200 GuardianConsentView { state, scope, service, studentNickname, studentEmailMasked, plan{name,amount,interval}(충전 동의면 null), credit?(충전 동의일 때 — 아래 "만 19세 미만 충전 동의"), paymentMethods:["card","app_store"], cancelGuide, refundNotice, refundPolicyUrl, termsVersion, minorContractNotice, guardianNameMasked, decidedAt?(approved·declined·revoked), revokedAt?(revoked), identity }`. `identity = { required, verified, storeId?, channelKey? }`(2026-12-24) — `required`면 승인 전에 보호자 본인확인이 필요하고 그때만 포트원 공개값 `storeId`·`channelKey`를 싣는다(웹 VITE env 없음). 없음 404, 만료 410 |
| `POST /api/guardian-consents/:token/identity-verification` | 동의 토큰 | 보호자 본인인증 시작(아래 "보호자 본인확인"). `200 { identityVerificationId, storeId, channelKey }` |
| `POST /api/guardian-identity-verifications/:identityVerificationId/complete` | (본인인증 id) | 보호자 본인인증 완료. `200 { verified: true, verifiedAt }` |
| `POST /api/guardian-consents/:token/decision` | 동의 토큰 | 본문 `{ decision: approve|decline, guardianNameConfirm, guardianRelationshipConfirmed? }`. pending 아니면 `409 conflict`(`details.state`). **본인확인이 필요한 승인**(`identity.required`)은 이름 대조보다 먼저 `403 guardian_identity_required`(`details.reason`: 본인확인 전 `identity_not_verified`, `guardianRelationshipConfirmed: true` 없음 `relationship_not_confirmed` — 이름 시도 횟수를 쓰지 않는다). 거절은 본인확인 없이 된다(D9). 본인확인을 거친 승인은 `consent_events`에 `verification_method = "portone_kg_inicis_unified"`·`verification_reference = 본인인증 id`를 남긴다. 이름 불일치(공백 정규화) `400 validation_error`(`details.remainingAttempts`), 5회째 링크 만료 `410`. 성공 `200 { state: approved|declined, revokeAvailable, decidedAt, revokeToken? }` — 철회 링크는 동의 완료 메일로 보내고, **승인 응답에만** 같은 철회 토큰을 `revokeToken`으로 한 번 돌려준다(Q-16 A안, 메일 발송 실패여도 포함). 거절·재조회(409)·조회 응답에는 없다. 토큰은 서버 로그·알림에 남기지 않고 저장소엔 해시만 둔다 |
| `POST /api/guardian-consents/:token/revoke` | **철회 토큰** | `200 { state: "revoked", provider: toss|apple|null, usableUntil?, revokedAt }`. 토스 active·past_due → 해지 예약(cancel_scheduled, 이미 결제한 기간까지 이용), incomplete → expired, Apple → 기록만. 이미 철회 409, 없음 404. 결제가 닫혀 있어도 동작(토스 호출 없음, DB만) |

#### 보호자 본인확인 (2026-12-24, L1 §4.5 D1~D11)

포트원(PortOne) V2 본인인증, 채널 **KG이니시스 통합인증**(휴대폰 본인확인·간편인증, D1). 미성년 Basic이 열려 있을 때(`IDENTITY_VERIFICATION_ENABLED` + `PORTONE_*` + `MINOR_BASIC_PURCHASE_ENABLED`)만 쓴다(충전 동의는 마지막 env 대신 `MINOR_CREDIT_PURCHASE_ENABLED`, 2026-12-25). 웹은 포트원 브라우저 SDK를 CDN으로 불러 쓰고(npm 의존성 없음, D2), `storeId`·`channelKey`는 서버 응답으로만 받는다. API Secret(`PORTONE_API_SECRET`)은 서버(Render env)에만 있다. 체인은 조회·결정과 같다(no-store·no-referrer → IP 20회/10분 → 결제 열림 게이트(닫힘 404), D8). 저장하는 것은 본인인증 id·확인 시각·방법뿐이다 — 이름·전화번호·생년월일·CI·DI는 저장하지 않는다. 생년월일로 성년 여부만 계산하고, 이름은 학생이 적은 보호자 이름과 같은지 비교만 한다(D4, 2026-12-31 개정 — 비교는 공백·영문 대소문자 무시, 결과는 같은지 여부만 어댑터 밖으로 나온다).

1. **시작** `POST /api/guardian-consents/:token/identity-verification` → `200 GuardianIdentityStartResponse { identityVerificationId, storeId, channelKey }`. 서버가 id를 만든다: `gv_` + 128비트 난수 hex(32자). 유효 30분, 다시 시작하면 이전 id는 무효(D7). 동의 1건당 **한국 시간 하루 5회**(재발송해도 횟수 유지), 초과 `429 rate_limited`. pending 아님 `409 conflict`(`details.state`), 이미 확인함 `409 conflict`(`details.reason: "identity_already_verified"`), 본인확인이 필요 없음(미성년 Basic 닫힘)·설정 없음 `503 identity_verification_unavailable`, 링크 없음 404·만료 410.
2. 웹이 SDK `requestIdentityVerification({ storeId, identityVerificationId, channelKey, redirectUrl })`를 부른다. 모바일 리다이렉트는 전용 복귀 라우트 `/guardian-consent/verify-return`으로 돌아온다(D3, 2026-12-25 구현. SDK가 `identityVerificationId`와 실패 때 `code`를 쿼리로 붙인다 — 실제 창에서 아직 확인하지 않음).
3. **완료** `POST /api/guardian-identity-verifications/:identityVerificationId/complete` → `200 GuardianIdentityCompleteResponse { verified: true, verifiedAt }`. 동의 토큰이 필요 없다(D3 — id가 권한). id 모양(`^gv_[0-9a-f]{32}$`)이 아니면 업체 조회 없이 `400 validation_error`. 서버가 포트원 `GET /identity-verifications/{id}`를 다시 조회해 `status = VERIFIED`·id 일치·채널 키 일치·**만 19세 이상**·**이름 일치**(학생이 적은 보호자 이름)를 확인하고 CAS(같은 id·미확인·pending)로 기록한다.
   - 없는 id·이전 id `404 guardian_token_invalid` / 동의가 pending 아님 `409 conflict`(`details.state`), 링크 만료 `410 guardian_token_expired` / 이미 확인 `409 conflict`(`details.reason: "identity_already_verified"` — 웹은 확인된 것으로 다시 조회하면 된다)
   - 발급 30분 초과 `410 identity_verification_expired`(업체 조회 없음 — 다시 시작)
   - 미완료·실패·다른 채널·id 불일치·포트원에 없음 `409 identity_not_verified`(`details.reason`: `not_verified` | `not_found` | `birth_date_unreadable` | `name_unreadable`)
   - 본인인증한 사람이 만 19세 미만 `403 guardian_not_adult`(기록하지 않는다)
   - 본인인증한 사람의 이름이 학생이 적은 보호자 이름과 다름 `403 guardian_name_mismatch`(기록하지 않는다. 응답에 이름 없음. 다시 시작할 수 있고 하루 5회 한도에 든다)
   - 포트원 장애·시간 초과·인증 오류 `503 identity_verification_unavailable`(같은 id로 30분 안에 다시 시도 가능). 운영 알림 `guardian_identity_provider_failed`(warn, 집계)·`guardian_identity_config_invalid`(critical, 401·403·설정 없음) — id·시크릿·응답 본문은 싣지 않는다.
4. **결정**: 위 decision 행. 승인 = 본인확인 완료 + `guardianRelationshipConfirmed: true`(법정대리인 관계 확인, D11 — 문구는 Figma). RPC `billing_guardian_decide(..., p_require_identity)`가 DB에서 한 번 더 확인한다.

초기화: 학생이 재발송·정보 수정해 동의 토큰이 바뀌거나 링크가 만료되면 발급 id·확인 시각을 비운다(DB 트리거 `guardian_consents_identity_reset`, 마이그레이션 `20270209000000_guardian_identity.sql`). 새 링크로 다시 본인확인한다.


---

## 결제·구독 Phase 3-1 (L1 `docs/prd/L1_BILLING.md` §5·§8, 계획 `.omc/plans/billing_phase3.md` §2.4·§3)

구독 관리·해지·결제내역·카드 변경·past_due 재결제·정기 작업·관리자 환불. 타입은 모두 `packages/shared-types`(`BillingSubscriptionResponse`, `CancelSubscriptionResponse`, `UndoCancelResponse`, `PaymentHistoryResponse`, `PaymentItem`, `CardChangeStartResponse`, `CardChangeResult`, `BillingTickResponse`, `AdminRefundResponse`). 토스 웹훅과 Apple은 3-2·3A 범위라 아직 없다.

### 공통

- **사용자 API 체인**: `authenticate → rateLimiter → (validate) → handler`. `requireBillingOpen`·`requireEntitlement`는 **붙이지 않는다** — 결제를 긴급히 닫거나 체험이 끝나도 해지·해지 취소·결제내역 조회는 되어야 한다(사용자 권리, 계획 위험 R8). 다만 카드 변경은 토스 키가 필요해 env 결제 설정(위 "결제 열림" 1~4번)이 유효할 때만 열린다(DB `checkout_opens_at`과는 무관). past_due 재결제(`retry`)는 기존대로 `requireBillingOpen`을 거친다.
- 날짜는 모두 서버가 KST로 계산한 `"YYYY-MM-DD"`다. `…LastDay`·`usableUntilDate`는 **마지막 이용일(포함)**, `currentPeriodEnd`·`periodEnd`는 반열린 구간 끝(다음 기간 시작 시각, ISO)이다. 웹은 날짜를 계산하지 않는다.
- 해지·구독 조회·카드 변경 시작은 본문을 쓰지 않는다(보내도 무시).
- 새 오류 코드: `subscription_not_found`(404), `not_cancellable`(409), `cancel_not_scheduled`(409), `period_ended`(409), `managed_by_app_store`(409), `refund_exceeds_amount`(409), `refund_in_progress`(409), `order_not_found`(404), `admin_unauthorized`(401·403), `internal_unavailable`(503), 3-3 `cancel_not_undoable`(409). 기존 `guardian_consent_required`·`checkout_session_invalid`·`customer_key_mismatch`·`billing_provider_error`·`billing_unavailable`·`conflict`·`validation_error`·`rate_limited`는 재사용한다.

### GET `/api/billing/subscription`

구독 관리 화면(8A/8B/8D) 데이터. 호출 시 해당 사용자의 기간이 끝난 구독을 먼저 만료 처리한다(지연 만료). 가장 최근 구독 1건을 보여 주며, 구독 이력이 없으면 `provider`·`status`·금액·날짜·카드가 모두 `null`, `cancelScheduled: false`, `actions`가 전부 false다. 응답 `200`:

| 필드 | 타입 | 설명 |
|---|---|---|
| `provider` | `"toss" \| "apple" \| null` | |
| `status` | `SubscriptionStatus \| null` | `incomplete`·`active`·`cancel_scheduled`·`past_due`·`expired`·`refunded` 등 |
| `planName`·`amount` | string·number \| null | `plans` 값(원) |
| `currentPeriodEnd` | ISO string \| null | 반열린 구간 끝 |
| `currentPeriodLastDay` | `"YYYY-MM-DD"` \| null | 현재 기간 마지막 이용일(active에서도 준다 — 8C "M월 D일까지" 문구용) |
| `nextBillingDate` | `"YYYY-MM-DD"` \| null | 토스 `active`이고 기간 안일 때만. 해지 예약·past_due·만료·Apple은 null |
| `usableUntilDate` | `"YYYY-MM-DD"` \| null | 해지 예약·past_due이고 기간 안일 때 마지막 이용일. 그 밖은 null |
| `cancelScheduled` | boolean | `status === "cancel_scheduled"` |
| `canUndoCancel` | boolean | 토스 해지 예약이고 기간 안. 관리자 해지 예약(`cancel_source = 'admin'`, 환불 `keep_until_period_end`)은 false(3-3) |
| `card` | `{ company, numberMasked } \| null` | 토스 구독의 결제 수단. 번호는 마스킹된 값. `company`는 짧은 카드사 이름(예: `"현대"`, 한글 이름이 없으면 `"BC"`·`"AMEX"`·`"JCB"`) 또는 null — 빌링키 발급 응답의 최상위 `cardCompany`가 있으면 그 값, 없으면 `card.issuerCode`를 토스 카드사 코드표(`tossCardCompany.ts`, docs.tosspayments.com/codes/org-codes)로 바꾼 값, 표에 없는 코드면 null. 다른 응답의 `card{company,numberMasked}`(checkout·retry·카드 변경 결과)도 같다 |
| `cardStatus` | `"active" \| "replaced" \| "deleted" \| null` | |
| `pastDue` | `{ failedAt, message } \| null` | `past_due`일 때만. `message`는 마지막 실패 시도의 사유 |
| `guardian` | `{ status, decidedAt, nameMasked } \| null` | 미성년 신고자만. 동의 이력이 없으면 `{ status: "none", decidedAt: null, nameMasked: null }` |
| `actions` | `{ cancel, undoCancel, changeCard, retry, manageInAppStore, cancelImmediate?, requestGuardian? }` | 아래 표 |
| `notice` | string \| null | 서버 문구(해지 예약 "M월 D일까지 이용할 수 있고, 이후 결제는 진행되지 않아요.", past_due, Apple 안내). 토스 `expired`·`refunded`는 V-5b 사유별 문구(402 표의 refunded·canceled·payment_failed·ended — 이 화면은 구독 자체를 설명하므로 `trial_ended`는 나오지 않는다). Apple `expired`·`refunded`는 만료 사유가 `payment_failed`(결제 재시도 끝 만료 — `decideExpiredReason`)일 때만 402와 같은 Apple 결제 실패 문구("App Store 결제가 완료되지 않아 Basic 이용이 멈췄어요. 결제 수단을 확인해 주세요.", 2026-11-29 오너 결정), 해지·환불·종료 만료는 null(3A A6 유지) |
| `noticeCode` | `"card_deleted"` \| `"apple_payment_failed"` \| null(3-2, 생략 가능) | 토스 `active`·`cancel_scheduled`이고 기간 안인데 카드(`cardStatus`)가 `deleted`(토스 `BILLING_DELETED` 웹훅)일 때 `"card_deleted"`. **문구는 웹이 정한다**(오너 O-3) — 서버는 코드만 주고 `notice`는 바꾸지 않는다. 이때도 `actions.changeCard`는 true다(오너 결정 B2). `"apple_payment_failed"`(2026-11-29): Apple `expired`·`refunded`이고 만료 사유가 `payment_failed`일 때 — 문구는 `notice`(Apple 결제 실패 문구), 웹은 Apple past_due와 같은 안내(문구 + iPad 설정 경로)로 그린다. 그 밖은 null |
| `recentPayments` | `PaymentItem[]` | 최근 결제 최신순. 개수는 서버 상수 1건(Figma 8A 실측) |

`actions`(모두 서버가 판정한다):

| 키 | true 조건 |
|---|---|
| `cancel` | 토스 + 기간 안 + `active` 또는 `past_due` |
| `undoCancel` | `canUndoCancel`과 같다 |
| `changeCard` | 토스 + 기간 안 + (`active`·`cancel_scheduled`·`past_due`) + env 결제 설정 유효 |
| `retry` | 토스 `past_due` + 기간 안 + 카드 `active` + 결제 열림(DB·env) |
| `manageInAppStore` | `provider === "apple"` |
| `requestGuardian` | (2026-12-20, 선택 필드) Apple + (`active`·`cancel_scheduled`·`past_due`) + 만 19세 미만 결제 정책 열림. 웹은 true일 때만 "보호자 동의 요청하기"를 그린다(생략 = false) |

오류: 401만(조회 실패는 `500 internal_error`).

### POST `/api/billing/cancel`

해지 예약. 지연 만료 뒤 처리한다. 토스 `active`·`past_due`이고 기간 안인 구독을 `cancel_scheduled`로 바꾼다(`next_billing_at = null`, 이미 낸 기간 끝까지 이용). **이미 해지 예약이면 같은 본문을 돌려준다(멱등).** past_due에서도 가능하다(DQ-5).

`200 { status: "cancel_scheduled", usableUntilDate, message }` — `message`는 "M월 D일까지 이용할 수 있고, 이후 결제는 진행되지 않아요."

| 상태 | code | 조건 |
|---|---|---|
| 404 | `subscription_not_found` | 진행 중 구독 없음 |
| 409 | `managed_by_app_store` | Apple 구독 |
| 409 | `not_cancellable` | `incomplete`·`expired`·`refunded`·기간 종료 |

결제일 00:00~03:00(청구 시도 전)에 해지해도 그날 청구는 일어나지 않는다. 갱신 청구는 `next_billing_at + 3시간` 이후에만 시도하고, 청구 직전 claim이 해지 예약을 다시 확인한다.

### POST `/api/billing/cancel/undo`

해지 취소. 기간 안의 `cancel_scheduled`만 `active`로 되돌리고 `next_billing_at`을 다시 정한다. 결제 시각(결제일 03:00)이 이미 지났으면(`due_now`) 서버가 그 구독 1건의 갱신을 바로 시도한다(같은 claim RPC라 멱등). 정기결제 스위치가 닫혔거나 dry-run이면 시도하지 않는다.

`200 { status: "active" | "past_due", nextBillingDate: "YYYY-MM-DD" | null, renewalAttempted: boolean }` — 즉시 갱신이 실패하면 `status`가 `past_due`, `nextBillingDate`는 null.

| 상태 | code | 조건 |
|---|---|---|
| 404 | `subscription_not_found` | 진행 중 구독 없음 |
| 409 | `managed_by_app_store` | Apple 구독 |
| 409 | `cancel_not_scheduled` | 해지 예약 상태가 아님 |
| 409 | `period_ended` | 이용 기간이 끝남 → 구독 새로 신청 |
| 409 | `cancel_not_undoable` | 관리자가 환불하며 해지 예약한 구독(`cancel_source = 'admin'`, 3-3). 서버가 RPC 전에 먼저 보고, 마이그레이션 3-3 뒤에는 RPC도 `not_undoable`로 막는다 |
| 403 | `guardian_consent_required` | 미성년인데 같은 조건의 승인 동의가 없음(철회 포함, BILL-11) |

### GET `/api/billing/payments`

결제내역(L1 §4.4). 쿼리 `cursor`(문자열, 최대 200자, 이전 응답의 `nextCursor`)·`limit`(정수 1~50, 기본 20). 잘못된 값은 `400 validation_error`.

`200 { items: PaymentItem[], nextCursor: string | null }` — 생성 시각 내림차순(동률은 id), 커서 페이지네이션. **진행 중(`pending`·`unknown`) 주문은 빼고** 실패 주문은 보인다(DQ-10). 3A부터 Apple 거래(`apple_transactions`, 정렬 키 `purchase_date`)를 토스 주문(정렬 키 `created_at`)과 하나의 `(시각, id)` 커서로 병합한다(아래 "결제 3A"). 커서 형식은 그대로다.

`PaymentItem`:

| 필드 | 설명 |
|---|---|
| `id`·`provider`·`kind` | `kind`는 `initial` \| `renewal` \| `retry` \| `apple` |
| `paidAt`·`paidDate` | 승인 시각(ISO)·KST 날짜. 실패 행은 주문 생성 시각 |
| `periodStart`·`periodEnd`·`periodStartDate`·`periodLastDay` | 이용 기간. `periodEnd`는 반열린 끝(ISO), `periodLastDay`는 마지막 이용일(포함) |
| `amount` | 원(승인 금액, 없으면 주문 금액) |
| `status`·`statusLabel` | 아래 표 |
| `receiptUrl` | 토스 영수증 링크. 실패 행은 null. 주문에 저장된 값이 없으면 null |
| `receiptNote` | 토스는 null. Apple 행은 `"Apple 구매 내역에서 확인할 수 있어요"` |

| 주문 상태 | `status` | `statusLabel` |
|---|---|---|
| `paid` | `paid` | 완료 (3A DA7-8: Figma·L1에 맞춰 "결제 완료" → "완료", Apple 행도 같다) |
| `failed` | `failed` | 결제 실패 |
| `partial_canceled` | `partial_canceled` | 부분 환불 |
| `canceled` | `refunded` | 환불 |
| `duplicate`(취소 누적 > 0) | `canceled` | 결제 취소 |
| `duplicate`(아직 취소 전) | `paid` | 중복 결제(취소 예정) |

### POST `/api/billing/card/change/start`

카드 변경 시작(8E/8F). 본문 없음. 지연 만료 뒤, 진행 중 토스 구독(`incomplete` 제외)의 이용 기간 안에서만 연다. 이전 `started` 세션은 대체하고 새 세션(60분)을 만든다. 구독 신청과 카드 변경 세션은 동시에 열리지 않는다.

`200 { changeId, customerKey, clientKey, successUrl, failUrl }` — `successUrl = ${BILLING_WEB_ORIGIN}/billing/card/success?changeId=…`, `failUrl = …/billing/card/fail?changeId=…`.

| 상태 | code | 조건 |
|---|---|---|
| 403 | `billing_unavailable` | env 결제 설정(토스 키·암호화 키·`BILLING_WEB_ORIGIN`·`BILLING_CHECKOUT_ENABLED`)이 유효하지 않음 |
| 404 | `subscription_not_found` | 진행 중 구독 없음 또는 `incomplete` |
| 409 | `managed_by_app_store` | Apple 구독 |
| 409 | `period_ended` | 이용 기간이 끝남 |
| 409 | `conflict` | 진행 중 주문 또는 다른 열린 세션이 있음 |

### POST `/api/billing/card/change/confirm`

본문 `{ changeId, authKey, customerKey }`(`changeId`는 start 응답, 나머지는 successUrl 쿼리 그대로). 검증은 `changeId` 1~64자, `authKey` 1~512자, `customerKey` 1~128자.

`200 CardChangeResult { outcome: "succeeded" | "auth_failed" | "processing", card?, failure?: { code, message } }`

- **같은 authKey 재방문**(새로고침·중복 복귀)은 토스를 다시 부르지 않고 저장한 결과를 돌려준다. authKey는 일회용이라 토스가 같은 값의 재발급을 거절하면 `auth_failed`와 "카드를 다시 등록해 주세요" 문구를 준다.
- 동시 요청은 세션 CAS 하나만 진행하고 나머지는 `processing`을 받는다. `confirming`이 2분 넘게 멈춘 세션은 다음 요청이 인수한다.
- 새 카드를 저장한 뒤 한 트랜잭션(`billing_replace_card`)으로 구독 카드를 교체하고 이전 카드를 `replaced`로 둔다. 그 다음 갱신부터 새 카드로 청구한다.
- 빌링키를 발급했는데 저장에 실패하면 서버가 토스에서 그 빌링키를 한 번 삭제한다(실패하면 `[billing-alert] orphan_billing_key`).
- 카드는 바꿀 수 있는 구독이 없으면 `auth_failed`(`failure.code = "SUBSCRIPTION_CLOSED"`).

| 상태 | code | 조건 |
|---|---|---|
| 400 | `validation_error` | 본문 형식 오류 |
| 403 | `billing_unavailable` | env 결제 설정 무효 |
| 403 | `customer_key_mismatch` | `customerKey`가 로그인 사용자 값과 다름(토스 호출 없음) |
| 409 | `checkout_session_invalid` | 세션 없음·남의 것·카드 변경 세션이 아님·만료·대체 |
| 502 | `billing_provider_error` | 토스 키 오류·5xx·네트워크·409·429(결제 3-2a)(세션에는 `auth_failed`로 기록) |

### POST `/api/billing/retry` — past_due 확장

Phase 2의 incomplete 재결제에 더해 **토스 `past_due` 구독도 재결제**한다(L1 §5.1). 요청 본문·동의 규칙(`{ agreeRecurring: true, agreeTermsRefund: true }` 또는 24시간 안 같은 조건 동의가 있을 때 `{}`)과 응답(`200 CheckoutResult`)은 Phase 2와 같다.

- 주문은 `kind = retry`, 기간 `[current_period_end, 다음 period_end)`, orderId는 무작위(`pq_r_…`). 저장된 카드로 청구한다 — 카드를 바꾸려면 카드 변경이 먼저다.
- 성공하면 기준일을 유지한 채 원래 기간에 이어서 `active`로 돌아간다. 실패하면 `payment_failed`이고 `past_due`가 유지된다.
- 같은 기간의 실패한 갱신 주문과 `period_start`가 같아도 주문을 만들 수 있다(G2: 실패·중복 주문은 고유 인덱스에서 빠진다).
- 추가 오류: `409 period_ended`(기간 종료 → 새로 신청), `409 conflict`(등록된 카드 없음, 구독 상태가 바뀜), `403 guardian_consent_required`(만 19세 미만 정책 닫힘이면 `details.reason: "guardian_verification_unavailable"`, 2026-12-20 — 청구 없음).
- Apple 구독의 `retry`·진행 중 주문이 있는 경우는 Phase 2 규칙대로다.

### 정기 작업 — `POST /internal/billing/tick`·`run-renewals`·`reconcile`

스케줄러(Render Cron Job 10분마다, 보조로 Supabase pg_cron)가 부른다. `/api` 아래가 아니다.

- 인증: `Authorization: Bearer ${CRON_SECRET}`. 사용자 인증·`requireEntitlement`는 없다. 시크릿을 **먼저** 확인하고, rate limit은 인증 **실패**에만 건다(같은 IP에서 분당 30회 넘게 틀리면 `429 rate_limited`). 올바른 시크릿의 호출은 실패 횟수와 상관없이 막히지 않는다.
- `CRON_SECRET`이 비어 있으면 `503 internal_unavailable`(닫힘), 값이 다르거나 헤더가 없으면 `401 unauthorized`(본문에 이유를 넣지 않는다). 비교는 sha256 다이제스트의 `timingSafeEqual`이다. 본문은 쓰지 않는다.
- 세 경로 모두 같은 lease(`billing_tick`, TTL 600초)를 쓰므로 동시에 두 번 불러도 한쪽만 진행한다(이중 청구 방지).

| 경로 | 실행 범위 |
|---|---|
| `/internal/billing/tick` | 대사(+ 3-2 웹훅 유지: 지문 백필·웹훅 재처리) → 만료 스윕 → 갱신(+ 3-2 결제일 지연 알림) → 3-2 토스 일일 대조 → 3A Apple |
| `/internal/billing/run-renewals` | 갱신만(+ 결제일 지연 알림) |
| `/internal/billing/reconcile` | 대사(+ 웹훅 유지) + 토스 일일 대조 + 3A Apple 단계 |
| `/internal/billing/apple/reconcile` | 3A Apple 단계만(알림 재처리 + 일 1회 Apple 대사) |

`200 BillingTickResponse`:

| 필드 | 설명 |
|---|---|
| `ran` | 이번 호출이 작업을 실행했는지 |
| `leaseHeld` | 다른 실행이 lease를 잡고 있어 건너뛰었으면 true(이때 `ran: false`, 나머지 필드는 null, HTTP는 200) |
| `reconcile` | `{ checked, fixed } \| null` — 오래된 진행 중 주문 정리·failed→DONE 복구·세션 고착 정리·미확정 환불 정리(3-2: 같은 키 재전송, 14일 기한)·중복 승인 자동 취소. 실행하지 않았거나 단계가 실패하면 null |
| `expired` | 만료 처리한 구독 수 \| null(`tick`만 실행) |
| `renewals` | `{ due, charged, failed, unknown, skipped, dryRun, enabled } \| null` |
| `apple` | 3A `{ notifications: { processed, ignored, failed }, daily: { synced, drift, failed, historyRecorded } \| null } \| null` — Apple 서버 기능이 닫혀 있거나 범위 밖(`run-renewals`)이거나 Apple 단계가 실패하면 null. `tick`·`reconcile`·`apple/reconcile`에서 토스 단계 **뒤에** 격리해서 돈다 |
| `tossDaily` | 3-2 `TossDailyReconcileResult \| null` — `{ windowStart, windowEnd, tossTransactions, ordersCompared, mismatches, autoFixed, partial }`. 일 1회 조건(KST 04:30 이후·마지막 성공 20시간+·마지막 시도 30분+)이 아니거나 lease를 못 잡았거나 결제 env 설정이 무효면 null. 예산 `min(150초, tick 상한 530초 − 경과)`, 남은 시간이 없으면 건너뛴다 |

- 갱신은 env `BILLING_RENEWALS_ENABLED=true`, env 결제 설정 유효(`BILLING_CHECKOUT_ENABLED=true`·토스 키 등), DB `billing_settings.renewals_enabled = true`가 **모두** 있어야 `enabled: true`다. 하나라도 아니면 `enabled: false`, `due: 0`으로 아무것도 하지 않는다.
- `dryRun: true`(DB `renewal_dry_run = true`)이면 대상만 세어 로그에 남기고 청구하지 않는다(`skipped = due`).
- 갱신 대상: 토스 `active`, `next_billing_at + 3시간 <= now < current_period_end`. 한 번에 최대 50건. 갱신 실패는 `past_due`이며 자동 재시도는 없다.
- 한 단계가 실패해도 다음 단계는 진행하고 lease는 항상 해제한다. 실패는 `[billing-alert]` 로그와 해당 필드 null로 나타난다.

### POST `/admin/billing/refund` — 관리자 수동 환불

UI 없음(curl/스크립트 전용). `/api` 아래가 아니다. 인증 세 가지를 **모두** 요구한다:

1. 헤더 `X-Admin-Token: ${BILLING_ADMIN_TOKEN}`
2. 헤더 `Authorization: Bearer <관리자 Supabase JWT>`
3. JWT의 사용자 id가 `BILLING_ADMIN_USER_IDS`(쉼표 구분)에 있을 것

체인: 관리자 토큰(실패만 IP별 분당 20회 초과 시 429) → `authenticate` → 사용자 rate limit(분당 20) → 허용 목록 → 본문 검증 → 핸들러. 토큰·허용 목록 중 하나라도 비어 있으면 닫힘(401). 올바른 토큰의 호출은 다른 사람의 실패 때문에 429를 받지 않는다.

요청 본문:

| 필드 | 제약 |
|---|---|
| `orderId` | 토스 `orderId`(`payment_orders.order_id`), `^[A-Za-z0-9_-]{6,64}$` |
| `amount` | 선택. 양의 정수(원). 없으면 남은 전액 |
| `reason` | 1~200자(공백 제거 후) |
| `entitlementAction` | `"revoke_now"`(구독을 `refunded`로, 즉시 이용 중단 — **구독의 현재 기간 주문에만**, 3-3) \| `"keep_until_period_end"`(해지 예약 — 기간 끝까지 이용, 다음 결제 없음) \| `"none"`(구독 불변 — 중복 결제 수동 환불용) |
| `idempotencyKey` | `^[A-Za-z0-9_-]{8,128}$`. 토스 취소 `Idempotency-Key`로 쓰인다 |

`200 { refundId, status: "done" | "unknown", canceledAmount, orderStatus, subscriptionStatus }` — `unknown`은 토스 응답을 확정하지 못한 상태다. 3-2부터 같은 `idempotencyKey`로 다시 호출하거나 tick이 돌면 **같은 키로 저장된 금액·사유를 다시 보낸다**(이번 호출의 `amount`·`reason`은 쓰지 않는다 — 토스가 같은 키의 첫 결과를 재생하므로 이중 취소가 없다). 재전송 결과를 못 받으면 10분 → 30분 → 2시간 → 6시간 → 24시간 간격으로 tick이 다시 보내고, 같은 5xx가 3회 이어지면 조회 뒤 `failed`(`REPLAY_SERVER_ERROR`), 생성 14일 뒤에는 조회만 하고 `failed`(`UNRESOLVED_EXPIRED`)로 푼다(`docs/DEPLOYMENT.md` "런북: 미확정 환불"). 토스 4xx도 먼저 조회해 이미 취소돼 있으면 `done`이다. 전액 환불이면 `orderStatus`가 `canceled`, 일부면 `partial_canceled`다.

| 상태 | code | 조건 |
|---|---|---|
| 400 | `validation_error` | 본문 형식 오류 |
| 401 | `admin_unauthorized` | `X-Admin-Token` 없음·불일치, 또는 토큰·허용 목록 미설정 |
| 401 | `unauthorized` | 관리자 JWT 없음·무효 |
| 403 | `admin_unauthorized` | 사용자 id가 허용 목록에 없음 |
| 403 | `billing_unavailable` | env 결제 설정 무효(토스 키 없음) |
| 404 | `order_not_found` | 주문 없음 |
| 409 | `refund_exceeds_amount` | 요청 금액이 남은 결제 금액보다 큼 |
| 409 | `refund_in_progress` | 같은 주문의 환불이 진행 중 |
| 409 | `conflict` | 환불할 수 없는 주문, 같은 멱등 키가 다른 주문에 쓰임, 같은 키의 이전 환불이 실패(새 키로 재요청), `revoke_now`인데 지난 기간 주문(주문 `period_end` ≠ 진행 중 구독의 `current_period_end`, `details.reason: "revoke_past_period"` — 3-3, 환불 행·토스 호출 없음. `none`·`keep_until_period_end`로 다시 보낸다) |
| 429 | `rate_limited` | 같은 IP의 토큰 인증 실패가 분당 20회 초과, 또는 관리자 사용자 분당 20회 초과 |
| 502 | `billing_provider_error` | 토스가 취소를 거절(`details.code`에 토스 오류 코드) |

판정 순서(서버 사전 검사와 RPC `billing_request_refund`가 같다): 같은 `idempotencyKey`의 기존 환불(이어 가기) → 주문 없음 404 → 환불할 수 없는 주문 상태 409 → `revoke_now` + 지난 기간 주문 409 `revoke_past_period` → 같은 주문의 진행 중 환불 409 `refund_in_progress` → 금액 초과 409. 같은 키 재호출은 기간이 넘어간 뒤에도 `revoke_past_period`로 막히지 않고 저장된 환불을 이어 간다.

적용 단계 가드(3-3, 마이그레이션 3-3 `billing_apply_refund`): 미확정(`requested`·`unknown`)이던 `revoke_now` 환불이 갱신 결제 뒤에 `done`으로 반영되면(그 사이 주문이 지난 기간이 됨) 주문·환불 기록은 반영하되 구독은 `refunded`로 바꾸지 않는다(`none`으로 낮춤) — 응답 `subscriptionStatus`는 `active` 등 그대로, 환불 행 `error_code = 'REVOKE_PAST_PERIOD_DOWNGRADED'`, `[billing-alert] refund_revoke_downgraded`(critical). tick 재전송과 같은 키 관리자 재호출 모두 같다.

모든 호출은 `[billing-admin]` 로그(관리자 id는 마스킹, orderId, 금액, 권한 조정, 결과)로 남는다. Q2 결정(관리자 수동 환불, 2026-11-29)에 따라 서버는 환불 금액·청약철회 기간을 계산하지 않는다 — 금액은 관리자가 약관 v1.2 환불 조항을 보고 정한다. 절차는 `docs/DEPLOYMENT.md` "런북: 관리자 수동 환불(Q2)".

## 결제·구독 Phase 3-2 (계획 `.omc/plans/billing_phase3_2.md` §2·§3·§4)

### POST `/api/billing/webhook` (공개 — 토스 웹훅)

토스 개발자센터에 등록하는 웹훅 URL(이벤트 `BILLING_DELETED`만). 사용자 인증·`requireEntitlement`는 없고 **서명으로만** 인증한다.

- 본문: 원문 그대로(`Content-Type` 무관, 최대 64KB). 전역 `express.json()`보다 **앞**에 마운트해 원문 바이트로 서명을 검증한다.
- 헤더: `tosspayments-webhook-signature`(`v1:<base64>`, 콤마로 여러 개), `tosspayments-webhook-transmission-time`(epoch 초(소수점 허용)·밀리초·ISO 모두 허용. 오프셋 없는 ISO는 KST로 해석 — 서버 TZ와 무관), 선택 `tosspayments-webhook-transmission-retried-count`. 모르는 헤더는 무시한다.
- 검증: `HMAC_SHA256(TOSS_WEBHOOK_SECRET, 원문 + ":" + transmission-time)`이 `v1` 값 중 하나와 같아야 한다. 키를 문자열 바이트(utf8)로 볼지 16진수 바이트(hex)로 볼지는 `TOSS_WEBHOOK_KEY_FORMAT`(`utf8`|`hex`)으로 고정하고, 비우면 둘 다 시도한다. 전송 시각이 서버 시각과 5분 넘게 차이 나면 거부한다.
- 중복 제거: `eventId`가 있으면 `evt:{eventId}`, 없으면 `body:{sha256(원문)}`. 같은 이벤트가 다시 와도 200이고 상태는 한 번만 바뀐다.
- `BILLING_DELETED`(`data.billingKey`): 빌링키 지문으로 카드를 찾아 `billing_methods.status = 'deleted'`. **구독 상태는 바꾸지 않는다** — 다음 갱신 claim이 `no_card`로 `past_due`가 된다. 사용 중인 카드였으면 `[billing-alert] billing_key_deleted`(warn), 구독 조회는 `noticeCode: "card_deleted"`. 지문 백필 전이면 저장만 하고 tick이 백필 뒤 다시 처리한다. 그 밖의 이벤트는 `ignored`로 저장만 하고 토스를 부르지 않는다.
- 원문·billingKey는 로그·DB에 남기지 않는다(DB에는 허용 목록 필드와 지문만).

| 상태 | code | 조건 |
|---|---|---|
| 200 | — | `{ ok: true }` — 저장 성공(처리 결과와 무관. 처리 실패는 tick이 다시 한다) |
| 400 | `validation_error` | 서명은 맞지만 본문이 JSON 객체가 아님 |
| 401 | `webhook_signature_invalid` | 서명 헤더 없음·형식 오류·불일치, 시각 없음·해석 불가·5분 초과 |
| 413 | `payload_too_large` | 64KB 초과 |
| 429 | `rate_limited` | 같은 IP의 **실패**(400·401·413)가 분당 100회 초과. 정상 서명 요청은 세지도 막지도 않는다 |
| 500 | `internal_error` | 저장 실패(토스가 재전송한다) |
| 503 | `webhook_unavailable` | `TOSS_WEBHOOK_SECRET` 미설정(기본 닫힘, 실패로 세지 않음) |

### GET `/internal/billing/renewal-preview?from=&to=` (CRON_SECRET, 읽기 전용)

갱신 켜기 전 대상 확인용. 인증·실패 제한은 tick과 같다. `from`·`to`는 ISO 시각(`Z` 권장, `+09:00`은 `%2B09:00`으로 인코딩). 생략 시 지금부터 72시간, 최대 14일(넘으면 `from + 14일`로 자른다). `to <= from`이거나 형식이 틀리면 `400 validation_error`. DB를 바꾸지 않는다.

`200 RenewalPreviewResponse`:

| 필드 | 설명 |
|---|---|
| `from`·`to` | 실제로 본 창(ISO) |
| `switches` | `{ envEnabled, configOk, dbEnabled, dryRun, charging }` — `charging`은 세 스위치가 열리고 dry-run이 아닐 때 true |
| `lastTick` | `{ finishedAt, result } \| null` — 마지막 tick(lease `billing_tick`) |
| `summary` | `{ total, amount, ok, no_card, guardian_missing, inflight, already_ordered }` — `amount`는 `ok` 건 금액 합 |
| `items[]` | `{ subscription, user, nextBillingAt, attemptAt, currentPeriodEnd, amount, predicted }`. `subscription`·`user`는 앞 4자 + `****`. 대상은 토스 `active` 중 청구 시각(`next_billing_at + 3시간`)이 `[from, to)`. `predicted`는 claim과 같은 순서: `already_ordered`(이 기간 주문 있음) → `no_card` → `guardian_missing` → `inflight`(진행 중 주문, claim의 busy) → `ok` |

### GET `/internal/billing/reconcile-report?date=` (CRON_SECRET)

토스 일일 전체 대조 보고서(`billing_reconcile_reports`). `date`(KST `YYYY-MM-DD`)를 주면 그날 하루, 없으면 최근 7일(최신순). 형식이 틀리면 `400`.

`200 { reports: [{ runDate, windowStart, windowEnd, tossTransactions, ordersCompared, mismatches, autoFixed, partial, runs, details, updatedAt }] }` — `details`는 불일치 목록 `{ kind, orderId, code? }`(최근 200건). 같은 날 이어서 실행(partial 재개)하면 건수가 누적되고 `runs`가 늘어난다.

### 오류 코드(3-2 추가)

`webhook_unavailable`(503), `webhook_signature_invalid`(401).

### 운영 알림(`[billing-alert]`, 3-2)

모든 줄에 `"level":"critical"|"warn"`이 붙고, 같은 알림은 억제 간격(즉시·10분·1시간·6시간·24시간) 뒤에만 다시 나가며 억제분은 `repeat`로 붙는다. 같은 알림이란 kind·주문·구독·사용자·Apple otid·code·단계가 모두 같은 것이다(하나라도 다르면 따로 나간다). 새 종류: `webhook_retry_exhausted`·`daily_reconcile_report_failed`·`renewal_billing_key_invalid`·`renewal_overdue`·`refund_replay_stuck`·`refund_unresolved_expired`·`billing_key_deleted`·`webhook_signature_invalid`·`webhook_processing_failed`·`fingerprint_conflict`·`toss_unknown_order`·`paid_without_toss`·`external_cancel_detected`·`refund_landed_late`·`cancel_amount_mismatch`·`refund_ledger_mismatch`·`daily_reconcile_mismatch`·`daily_reconcile_incomplete`·`tick_gap`(3-3: `refund_revoke_downgraded`). `refund_unresolved_released`는 없어졌다. 전체 목록·level은 `docs/DEPLOYMENT.md` "운영 알림 목록".

## 결제·구독 Phase 3A — Apple 인앱결제 서버 (L1 `docs/prd/L1_BILLING.md` §6A·§8·§9 3A, 계획 `.omc/plans/billing_phase3a.md` §4)

iOS 앱(StoreKit 2)이 쓰는 서버 API와 App Store Server Notifications V2 수신. 공식 라이브러리 `@apple/app-store-server-library`(3.1.0 고정)로
서명(JWS x5c 체인 → 서버가 가진 Apple 루트, ES256, Apple OID, bundleId·environment·appAppleId)을 검증한다. **권한 판정은 결제사를 보지 않는다**
(`GET /api/billing/status` 변경 없음). 서버는 알림 본문을 그대로 믿지 않고 App Store Server API(`getAllSubscriptionStatuses`·`getTransactionInfo`)로
**다시 조회한 서명 응답을 다시 검증**해 상태를 정한다. 모든 엔드포인트에 `requireEntitlement`·`requireBillingOpen`을 붙이지 않는다.

### 열림(기본 닫힘)

| 조건 | 닫혀 있으면 |
|---|---|
| env `APPLE_IAP_SERVER_ENABLED=true` + Bundle ID·API 키(.p8 base64·Key ID·Issuer ID)·받을 환경·(Production이면) App Apple ID·루트 인증서(지문 고정) 유효 | 사용자·관리자 엔드포인트 `403 apple_iap_disabled`, 알림 `503 internal_unavailable`(Apple 재전송), tick의 `apple: null`. Apple API를 부르지 않는다 |
| DB `billing_settings.apple_iap_enabled = true` | **구매 자격 확인(eligibility·purchase-start)만** `403 apple_iap_disabled`. 거래 반영·알림 수신은 env만 본다(Apple이 이미 청구한 거래를 버리지 않기 위해) |
| DB `plans.apple_product_id` 값 | eligibility·purchase-start `403 apple_iap_disabled`. 거래는 상품이 다르면 `400 apple_transaction_invalid(product)` |

- `APPLE_ACCEPTED_ENVIRONMENTS`(기본 `Production`)에 없는 환경의 거래·알림은 `400 apple_transaction_invalid(environment)`. **Xcode·LocalTesting은 항상 거부**한다(라이브러리가 그 환경의 서명 검증을 건너뛰므로 라이브러리에 넘기기 전에 막는다).
- Sandbox 거래는 `APPLE_SANDBOX_ALLOWED_USER_IDS` 사용자에게만 권한을 준다. 그 밖의 사용자는 저장만 하고 `sandbox_not_allowed`(Q26).
- DA-1(잠정): 허용 목록 사용자는 eligibility·purchase-start에서 DB 스위치와 약관 시행일(`checkout_opens_at`) 게이트를 건너뛴다(App 심사용). 약관·환불 버전 값은 있어야 한다.

### GET `/api/billing/apple/purchase-eligibility`

체인: `authenticate → rateLimiter`. 검사 순서: env 설정 → DB 스위치 → 약관 게이트 → 상품 id → (지연 만료 후) 진행 중 구독 → 연령 신고 → 미성년 보호자 동의.

`200 AppleEligibilityResponse { productId, appAccountToken, termsVersion, refundPolicyVersion, shownInterval: "month", guardian: { status: "approved" } | null }`
— `appAccountToken`은 `profiles.customer_key`(UUID). 앱은 StoreKit `purchase(options: [.appAccountToken(uuid)])`에 이 값을 넣는다.

| 상태 | code | 조건 |
|---|---|---|
| 403 | `apple_iap_disabled` | env 닫힘, DB `apple_iap_enabled=false`(허용 목록 제외), `plans.apple_product_id` 없음 |
| 403 | `billing_unavailable` | 약관 게이트 닫힘(시행 전·버전 없음) |
| 409 | `subscription_exists_other_provider` | 토스 active·cancel_scheduled·past_due |
| 409 | `conflict` | 토스 incomplete + 진행 중 주문(pending·unknown) |
| 409 | `already_subscribed` | 진행 중 Apple 구독 |
| 409 | `age_declaration_required` | 연령 미신고 |
| 403 | `guardian_consent_required` + `details.reason: "guardian_verification_unavailable"` | (2026-12-20) 만 19세 미만이고 정책 닫힘 — 승인 동의가 있어도(`purchase-start`도 같다) |
| 403 | `guardian_consent_required` | 만 19세 미만이고 같은 조건(플랜·금액·주기)의 승인 동의 없음(Q23 기본안: App Store 가격 = 27,000원) |

### POST `/api/billing/apple/purchase-start`

본문 `{ productId, shownAmount: int(원, 0~10,000,000), displayPrice: string(1~32, StoreKit displayPrice), agreements: { terms: true, autoRenew: true, refund: true } }`.
eligibility 검사를 다시 하고 `subscription_consents`에 `provider='apple'`, `apple_product_id`, `shown_amount`, `shown_display_price`, 약관·환불 버전, 연령, 보호자 동의 id를 남긴다(IP·UA는 P1b부터 저장하지 않음). 12/30부터 `consent_events` `paid_subscription`(scope.provider `apple`) 1건도 남긴다.
금액은 **보여 준 값의 기록**일 뿐 청구액이 아니다. `200 { consentId, appAccountToken, productId }`. productId가 다르거나 동의가 빠지면 `400 validation_error`. 오류는 eligibility와 같다.

### POST `/api/billing/apple/transactions`

첫 구매·미완료 거래(`Transaction.updates`)·복원 공통. 본문 `{ signedTransaction: string(≤16KB, Transaction.jwsRepresentation), source?: "purchase" | "updates" | "restore" }`.

처리: env 설정 → JWS 검증 → 자동 갱신 구독·우리 상품 → `appAccountToken` = 내 `customer_key`(없으면 이 otid가 이미 나에게 연결돼 있을 때만, DA-2) → 재조회 →
RPC `billing_apple_apply_snapshot`(otid 연결은 한 번 정해지면 다른 계정으로 바뀌지 않는다). 같은 거래를 다시 보내도 행 수·응답이 같다(멱등).

`200 AppleTransactionResponse { outcome, basicActive, currentPeriodEnd, finish, notice }`

| `outcome` | 뜻 |
|---|---|
| `active`·`cancel_scheduled`·`past_due`·`expired`·`refunded` | 반영된 Apple 구독 상태 |
| `other_provider_conflict` | 토스 구독이 진행 중이라 권한에 반영하지 않음(거래는 저장, `notice`에 Apple 환불 요청 안내, 운영 알림) |
| `other_apple_subscription` | 같은 사용자가 다른 Apple ID로 이미 구독 중(DA-4) |
| `sandbox_not_allowed` | 허용 목록 밖 Sandbox 거래(저장만) |

`finish: true`면 서버에 확정 기록됐으므로 앱이 `transaction.finish()` 해도 된다. 502면 finish하지 않고 다음에 다시 보낸다.

| 상태 | code | 조건 |
|---|---|---|
| 400 | `apple_transaction_invalid` | `details.reason`: `signature`(서명·체인 위조, OID 누락, 변조, alg) \| `chain`(x5c 형식, 인증서 유효 기간) \| `bundle` \| `environment` \| `product` \| `type` \| `malformed` \| `not_found`(Apple에 없음) |
| 409 | `apple_transaction_owned_by_other_user` | 거래의 appAccountToken이 다른 사용자 것, token 없음 + 내 연결 아님, otid가 다른 계정(또는 삭제된 계정)에 연결됨 |
| 403 | `apple_iap_disabled` | env 닫힘 |
| 502 | `billing_provider_error` | Apple API 5xx·429·네트워크, OCSP 확인 네트워크 실패 |

### POST `/api/billing/apple/notifications` (공개 — App Store Server Notifications V2)

App Store Connect에 운영·샌드박스 모두 `https://pocketq-api.groundmoyo.com/api/billing/apple/notifications`를 등록한다. 인증 헤더 없음(Apple JWS로 검증).
본문 `{ signedPayload: string(≤64KB) }`. **실패만 제한한다**(3A QA): 잘못된 JSON·100KB 초과·스키마 오류·서명 검증 실패만 IP별로 세고, 분당 300회를 넘긴 실패는 400 대신 `429 rate_limited`로 답한다. 정상 알림은 세지도 막지도 않는다(TRUST_PROXY_HOPS 필수 — `docs/DEPLOYMENT.md`). 이 경로는 전역 JSON 파서 앞에서 자체 파싱한다.

1. env 닫힘 → `503 internal_unavailable`(Apple이 재전송한다).
2. 서명·식별 검증 실패 → `400 apple_transaction_invalid`, **저장하지 않고** 상태를 바꾸지 않는다(로그에는 이유 코드만). OCSP 네트워크 실패는 503.
3. `notificationUUID`로 멱등 저장. 이미 processed·ignored면 `200 {}`.
4. 잠금(CAS, TTL 120초) → 처리(재조회 sync) → 종료 기록. 처리는 최대 5초 기다리고, 넘기거나 실패해도 저장이 끝났으므로 `200 {}` — 재처리는 tick이 한다.

처리 규칙(재조회 결과가 단일 기준, 계획 §2.2): `TEST`는 ignored(연결 확인 로그). `SUBSCRIBED`·`DID_RENEW`·`DID_CHANGE_RENEWAL_STATUS`·`DID_CHANGE_RENEWAL_PREF`·`DID_FAIL_TO_RENEW`·`GRACE_PERIOD_EXPIRED`·`EXPIRED`·`REFUND`·`REFUND_REVERSED`·`REVOKE`는 재조회 후 반영.
`PRICE_INCREASE`는 기록만(미성년이면 운영 알림). 그 밖(`CONSUMPTION_REQUEST`·`RENEWAL_EXTENDED`·`REFUND_DECLINED`·`OFFER_REDEEMED` 등)은 ignored — 일 1회 대사가 결국 맞춘다.
연결(binding)이 없으면 거래의 `appAccountToken`으로 `customer_key`를 찾고, 못 찾으면 ignored(`unbound`) + `apple_unbound_notification` 알림.
알림 유형의 기대 상태와 재조회 결과가 다르면 재조회를 따르고 `apple_state_mismatch` 알림. 재시도: 10분 × 2^(시도−1), 상한 24시간, 최대 8회(429는 횟수를 세지 않음).

재조회 → 구독 상태:

| Apple status | renewalInfo·거래 | `subscriptions.status` | `current_period_end` |
|---|---|---|---|
| 1 Active | autoRenewStatus=1 | `active` | 최신 거래 expiresDate |
| 1 Active | autoRenewStatus=0 | `cancel_scheduled`(`cancel_source='app_store'`) | expiresDate |
| 4 Billing Grace Period | — | `past_due`(권한 유지) | gracePeriodExpiresDate |
| 3 Billing Retry | — | `past_due`(기간 지남 → 권한 없음, 진행 중 구독으로 남아 토스 신청은 409) | 마지막 expiresDate |
| 2 Expired | — | `expired` | expiresDate |
| 5 Revoked | 현재 거래 환불 | `refunded`(즉시 권한 없음) | revocationDate |
| 5 Revoked | 가족 공유 철회 등 | `expired` + `apple_revoke` 알림 | revocationDate |

DA-6(잠정): **과거 갱신 거래 하나만 환불**되면 Apple 상태는 Active 그대로이므로 구독은 바뀌지 않고 그 거래만 `refunded`로 남는다(결제내역 "환불").
늦게 서명된 스냅샷만 반영한다(`apple_synced_signed_at`) — 순서가 뒤바뀌어 와도 상태가 되돌아가지 않는다.

### 기존 엔드포인트의 Apple 동작(3A)

| 엔드포인트 | Apple |
|---|---|
| `POST /api/billing/cancel`·`cancel/undo`·`card/change/start` | active·cancel_scheduled·past_due 모두 `409 managed_by_app_store`(변경 없음) |
| `POST /api/billing/checkout/start`·`confirm`·`retry` | 진행 중 Apple 구독(past_due 포함)이면 `409 subscription_exists_other_provider`(변경 없음) |
| `GET /api/billing/checkout-preview` | `otherProvider: { provider: "apple", status }`, 미성년 무동의는 보호자 blocker 우선(위 Phase 2 표) |
| `GET /api/billing/subscription` | `nextBillingDate`: 자동 갱신 켬 `active`이고 기간 안일 때만 = 이용 기간 끝(expiresDate)의 KST 날짜. `currentPeriodEnd`(ISO)는 항상. `usableUntilDate`: `cancel_scheduled`·유예 중 `past_due`이고 기간 안이면 마지막 이용일. `notice`: active·cancel_scheduled는 "App Store에서 결제한 구독이에요…", past_due는 "App Store에서 결제 수단을 확인하거나 구독을 해지해 주세요.", expired·refunded는 null. `actions`는 모두 false이고 `manageInAppStore`만 진행 중일 때 true. 날짜는 서버가 계산한다(웹은 계산하지 않는다) |
| `GET /api/billing/payments` | Apple 행: `provider:"apple"`, `kind:"apple"`, `paidAt`=구매 시각, 기간=구매~만료, `amount`=KRW일 때만 원(아니면 null), `status` paid(완료)·refunded(환불)·canceled(가족 공유 철회 — 결제 취소), `receiptUrl:null`, `receiptNote`. 결제사 충돌·샌드박스 차단으로 권한에 반영되지 않은 거래도 보인다 |
| `POST /admin/billing/refund` | Apple 거래는 다루지 않는다(Apple 환불은 사용자가 Apple에 요청, L1 :531) |

### 정기 작업의 Apple 단계

`tick`·`reconcile`·`apple/reconcile`에서 토스 단계 뒤에 돈다(예외가 토스 단계에 영향 없음).
① 매 tick: 재시도 시각이 된 알림 + 잠금 TTL이 지난 `processing` 알림을 최대 50건 재처리.
② 일 1회(KST 04:00 이후, 마지막 성공 20시간 경과, 마지막 시도 30분 경과, lease `billing_apple_daily`): 진행 중 Apple 구독 전체·최근 7일 안에 닫힌 Apple 구독·연결만 있고 구독이 없는 otid(충돌 보류)를 최대 100건 재조회해 반영하고(`drift`>0이면 `apple_reconcile_drift` 알림),
받는 환경마다 알림 이력(직전 성공 − 1시간 ~ 지금, 처음에는 7일)을 끝까지 넘겨 놓친 알림을 `source='history'`로 저장·처리한다. 시간 예산 120초.

### 관리자 테스트 알림

`POST /admin/billing/apple/test-notification` 본문 `{ environment: "Sandbox" | "Production" }` → `200 { testNotificationToken }`.
`GET /admin/billing/apple/test-notification/:token?environment=Sandbox` → `200 { sendAttempts: [{ attemptDate, result }] }`.
`:token`은 `^[A-Za-z0-9_-]{1,128}$`만 받는다(`/`·`%`·`.` 등은 400 — 라이브러리가 URL 경로에 그대로 붙이므로). 인증은 `POST /admin/billing/refund`와 같은 3중(X-Admin-Token → 관리자 JWT → 허용 목록, 토큰 실패만 IP별 분당 20회). 받지 않는 환경은 400, Apple 닫힘 403, Apple API 실패 502. `[billing-admin]` 로그(토큰 값 없음).

### 오류 코드(3A 추가)

`apple_transaction_invalid`(400), `apple_transaction_owned_by_other_user`(409), `apple_iap_disabled`(403), `payload_too_large`(413).

### 요청 본문 파싱 오류(전역, 3A QA 후속)

모든 JSON 엔드포인트: 잘못된 JSON은 `400 validation_error`, 100KB를 넘는 본문은 `413 payload_too_large`(표준 `{ error: { code, message } }`). 이전에는 500이었다.
서버 로그에는 오류 유형·상태·경로만 남기고(`[errorHandler] 요청 본문 오류 type=… status=… route=POST /…`) 본문 원문·쿼리 문자열은 남기지 않는다. 경로 속 비밀 세그먼트(`/api/guardian-consents/:token…`, `/admin/billing/apple/test-notification/:token`, 그 밖에 32자 이상 불투명 토큰 모양 세그먼트 — UUID 제외)는 `:token`으로 가린다(최종 QA L-2).

### 운영 알림(`[billing-alert]` kind, 3A 추가)

`apple_other_provider_conflict`, `apple_other_apple_subscription`, `apple_owned_by_other_user`, `apple_unbound_notification`, `apple_sandbox_not_allowed`, `apple_minor_without_guardian`(미성년 무동의 Apple 구독 — 권한은 주고 `subscriptions.attention` 표시),
`apple_renewed_after_guardian_revoke`, `apple_price_increase`, `apple_revoke`, `apple_unknown_product`, `apple_state_mismatch`, `apple_notification_failed`, `apple_reconcile_drift`, `apple_api_error`(401·403이면 키 문제), `apple_config_invalid`(기동 시 설정 오류 이유 코드).
otid는 앞 6자만, 사용자·구독 id는 앞 4자만 남긴다. 서명 payload 원문·.p8·JWT는 남기지 않는다.

## 선불 크레딧 C1 (계획 `.omc/plans/billing_credits_plan.md` §3·§4·§6 C1)

스위치 `billing_settings.credits_enabled`(기본 `false`). **off면 아래 모든 동작이 없고 응답·402는 Phase 1~3과 같다.**

### 판정 순서와 402

- `entitlement`: `basic_active` → `open_promo` → `trial` → **`credit`**(잔액 ≥ `credits_per_problem`) → `expired`. Basic·무료 운영·체험 중에는 차감하지 않는다.
- 크레딧 계정이 있는데 잔액 부족: `402 subscription_required` + `details.reason = "credits_exhausted"`(`GET /api/billing/status`의 `expiredReason`도 같다). `notice`는 credit 상태에서 `null`.
  - 사유 우선순위(오너 결정 Q35): 구독 **결제 실패**(`payment_failed` — 토스 past_due·이번 기간 갱신 실패, Apple past_due·결제 실패로 만료)가 있으면 그것이 먼저다. 그 밖(결제 이력 없음·체험 종료·해지·정상 종료·환불)이면 `credits_exhausted`. 어느 쪽이든 이미 차감된 문제는 계속 쓸 수 있고, 새 문제의 402는 같은 사유·문구를 쓴다.
- 인식(`POST /api/problems/recognize`): 차감 없음, 잔액 ≥ 문제당 차감액이어야 한다(미들웨어 402).
- 줄 인식(`work-lines`): 차감 없음, 잔액 ≥ 문제당 차감액 **또는** 이미 차감된 문제.
- `problems.source_problem_id`는 서버만 쓴다 — 사용자 역할(anon·authenticated)이 직접 넣은 값은 DB 트리거가 null로 바꾼다.
- 진단·풀이·이어풀기·질문·추천 질문: 원본 문제당 처음 결과를 받은 호출에서 1회 차감(예약 → 성공 확정 / 오류 반환). 이미 차감된 문제는 잔액 0이어도 계속 쓴다. 풀이·이어풀기(SSE)는 스트림 헤더 전에 예약한다 — 잔액 부족이면 SSE가 아니라 JSON 402. `done`을 보낸 뒤 확정, `done` 전 오류·연결 끊김이면 반환.
- 재열람(`reopen`): 새 문제가 원본 차감 키를 이어받는다(`problems.source_problem_id` = 원본 id). 다시 풀어도 차감 없음.
- 선택 상한(설정값이 있을 때만, 선불 모드에만): 문제당 질문 수(`chat_limit_per_problem`) 초과 → `429 rate_limited` + `details.reason = "chat_limit"`, 차감 없는 인식·줄 인식 KST 하루 횟수(`uncharged_precall_daily_limit`, **아직 차감되지 않은 문제**의 호출만 센다 — 새 문제 인식은 항상, 이미 차감된 문제의 줄 인식은 세지 않음) 초과 → `429 rate_limited` + `details.reason = "precall_daily_limit"`.
- 차감 RPC 오류: 차감 없이 허용 + `[billing-alert]` `credit_charge_failed`(DC-6).

### GET `/api/billing/credits`

로그인 필요, 게이트 없음. 스위치가 off여도 조회된다.

```json
{
  "enabled": false,
  "balance": 320,
  "paidBalance": 300,
  "bonusBalance": 20,
  "creditsPerProblem": 10,
  "wonPerCredit": 100,
  "packs": [
    { "id": "credit_10000", "name": "충전권 10,000원", "amount": 10000, "credits": 100, "bonusCredits": 0, "totalCredits": 100 },
    { "id": "credit_30000", "name": "충전권 30,000원", "amount": 30000, "credits": 300, "bonusCredits": 20, "totalCredits": 320 },
    { "id": "credit_50000", "name": "충전권 50,000원", "amount": 50000, "credits": 500, "bonusCredits": 50, "totalCredits": 550 }
  ]
}
```

`balance`는 지금 쓸 수 있는 잔액(예약 중 제외). 보너스는 유상보다 나중에 차감되고 환불 대상이 아니다(C1 코드 기준 — 2026-12-20 결정으로 C2에서 "충전 거래 FIFO, 거래 안에서 유상 → 그 거래 보너스"로 바뀐다. 아래 C2 절). 크레딧 SQL 적용 전이면 잔액 0·`packs: []`.

### 정기 작업

`POST /internal/billing/tick`(scope `all`)은 만료 단계 뒤에 기한 지난 예약(`hold_ttl_seconds`, 기본 1800초)을 반환하고 응답에 `creditHoldsReleased`를 싣는다.

## 선불 크레딧 C2 (서버 구현 2026-12-20, 운영 미적용 — 계획 `.omc/plans/bill12b_credit_topup_plan.md` §2, L1 `docs/prd/L1_BILLING.md` §6B.4·§6B.6~§6B.8·§8 v1.8)

> **2026-12-20 서버 구현(테스트 키·메모리 저장소로만 검증).** 코드 `apps/api/src/modules/billing/credits/`(creditCheckoutService·creditAdminService·creditOpsService·creditWebhookService·creditSettlement·creditRefundRules·creditPaymentConfig·credits.router), 저장소 `infrastructure/persistence/creditOrderRepository.ts`, 토스 일반결제 `infrastructure/payments/toss/tossPaymentClient.ts`, SQL `supabase/migrations/20270206000000_billing_credits_c2.sql`(검증 `supabase/checks/billing_credits_c2_verify.sql`), 타입 `packages/shared-types`(`CreditCheckout*`·`CreditRefund*`·`CreditOpsTickResult`). 운영은 SQL 미적용·일반결제 키 없음·`credits_enabled = false`라 닫혀 있다. 웹(C4)은 2026-12-20 구현(12B `/billing/credits`, 12C `/billing/credits/success`·`/fail`, 계획 `.omc/plans/c4_credit_web_plan.md`) — 스위치가 닫혀 있으면 진입점이 보이지 않는다. **guardian scope 마이그레이션(`guardian_consents.scope`·`consumed_order_id`·`(user_id, scope)` 인덱스·revoke 분기)은 만들지 않았다** — 별도 파일로 나중에 하며, 그 전까지 미성년 충전은 항상 403이다(아래 "구현과 초안의 차이" 1).
>
> **구현과 초안의 차이(이 절 본문보다 우선):**
> 1. **(2026-12-25 대체 — 아래 "만 19세 미만 충전 동의"가 기준)** 미성년: `MINOR_CREDIT_PURCHASE_ENABLED` env를 만들지 않았다. 충전권 보호자 동의(scope)가 아직 없으므로 `minor_under_19`는 **항상** `403 guardian_consent_required`(본인확인 절차 전이면 기존 `minorPaymentPolicy`와 같은 `details.reason: "guardian_verification_unavailable"`). preview `blocker`는 정책이 닫혀 있으면 `guardian_verification_unavailable`, 열려 있으면 `guardian_consent_required`(`guardian_pending`은 아직 내지 않는다). `apply_paid`는 동의를 소비하지 않는다(`consumed_order_id` 없음).
> 2. 키 모드: 빌링 키(`TOSS_SECRET_KEY`)가 **설정돼 있을 때만** test/live를 비교한다. 두 키 값이 같아도 거부하지 않는다(MID가 같으면 같은 값을 넣는다 — Q39). `BILLING_WEB_ORIGIN`이 origin 형식이 아니면 닫힘. live는 `TOSS_LIVE_KEYS_ALLOWED`일 때만.
> 3. `pricingVersion` = `cpp{creditsPerProblem}-wpc{wonPerCredit}`(설정에서 만든다 — 전용 열 없음). `shownCredits`는 **총 크레딧(유상 + 보너스)**이다.
> 4. start: 승인 중(`confirming`·`unknown`) 주문이 있으면 `409 conflict` + `details.reason: "credit_payment_in_progress"`(새 코드 없음). 이전 `pending`은 `expired`(`failure_code = 'SUPERSEDED'`).
> 5. confirm: 토스 키 오류(401·`UNAUTHORIZED_KEY` 등)는 `502 billing_provider_error` + 주문 `failed`. `NOT_FOUND_PAYMENT_SESSION`·그 밖의 확정 4xx는 `payment_failed`. 5xx·409·429·`ALREADY_PROCESSED_PAYMENT`·타임아웃은 `unknown` → 조회 1회. 다른 요청이 승인 중이면 최대 10초 기다리고, `confirming`이 2분 넘게 멈췄으면 조회로만 정리한다. 토스 승인 금액이 주문과 다르면 지급하지 않고 `amount_mismatch` 알림(`processing`).
> 6. `GET /orders/:orderId`는 `requireCreditsOpen` 뒤다(닫혀 있으면 403). `unknown`·멈춘 `confirming`이면 조회로 정리한 뒤 답한다. `abort`는 닫혀 있어도 받는다(토스를 부르지 않음).
> 7. 동의 이력 `credit_purchase`는 `CONSENT_CUTOVER_AT`(2026-12-30 00:00 KST) 이후에만 남긴다(Basic과 같은 기록기). 키 `credit:{orderId}`.
> 8. `refund-quote` 본문에 선택 `requestedAt`(없으면 지금)을 받는다. 응답 `basis`에 `remainingBonusCredits`·`requestedAt`을 더했고, `reason`에 `order_not_refundable`(지급 안 됨·전액 환불됨)이 있다.
> 9. `refund`: 종류별 필수·금지 필드(`claim`의 `amount`, 그 밖의 `expectedAmount`, `claim` 밖의 `amount`·`reclaim`) 오류는 판정보다 먼저 `400 validation_error`. `requestedAt`은 충전 시각 이후·지금 이전이 아니면 `400 validation_error`(`details.field`). 같은 `idempotencyKey`가 다른 주문·종류에 쓰였으면 `409 conflict`(`details.reason: "idempotency_key_reused"`), 같은 환불이 아직 미확정이면 같은 키로 다시 보낸다. 환불할 수 없는 주문 상태는 `409 conflict`(`details.reason: "order_not_refundable"`). 전액(미환불 0 + 주문 금액)이면 토스에 `cancelAmount`를 보내지 않는다. 거절 시 `200 status: "failed"` + `details.code`.
> 10. 웹훅: 전용 경로 `POST /api/billing/credits/webhook` + `TOSS_PAYMENT_WEBHOOK_SECRET`만 만들었다(같은 MID 분기는 Q39 확인 뒤). 키 해석은 `TOSS_WEBHOOK_KEY_FORMAT`을 같이 쓴다. 저장은 기존 `toss_webhook_events`(~~dedupe `cr:{paymentKey}:{eventType}:{status}`~~ (코드 리뷰 반영) dedupe = `cr:` + sha256(`paymentKey:eventType:status:취소 건수:마지막 취소 transactionKey`) — 200자 제한 안, 두 번째 `PARTIAL_CANCELED`도 새 이벤트로 처리, 재처리 큐 없음 — 실패는 tick 주문 정리·일일 대조가 맞춘다). `pq_` 주문 이벤트는 무시.
> 11. tick 단계 `credit_orders`(토스 일일 대조 뒤·Apple 앞, 최대 60초): 응답 `creditOrders`는 일반결제 키가 있을 때만 생긴다(Basic tick 응답 불변). 결제 없음(404)은 `pending`이면 생성 30분 뒤 `expired`, 승인 시작 뒤 30분이 지나면 `failed`. 환불 재전송은 생성 2분 뒤부터 14일까지, 그 뒤는 `credit_refund_failed` 알림.
> 12. 충전 일일 대조: lease `billing_credit_daily`, KST 05:00 이후·20시간 간격, **전일 KST 하루만** 본다(밀린 창 이어 보기 없음). 한 번에 조회 최대 30건 — 대상(토스 거래 주문 + 창 안 지급 주문)을 orderId 순으로 정렬하고, 상한에 걸리면 `partial`로 끝내며 다음 위치를 lease 결과(`cursorWindowEnd`·`cursorIndex`)에 남겨 30분 뒤 같은 창의 그다음부터 본다(코드 리뷰 반영). 보고서는 `billing_reconcile_reports`에 저장하지 않고 `[credit-reconcile-daily]` 로그만. 원장 정합성은 RPC `credit_reconcile_report`(계정 `balance` = lot 남은 양 합 = 원장 delta 합 — 같은 트랜잭션 행의 시각 동률 때문에 "마지막 `balance_after`" 대신 합으로 본다).
> 13. 새 알림 종류: `credit_paid_recovered`·`credit_mode_mismatch`(warn), `credit_external_cancel`·`credit_ledger_mismatch`·`credit_refund_failed`·`credit_canceled_before_grant`·`credit_order_stuck`·`credit_refund_unclear`(critical). 목록은 `docs/DEPLOYMENT.md`.
> 14. (2026-12-20 코드 리뷰 반영) **지급은 토스 `DONE`일 때만.** 지급 전 주문(`pending`·`confirming`·`unknown`·`failed`·`expired`)이 토스에서 이미 `CANCELED`·`PARTIAL_CANCELED`면 지급하지 않고 주문 `failed`(`failure_code = 'TOSS_CANCELED_BEFORE_GRANT'`) + critical `credit_canceled_before_grant`(confirm·tick·웹훅·일일 대조 모두). **2026-12-20 오너 결정: 취소된 결제에는 크레딧을 주지 않는다.** ~~부분 취소의 남은 금액은 관리자가 판단한다.~~ (2026-12-20 오너 결정) 부분 취소의 남은 금액은 서버가 자동 취소한다(22). 토스 상태가 `READY`·`IN_PROGRESS` 등 미확정으로 승인 시작(없으면 생성) 뒤 **24시간**(`CREDIT_NONTERMINAL_CUTOFF_MS`, 2026-12-20 오너 결정) 넘게 남으면 `failed`(`TOSS_NONTERMINAL_TIMEOUT`) + `credit_order_stuck`. 나중에 토스가 `DONE`이 되면 tick·대조가 지급하고 `credit_paid_recovered`.
> 15. (코드 리뷰 반영) 키 모드: 주문 `toss_mode`가 지금 일반결제 키 모드와 다르면 tick 조회·일일 대조·관리자 환불·환불 재전송이 토스를 부르지 않는다. 열린 주문(`pending`·`confirming`·`unknown`)은 tick 정리 때 `failed`(`TOSS_MODE_CHANGED`)로 닫고 알림 1회(`pending`은 warn `credit_mode_mismatch`, 승인 호출 뒤인 `confirming`·`unknown`은 이전 키로 돈을 받았을 수 있어 critical `credit_order_stuck`). 지급된 주문은 대조 때 `credit_mode_mismatch` 알림만. 관리자 환불은 `409 conflict`(`details.reason: "toss_mode_mismatch"`), confirm은 `409 credit_order_not_payable`(`details.reason: "toss_mode_changed"`, `pending`이면 `failed`로 닫음).
> 16. (코드 리뷰 반영) `begin_confirm`은 paymentKey를 저장하지 않는다. `payment_key`(부분 고유 인덱스)는 `apply_paid`가 **토스 응답의 paymentKey**로만 채운다 — 사용자가 보낸 값이 고유 열을 미리 차지해 다른 주문 지급이 500으로 깨지는 일을 막는다. RPC 시그니처 `credit_order_begin_confirm(p_order_id text)`.
> 17. (코드 리뷰 반영) SQL `credit_order_create`도 보여 준 금액·총 크레딧이 지금 충전권과 다르면 `conditions_changed`(서비스 검사와 생성 사이 변경) → `409 credit_conditions_changed`. 판매 중지(`is_active = false`) 충전권은 `pack_not_found`.
> 18. (코드 리뷰 반영) 관리자 환불의 토스 `Idempotency-Key`는 서버 값 `crf_{refundId}`다(관리자 `idempotencyKey`는 우리 쪽 멱등에만 쓴다, 재전송도 같은 키). 토스가 취소를 4xx로 거절하면 바로 되돌리지 않고 결제를 다시 조회한다: 토스 취소 합계에 이번 금액이 들어 있으면 `done`, 취소가 없고 "이미 취소" 계열(`ALREADY_CANCELED_PAYMENT`·`NOT_CANCELABLE_AMOUNT`·`ALREADY_REFUND_PAYMENT`)이 아니면 `failed`(`refund_release`), 그 밖(재조회 실패, `DONE`이 아닌 취소(`IN_PROGRESS` 등)가 있음, 합계가 애매함)은 `unknown` 유지 + critical `credit_refund_unclear`. SQL `credit_refund_request`는 같은 키가 다른 주문·종류에 쓰였으면 `key_conflict`(→ 9의 `409 idempotency_key_reused`).
> 19. (코드 리뷰 반영) `GET /orders/:orderId`: 환불된 주문(`canceled`·`partial_canceled`)은 `outcome`을 싣지 않고 `status`(+`balance`)로만 알린다(`succeeded`로 보이지 않게). confirm은 그 주문에 `409 credit_order_not_payable`(`details.status`).
> 20. (코드 리뷰 반영) C2 RPC는 모두 `security definer` + `set search_path = public, pg_temp`.
> 21. (2026-12-20 오너 결정) 탈퇴: 결제창만 연 `pending` 충전 주문은 탈퇴를 막지 않는다. 탈퇴 처리(`POST /api/account/overseas-storage-withdrawal`) 때 계정 삭제 전에 그 회원의 `pending` 주문을 `failed`(`failure_code = 'ACCOUNT_WITHDRAWN'`)로 닫는다 — 토스는 우리 confirm(`POST /v1/payments/confirm`) 없이는 청구하지 않으므로, 닫힌 주문은 결제창에서 인증을 끝내도 돈이 나가지 않고 크레딧도 생기지 않는다. 닫는 사이 승인이 시작돼 `confirming`이 되면 `409 withdrawal_blocked`(`credit_payment_in_progress`). 닫기가 DB 오류로 실패해도 탈퇴는 진행한다(탈퇴 뒤 그 주문은 `user_id`가 비어 confirm이 `404`이고, tick이 30분 뒤 `expired`로 닫는다). `confirming`·`unknown`은 지금처럼 탈퇴를 막는다.
> 22. (2026-12-20 오너 결정) **지급 전 일부 취소 → 남은 금액 자동 취소.** 크레딧을 지급하지 않은 주문이 토스에서 `PARTIAL_CANCELED`로 보이면(confirm·tick 조회·웹훅·일일 대조 — 모두 `creditSettlement`의 한 함수 → `creditAutoRemainder.ts`) 크레딧은 주지 않고 남은 금액을 서버가 취소한다. 크레딧 지급은 어떤 경우에도 없다.
>     - 기록: `credit_refunds` 1행(kind `auto_remainder`, `idempotency_key = 'cra_' || order_id` — 주문당 1건, 수수료 0, 회수·원장 없음). RPC `credit_auto_remainder_request(p_order_id, p_amount, p_reason)`(지급된 주문은 `order_granted`, 아직 보내지 않은 행은 금액을 최신 값으로 고침). `credit_refund_apply`는 이 종류의 `done`에서 주문(`failed` 유지)·`refunded_amount`를 바꾸지 않는다.
>     - 금액: 보낼 때마다 `GET /v1/payments/orders/{orderId}`로 다시 조회해 `totalAmount − DONE 취소 합`. 0 이하면 할 일 없음(`done`). `DONE`이 아닌 취소가 있으면 보내지 않고 다음 tick(warn `credit_auto_remainder_pending`). 보낸 뒤 금액이 바뀌면 다른 금액을 같은 키로 보내지 않고 `failed` + critical.
>     - 토스: `POST /v1/payments/{paymentKey}/cancel` `{cancelReason: "결제 일부 취소로 남은 금액 자동 환불", cancelAmount: 남은 금액}`, `Idempotency-Key = cra_{orderId}`. 같은 프로세스의 동시 감지는 한 번으로 묶고, 여러 인스턴스는 같은 키가 막는다.
>     - 결과: 성공 → `done` + warn `credit_auto_remainder_done`. 4xx → 재조회해 전부 취소됐으면 `done`, 아니면 `failed` + critical `credit_auto_remainder_failed`(자동 재시도 중단, 관리자 처리). 네트워크·5xx·409·429 → `unknown`, tick의 환불 재전송(생성·마지막 전송 2분 뒤, 14일까지)이 같은 키로 다시 보내고 재전송 3회째에 critical `credit_auto_remainder_failed`(`code: retrying`) 1회.
>     - 웹훅은 5초 예산이라 기록만 하고 전송은 tick이 한다. confirm·tick·일일 대조는 바로 보낸다. 주문 키 모드가 지금 키와 다르면 보내지 않고 `credit_mode_mismatch`. 충전 결제가 닫혀 있으면(키 없음) tick·웹훅·confirm이 돌지 않으므로 보내지 않는다.
>     - 전부 `CANCELED`면 지금처럼 지급 0·알림만(취소할 것 없음).
>     - (리뷰 반영) 늦은 지급 차단: `credit_order_apply_paid`는 `failure_code = 'TOSS_CANCELED_BEFORE_GRANT'`이거나 그 주문의 `auto_remainder` 행이 있으면 `canceled_before_grant`를 돌려주고 지급하지 않는다(confirm이 DONE을 들고 있는 사이 웹훅·tick이 닫은 경우). 서비스는 `payment_failed` + critical `credit_canceled_before_grant`(`code: late_done`).
>     - (리뷰 반영) `credit_canceled_before_grant`는 처음 감지할 때만 낸다: 열린 주문을 닫을 때, 또는 이미 닫힌 주문에서 부분 취소를 처음 볼 때(자동 취소 기록이 아직 없음). 전액 취소된 닫힌 주문은 알리지 않는다(일일 대조 반복 알림 방지).
>     - (리뷰 반영) 마이그레이션 재실행 안전: `credit_refunds_kind_check`를 drop/add해 이미 만든 테이블에도 `auto_remainder`를 넣는다.
> 23. (2026-12-20 오너 결정 D-W2, C4 웹) preview `balance`에 `problems`(= `floor(balance / creditsPerProblem)`, 차감액이 0 이하면 0)를 더했다(타입 `CreditPreviewBalance`). 12B 잔액 줄 "N문제 · M크레딧"은 이 값을 그대로 보여 주고 화면은 계산하지 않는다. confirm·주문 조회의 `balance`(`CreditBalanceSummary`)는 그대로다.
>
> (이하 2026-12-20 초안 원문) 웹 계약은 계획 §2 API 표가 기준이고, 필드 이름·오류 코드는 구현 때 `packages/shared-types`에 넣으면서 확정한다. "확인 필요"는 토스 동작 중 아직 확인하지 않은 것이다. 12/30에는 Basic만 판다 — `credits_enabled = false` 유지, 마이그레이션은 둘로 나눈다: guardian scope(`…_guardian_scope.sql`, `scope` 열·`(user_id, scope)` 인덱스·`billing_guardian_revoke` 분기)는 12/30 이후·1/15 전에, 크레딧 C2(`20270206000000_billing_credits_c2.sql`, 테이블·RPC)는 판매 개시 직전에 따로 적용(POLICY §9, 독립 검토 2026-12-20). 토스 사실 근거는 `.omc/plans/toss_billing_and_payment_plan.md` §1·§3.

### 열림(기본 닫힘)

아래가 **모두** 참일 때만 충전 결제가 열린다. 하나라도 아니면 `checkout-preview`는 `200 { "available": false }`, 그 밖의 사용자 충전 API는 `403 credits_disabled`.

1. DB `billing_settings.credits_enabled = true`(60초 캐시)
2. 약관 v1.2 시행(Basic 결제 열림과 같은 시각·버전 조건)
3. `billing_settings.credit_refund_notice`가 비어 있지 않음
4. env `TOSS_PAYMENT_SECRET_KEY`·`TOSS_PAYMENT_CLIENT_KEY`가 같은 MID·같은 모드의 한 쌍. `_sk_`/`_ck_` 형식만 받는다(결제위젯 `gsk` 거부). 빌링 키 쌍과 test/live 모드가 같아야 한다. 주문에 키 모드(`credit_orders.toss_mode`)를 기록한다. 빌링 키와 계약·MID가 따로인지는 **확인 필요**(L1 Q39)

**심사 계정 예외(2026-12-21):** env `CREDITS_REVIEW_USER_IDS`(Supabase user id, 쉼표 구분)에 있는 계정은 4번 키가 **테스트 키(`test_`)일 때만** 1~3번 없이도 열린다. 약관·환불 버전이 비어 있으면 `v1.2`, 환불 요약이 비어 있으면 기본 문구("충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요. 그 뒤에도 충전일부터 1년 안에는 남은 유상 크레딧을 수수료 없이 환불받을 수 있어요.")를 쓴다. 라이브 키면 목록을 무시한다. 열릴 때 로그 `[creditCheckout] 심사 계정에 테스트 모드로 충전을 엽니다`. 토스 가맹 심사 담당자가 운영 사이트에서 테스트 결제창을 열어 볼 수 있게 하려는 것이다. 테스트 키는 실제로 청구하지 않으므로 다른 회원에게는 열지 않는다. 심사가 끝나면 `docs/DEPLOYMENT.md`의 `CREDITS_REVIEW_USER_IDS` 행대로 테스트 주문·크레딧을 정리한다.

- 사용자 API 체인: `authenticate → rateLimiter → requireCreditsOpen → validate → handler`. `requireEntitlement`는 붙이지 않는다(잔액이 없는 사용자가 충전해야 하므로).
- 요청 본문의 금액·크레딧 값은 청구·지급에 쓰지 않고, 화면에 보여 준 값 비교(`shown*`)에만 쓴다. 금액·지급 크레딧은 항상 `credit_packs`.
- 만 19세 미만(`minor_under_19`): env `IDENTITY_VERIFICATION_ENABLED`와 `MINOR_CREDIT_PURCHASE_ENABLED`(기본 off)가 **둘 다 true일 때만** 열린다(2026-12-25 구현). 하나라도 꺼져 있으면 동의 여부와 상관없이 `403 guardian_consent_required` + `details.reason: "guardian_verification_unavailable"`(D-7). 켜져 있으면 그 충전권의 **쓰지 않은** `scope = 'credit_packs'` 승인 동의가 있어야 한다(주문별 동의, 동의 1건 = 주문 1건).

### 차감 순서(C1 `credit_hold` 재정의)

충전 거래(주문 1건과 그 lot) 오래된 순서 → 한 거래 안에서 유상 → 그 거래 보너스. 정렬 키: C2에서 추가하는 `credit_lots.credit_order_id uuid null FK credit_orders` 기준 (거래 지급 시각, 거래 id — 관리자 지급처럼 주문 없는 lot은 ~~lot id~~ 지급 키 `grant_key`(구현: 같은 지급의 유상·보너스 lot을 한 거래로 묶으려고), kind `paid`=0·`bonus`=1, lot id). 거래별 차감량은 `credit_charges.lot_allocations`와 원장 `hold` 행에 남고, 반환은 같은 lot으로 돌아간다. 응답 형식은 C1과 같다(`GET /api/billing/credits`의 `paidBalance`·`bonusBalance`는 그대로). C1 테스트의 "유상 먼저" 기대값은 바뀐다.

### GET `/api/billing/credits/checkout-preview`

로그인 필요. 12B 화면 데이터. 열려 있으면:

```json
{
  "available": true,
  "blocker": null,
  "ageDeclaration": "adult_19_plus",
  "balance": { "balance": 30, "paidBalance": 30, "bonusBalance": 0, "problems": 3 },
  "creditsPerProblem": 10,
  "wonPerCredit": 100,
  "packs": [
    { "id": "credit_10000", "name": "충전권 10,000원", "amount": 10000, "credits": 100, "bonusCredits": 0, "totalCredits": 100, "problems": 10 },
    { "id": "credit_30000", "name": "충전권 30,000원", "amount": 30000, "credits": 300, "bonusCredits": 20, "totalCredits": 320, "problems": 32 },
    { "id": "credit_50000", "name": "충전권 50,000원", "amount": 50000, "credits": 500, "bonusCredits": 50, "totalCredits": 550, "problems": 55 }
  ],
  "notices": ["…차감 기준(충전 거래 오래된 순서, 거래 안에서 유상 → 보너스)…", "…충전일부터 1년 이용(지나면 소멸, 2026-12-21)…", "…보너스는 현금 환불 대상이 아님…", "…만 19세 미만이면 보호자 동의…"],
  "creditRefundNotice": "충전일부터 7일 안에 하나도 쓰지 않았다면 전액 환불돼요. 그 뒤에도 충전일부터 1년 안에는 남은 유상 크레딧을 수수료 없이 환불받을 수 있어요.",
  "refundPolicyUrl": "/terms-v1.2.html#refund",
  "noChargeNotice": null,
  "termsVersion": "…",
  "refundPolicyVersion": "…",
  "pricingVersion": "…"
}
```

| 필드 | 설명 |
|---|---|
| `blocker` | `null`(충전 가능) \| `age_declaration_required` \| `guardian_verification_unavailable`(본인확인 전 미성년, D-7) \| `guardian_consent_required` \| `guardian_pending` \| `credit_payment_in_progress`(승인 중 주문 있음) — 값 목록은 초안 |
| `guardian` | (2026-12-25) 만 19세 미만이고 미성년 충전이 열려 있을 때만 `CreditGuardianConsentCurrentResponse`(아래 `…/guardian-consents/current`와 같음). 그 밖은 `null` |
| `minorPurchaseOpen` | (2026-12-25) 만 19세 미만 충전이 열려 있는지. 연령 확인 화면 문구를 고른다. 없으면 닫힘으로 본다 |
| `balance.problems` | `floor(balance / creditsPerProblem)` — 서버 값(D-W2, 2026-12-20). 12B 잔액 줄에 그대로 표시 |
| `packs[].problems` | `floor(totalCredits / creditsPerProblem)` — 서버 값, 화면이 계산하지 않는다 |
| `notices` | 결제 전 필수 고지 줄(서버 문구, 순서 그대로 표시). 보호자 문장은 동의 항목이 아니라 고지 줄이다(D-C1). 문구는 위 예시처럼 생략 표기 — 구현 때 확정 |
| `creditRefundNotice` | `billing_settings.credit_refund_notice`(D-C5 기본 문구) |
| `refundPolicyUrl` | "환불정책 보기" 링크. 약관 v1.2 제6조의7 앵커(크레딧 항만의 앵커는 없음) |
| `noChargeNotice` | Basic·체험·무료 운영 중일 때만 "Basic·체험 중에는 차감되지 않아요" 계열 문구, 아니면 `null`(D-C7) |
| `pricingVersion` | 지금 차감 조건 버전. start에 `shownPricingVersion`으로 돌려보낸다 |

- 충전권은 미리 선택하지 않는다(D-C2) — 응답에 기본 선택 값이 없다.

### POST `/api/billing/credits/age-declaration` (2026-12-21 추가)

충전 화면의 나이 신고(`blocker = "age_declaration_required"`일 때). 요청·응답·저장 규칙은 구독용 `POST /api/billing/age-declaration`과 같다(`{ declaration: "adult_19_plus" | "minor_under_19" }` → `{ declaration, declaredAt }`, 미성년 → 성인 재신고 409 `conflict`, 잘못된 값 400). 다른 점은 게이트뿐이다: 구독 판매 게이트가 아니라 **충전 게이트**(`requireCreditsOpen`, 심사 계정 예외 포함)로 열리고, 닫혀 있으면 403 `credits_disabled`.

- 만든 이유: 구독용 경로는 구독 판매가 열려 있어야 해서, 크레딧만 먼저 열면(토스 단건결제 심사 등) 충전 화면에서 나이를 신고할 수 없었다(403 `billing_unavailable` "지금은 구독을 신청할 수 없어요").
- 신고 값은 구독과 같은 `profiles` 칸에 저장된다 — 한 번 신고하면 구독·충전 모두에 쓰인다.

### POST `/api/billing/credits/checkout/start`

본문:

```json
{
  "packId": "credit_30000",
  "agreeConditions": true,
  "agreeTermsRefund": true,
  "shownAmount": 30000,
  "shownCredits": 320,
  "shownCreditsPerProblem": 10,
  "shownTermsVersion": "…",
  "shownPricingVersion": "…"
}
```

- 동의 두 개(① 충전 조건 확인 ② 이용약관·환불 기준 동의)가 `true`가 아니면 `400 validation_error`.
- 검사 순서(초안): 열림 → 충전권 없음·비활성 `404 credit_pack_not_found` → 연령 미신고 `409 age_declaration_required` → 미성년 차단·동의 없음 `403 guardian_consent_required` → 보여 준 값(`shown*`) ≠ 현재 값 `409 credit_conditions_changed`(`details`에 현재 값) → 사용자별 DB 잠금.
- 통과하면 `credit_orders`(`pending`, `order_id = cr_…`, 금액·크레딧은 `credit_packs`, `pricing_version`, 동의 시각·약관·환불 버전, 보여 준 값, 연령 신고, 보호자 동의 id — IP·UA 열 없음) + 12/30 이후 `consent_events` `credit_purchase` 1건(D-4, 키 `credit:{orderId}`, scope `{ orderId, packId, amount, credits, bonusCredits }`, 5년 보관 — 키·scope 모양은 초안).
- 같은 `orderId`로 결제창을 다시 열 수 있는지는 **확인 필요**(L1 Q40). 기본안: start마다 새 주문, 같은 사용자의 이전 `pending`은 `expired`.

`200 { orderId, amount, orderName, customerKey, clientKey, successUrl, failUrl }` — `successUrl = ${BILLING_WEB_ORIGIN}/billing/credits/success`, `failUrl = …/billing/credits/fail?creditOrderId={orderId}`(서버가 붙인다 — 사용자 취소 `PAY_PROCESS_CANCELED` 때 토스는 orderId를 주지 않는다). 토스가 붙이는 쿼리는 아래 confirm·abort 본문으로 넘긴다. orderId는 `cr_` + 32hex(35자, 토스 규칙 10~64자), 주문마다 고유. 웹은 토스 `requestPayment`(카드)로 결제창을 연다.

### POST `/api/billing/credits/checkout/confirm`

본문 `{ orderId, paymentKey, amount }`(successUrl 쿼리 그대로). 결과 `200 CreditCheckoutResult`.

- 주문이 없거나 남의 것 → `404 credit_order_not_found`.
- `amount` ≠ 주문 금액 → `400 credit_amount_mismatch`, 토스를 호출하지 않는다.
- 이미 `paid`(연타·새로고침·중복 복귀) → 토스를 다시 부르지 않고 저장 결과(`succeeded`)를 돌려준다. 지급은 1회.
- 승인할 수 없는 주문(`failed`·`expired`·`canceled`·`partial_canceled`, 키 모드가 바뀐 주문) → `409 credit_order_not_payable`(`details.status`, 키 모드면 `details.reason: "toss_mode_changed"`).
- 미성년 동의를 다시 검사(철회됐거나 **이미 다른 주문에 소비됐으면** `403 guardian_consent_required`, 토스 호출 없음).
- successUrl 복귀 후 **10분 안**에 승인해야 한다. 넘기면 토스가 `NOT_FOUND_PAYMENT_SESSION` → `payment_failed`(만료가 10분인지 30분인지 **확인 필요**, L1 Q42).
- 동시 요청: RPC `begin_confirm`(`pending → confirming`) 하나만 진행, 나머지는 잠시 기다렸다가 같은 결과(아니면 `processing`).
- 토스 `POST /v1/payments/confirm`(`Idempotency-Key` = `cf_{orderId}`). 타임아웃·5xx·`409 IDEMPOTENT_REQUEST_PROCESSING` → `processing`(주문 `unknown`), orderId로 조회만 하고 다시 승인하지 않는다. `DONE`이면 RPC `apply_paid`가 한 트랜잭션에서 주문 `paid` + 유상·보너스 lot + 원장 지급 + 동의 소비(`guardian_consents.consumed_order_id`).

| `outcome` | 의미 |
|---|---|
| `succeeded` | `{ outcome, order: { orderId, amount, credits, bonusCredits }, balance: { balance, paidBalance, bonusBalance } }` |
| `processing` | 응답 유실(타임아웃·5xx) → 주문 `unknown`. 서버가 조회(`GET /v1/payments/orders/{orderId}`)로 확인하기 전에는 다시 승인하지 않는다. 웹은 `GET /api/billing/credits/orders/:orderId`로 다시 확인 |
| `payment_failed` | `{ outcome, failure: { code, message } }` — 주문 `failed`, 지급 0 |

- 토스 키 오류·네트워크 등 확정할 수 없는 서버 오류의 HTTP 상태(`502 billing_provider_error` 재사용 여부)는 구현 때 Basic confirm과 맞춘다(초안).

### POST `/api/billing/credits/checkout/abort`

failUrl에서 부른다. 본문 `{ creditOrderId, code?, message? }` — `creditOrderId`는 서버가 failUrl에 붙인 값, `code`·`message`는 토스 fail 쿼리. 토스 쿼리에 `orderId`가 있으면 `creditOrderId`와 같아야 한다(다르면 `400 validation_error`). 본인 주문이 아니면 404. `pending` 주문을 `failed`로 닫고 `200 { orderId, status }`. 이미 닫힌 주문이면 그 상태를 그대로 돌려준다(멱등). `confirming`·`unknown`·`paid` 주문은 바꾸지 않는다.

### GET `/api/billing/credits/orders/:orderId`

본인 주문만(아니면 404). `200 { orderId, status, amount, credits, bonusCredits, outcome?, balance? }` — `status`는 `pending` / `confirming` / `paid` / `failed` / `unknown` / `expired` / `canceled` / `partial_canceled`. `unknown`이면 조회 시 토스 주문 조회로 정리를 시도할 수 있다(초안). (2026-12-20 구현) `outcome`은 `succeeded`(`paid`, `balance` 포함) / `payment_failed`(`failed`·`expired`) / `processing`(그 밖 진행 중)이고, **`canceled`·`partial_canceled`에는 `outcome`이 없다**(`balance`만) — 웹은 `status`로 "환불된 주문"을 보여 준다.

### GET `/api/billing/credits/history`

구현(2026-12-22). 원장 기준 최신순, `cursor`·`limit`(1~50, 기본 20). 게이트 없음(판매가 닫혀 있어도 조회). 증감 0인 원장 행(`commit`·`refund`)은 빼고, 문제 풀이는 예약(`hold`) 때 한 줄, 풀이를 마치지 못해 반환되면(`release`) 한 줄이 더 붙는다.

```json
{
  "items": [
    { "id": "…", "occurredAt": "2026-12-22T05:10:00.000Z", "kind": "use", "label": "문제 풀이", "delta": -10, "balanceAfter": 310 },
    { "id": "…", "occurredAt": "2026-12-22T05:00:00.000Z", "kind": "charge", "label": "충전", "delta": 320, "balanceAfter": 320 }
  ],
  "nextCursor": null
}
```

`kind`: `charge`(grant "충전") · `use`(hold "문제 풀이") · `use_cancel`(release "풀이 취소로 돌려받음") · `refund`(refund_hold "환불") · `refund_cancel`(refund_release "환불 취소로 돌려받음") · `adjust`(admin_grant "지급"·admin_revoke "회수") · `expire`("이용 기간 만료"). 잘못된 커서 `400 validation_error`.

### 만 19세 미만 충전 동의 (2026-12-25 구현, 운영 닫힘 — L1 §6B.8 CM1~CM7)

> 2026-12-20 초안(`POST /api/billing/guardian-consents`에 `scope`를 넣는 방식)을 대체한다. 구독용 API는 그대로이고 충전용 경로를 따로 둔다. SQL `supabase/migrations/20270211000000_guardian_credit_consent.sql`, 검증 `supabase/checks/guardian_credit_consent_verify.sql`.

**열림:** 충전 열림 + 본인확인 사용 가능 + `MINOR_CREDIT_PURCHASE_ENABLED=true` + `BILLING_ENCRYPTION_KEY`. 닫혀 있으면 요청은 `403 guardian_consent_required`(`details.reason: "guardian_verification_unavailable"`), 메일 발송 없음.

| 경로 | 설명 |
|---|---|
| `POST /api/billing/credits/guardian-consents` | 로그인 + 충전 열림. 본문 `{ packId, guardianName, relation, email }` — 금액은 받지 않는다(서버가 충전권에서 읽는다). `201 GuardianConsentRequestResponse`(새 요청·재발송), 같은 충전권에 쓸 수 있는 동의가 이미 있으면 `200 status: "approved"`(발송 없음). 재발송 60초·하루 발송 상한·토큰 7일은 구독 동의와 같다. 없는·판매 중지 충전권 `404 credit_pack_not_found`, 만 19세 미만 신고가 아니면 `409 age_declaration_required` |
| `GET /api/billing/credits/guardian-consents/current` | `200 CreditGuardianConsentCurrentResponse` = 구독용 `current` 필드 + `packId?`(가장 최근 요청의 충전권) + `approvals[]`(`{ packId, guardianNameMasked, decidedAt, usableUntil }` — 지금 결제에 쓸 수 있는 동의). 이미 결제에 쓴 요청은 `status: "none"`, 승인됐지만 기간이 지났거나 충전 조건이 바뀐 요청은 `"expired"` |

**preview `blocker`:** 닫힘 `guardian_verification_unavailable` → 답을 기다리는 중 `guardian_pending` → 쓸 수 있는 동의 없음 `guardian_consent_required` → 하나라도 있으면 `null`(다른 충전권을 고르면 화면이 새로 요청하게 한다).

**보호자 공개 API(구독과 같은 경로):**
- 조회: `scope: "credit_packs"`, `plan: null`, `credit = { packId, amount, credits, bonusCredits, totalCredits, creditsPerProblem, wonPerProblem }`(요청할 때 저장한 값), `paymentMethods: ["card"]`. `scope`가 없으면 구독으로 본다. `identity.required`는 항상 `true`.
- 결정: 본인확인·관계 확인·이름 대조 규칙은 구독과 같다. 동의 완료 메일의 철회 링크에는 문구를 고르기 위한 `?for=credit`이 붙는다(권한은 토큰뿐).
- 철회: `200 { state: "revoked", scope: "credit_packs", provider: null, creditOrderPaid, revokedAt }`. `creditOrderPaid`가 `true`면 이미 결제한 뒤의 철회다 — 크레딧은 그대로다. 결제가 닫혀 있어도 받는다.

**주문:** `checkout/start`는 조건이 같은 동의를 찾아 `credit_orders.guardian_consent_id`에 묶고, 없으면 `403 guardian_consent_required`(`details.reason` 없음). `confirm`은 토스를 부르기 전에 RPC `credit_order_begin_confirm`이 동의를 다시 확인하고 `guardian_consents.consumed_order_id`에 기록한다. 그사이 철회·만료됐으면 주문을 닫고 403(토스 호출 없음). 승인을 시작한 주문이 `failed`로 끝나면 트리거 `credit_orders_guardian_consent_sync`가 동의를 되돌린다.

### 관리자 — `POST /admin/billing/credits/adjust`·`refund-quote`·`refund`

인증·체인·로그는 `POST /admin/billing/refund`와 같다(3중 인증, `[billing-admin]`). UI 없음.

**`adjust`** — 본문 `{ userId, delta(± 정수, 0 아님), kind: "paid" | "bonus", reason(1~200자), idempotencyKey }` → RPC `credit_admin_adjust`. `200 { result: "applied" | "duplicate", balance }`. 회수할 잔액 부족 `409 credit_adjust_insufficient`.

**`refund-quote`** — 본문 `{ orderId, kind: "withdrawal_7d" | "paid_balance" | "claim" }`. 읽기 전용.

```json
{
  "orderId": "cr_…",
  "kind": "paid_balance",
  "allowed": true,
  "reason": null,
  "amount": 12000,
  "basis": { "orderAmount": 30000, "refundedAmount": 0, "remainingPaidCredits": 120, "wonPerCredit": 100, "withdrawalDeadline": "2027-01-07T23:59:59+09:00" },
  "reclaim": { "paidCredits": 120, "bonusCredits": 20 },
  "fee": 0
}
```

- `withdrawal_7d`: 충전일(`paid_at` KST) 다음 날부터 7일째 23:59:59 KST까지이고 그 주문의 유상·보너스가 하나도 줄지 않았을 때만 `allowed`, `amount` = 주문 금액, 회수 = 전부.
- `paid_balance`: `amount` = 그 주문의 남은 유상 크레딧 × `won_per_credit`, 주문의 미환불 금액 이하. 회수 = 남은 유상 + **그 주문의** 남은 보너스. 다른 주문 보너스·이미 쓴 보너스는 계산에 넣지 않는다. 수수료 0.
- `claim`: `amount`는 `null`, `reclaim`은 그 주문 lot의 남은 양(관리자가 정할 수 있는 최대치)을 보여 준다. 실제 금액·회수 수량은 관리자가 `refund` 본문으로 정한다.
- 안 되면 `allowed: false` + `reason`(`withdrawal_period_over` · `credits_expired`(2026-12-21 — `paid_balance`를 결제 승인 시각 + 1년부터 막음, `claim`은 제한 없음) · `credits_used` · `no_paid_balance` · `hold_active` · `refund_in_progress` — 값은 초안).

**`refund`** — 본문 `{ orderId, kind, requestedAt, expectedAmount(withdrawal_7d·paid_balance 필수), amount(claim만 필수), reclaim(claim만, 선택), reason, idempotencyKey }`.

- `requestedAt`(ISO): 사용자가 환불을 신청한 시각(관리자 입력, `credit_refunds.requested_at`). 3영업일 기한과 `withdrawal_7d`의 7일 판정은 이 값 기준.
- `reclaim: { paidCredits, bonusCredits }`(claim만): 각각 그 주문 lot 남은 양 이하, 기본 0. POLICY §4 유상 사용분 환급은 `amount` = 사용분 × 100원·`reclaim.paidCredits = 0`. 보호자 미동의 결제 취소는 전액 + 남은 크레딧 전부. `withdrawal_7d`(전부)·`paid_balance`(남은 유상 전부 + 그 거래 미사용 보너스)의 회수는 서버가 정하며 `reclaim`을 받지 않는다.

- 판정 순서(초안): 같은 `idempotencyKey`의 기존 환불(이어 가기) → 주문 없음 `404 credit_order_not_found` → 환불할 수 없는 주문 상태 `409 conflict` → 같은 주문 환불 진행 중 `409 refund_in_progress` → 그 주문 lot에 진행 중 차감 예약 `409 credit_hold_active` → 조건 불충족 `409 credit_refund_not_allowed` → 서버 재계산 ≠ `expectedAmount` `409 credit_refund_quote_changed` → `claim` 금액 > 미환불 금액 또는 `reclaim` > lot 남은 양 `409 credit_refund_exceeds`.
- 통과하면 RPC `refund_request`가 `credit_refunds`(`requested`, `fee_amount = 0`) + 원장 `refund_hold`(**회수할 수량만** 묶음 — 이 동안 그 수량은 차감에 쓰이지 않음) → 토스 `POST /v1/payments/{paymentKey}/cancel`(~~`Idempotency-Key` = `idempotencyKey`~~ (2026-12-20 구현) `Idempotency-Key` = `crf_{refundId}`, 머리말 18) → RPC `refund_apply`: 확정이면 원장 `refund`·주문 `canceled`/`partial_canceled`·`done`, 거절·실패 확정이면 원장 `refund_release`·`failed`.
- `200 { refundId, status: "done" | "unknown" | "failed", refundedAmount, reclaimed: { paidCredits, bonusCredits }, orderStatus }`. `unknown`은 tick이 같은 키로 다시 보낸다(재전송·포기 규칙은 Basic 관리자 환불과 같게 — 토스 멱등키가 15일 유효하므로 재전송은 생성 뒤 14일 안까지). 토스가 취소를 거절하면 `200 status: "failed"`(`details.code`에 토스 오류 코드, `refund_release`로 복구). `502 billing_provider_error`는 키·설정 오류일 때만.

### 충전 결제 웹훅

- 토스 웹훅 설정은 MID별이다. 일반결제 MID가 빌링 MID와 다르면 전용 경로 `POST /api/billing/credits/webhook`(이름 초안)과 시크릿 `TOSS_PAYMENT_WEBHOOK_SECRET`(이름 초안)을 따로 둔다. 같으면(L1 Q39) 기존 `POST /api/billing/webhook`에서 `orderId`가 `cr_`이면 충전으로 분기한다.
- 서명 검증·5분 규칙·원문 바이트 검증은 기존 웹훅과 같다(시크릿 없으면 503).
- `PAYMENT_STATUS_CHANGED`·`CANCEL_STATUS_CHANGED`: 먼저 저장하고 **10초 안에 200**. 지급·회수는 조회 API(`GET /v1/payments/{paymentKey}`)로 다시 확인한 뒤 1회만(confirm·tick과 같은 RPC, 이미 반영됐으면 무시).
- 본문에 `eventId`가 없으므로 중복은 (paymentKey, 상태)로 판단한다. (2026-12-20 구현) 취소 건수·마지막 취소 키까지 넣어 해시한다(머리말 10).

### 정기 작업·대조

- `POST /internal/billing/tick`: `confirming`·`unknown` 충전 주문 조회로 정리, `pending` 30분 경과 → `expired`, 미확정 충전 환불 재전송.
- 일일 대조(`reconcile_report`): `cr_` 토스 거래와 `credit_orders`·원장 지급·회수가 맞는지(일반결제 MID가 다르면 일반결제 시크릿 키로 거래 목록을 따로 조회, tick 예산을 나눠 씀), 계정별 `balance` = lot 남은 양 합 = 마지막 `balance_after`. 불일치는 `[billing-alert]`.

### 탈퇴 미리보기 연동(D-6)

`GET /api/account/overseas-storage-withdrawal/preview`의 `blocker`에 `credit_payment_in_progress`(이 회원의 `credit_orders`가 `confirming`·`unknown`)를 더한다 — 우선순위는 `payment_in_progress` 다음(초안). `POST …/overseas-storage-withdrawal`의 `409 withdrawal_blocked` `details.reason`에도 같은 값. 남은 유상 크레딧·진행 중 환불은 지금처럼 막지 않고 `notices`로만 안내한다.

### 오류 코드(C2 추가 — 구현 2026-12-20, `packages/shared-types` ErrorCode에 추가)

`credit_conditions_changed`(409), `credit_order_not_payable`(409), `credit_refund_quote_changed`(409). C1·L1에 이미 있는 것 재사용: `credits_disabled`(403), `credit_pack_not_found`(404), `credit_amount_mismatch`(400), `credit_order_not_found`(404), `credit_hold_active`(409), `credit_refund_exceeds`(409), `credit_refund_not_allowed`(409, `withdrawal_7d` 조건 불충족 또는 `paid_balance` 남은 유상 0), `credit_adjust_insufficient`(409), `guardian_consent_required`(403, 본인확인 전 미성년은 `details.reason: "guardian_verification_unavailable"`), `age_declaration_required`(409), `refund_in_progress`(409), `billing_provider_error`(502), `admin_unauthorized`(401/403), `validation_error`(400). 탈퇴 `withdrawal_blocked`의 새 `details.reason`: `credit_payment_in_progress`.

## 국외 이전 동의 철회·가입 S02·결제 동의 이력 (정책 2026-12 P1b, 계획 `.omc/plans/policy_2026_12_p1b.md`)

### 국외 이전 동의 게이트 — 403 `overseas_consent_required`

AI 라우트 7개(위 "이용 권한 게이트" 표)는 `authenticate` 바로 뒤, `requireEntitlement` 앞에서 국외 이전 동의를 본다(`apps/api/src/middleware/require-overseas-consent.ts`). 막히면 이용 권한 판정·크레딧 예약·업로드·SSE 헤더·AI 어댑터 호출이 모두 없다(solve·resume도 JSON).

- 판정(`consent_events`의 `overseas_transfer` 묶음별 **마지막** 기록, 오너 결정 D-1):
  - storage 마지막 `withdraw`·`decline` → 차단(`bundle: "storage"`)
  - ai_processing 마지막 `agree` → 허용 / `withdraw`·`decline` → 차단(`bundle: "ai_processing"`)
  - ai_processing 기록 없음 → 허용. 단 가입 메타데이터 `overseas_ai_processing === "decline"`이면 차단
  - 국외 이전 기록이 하나도 없는 기존 회원은 막지 않는다(`OVERSEAS_CONSENT_ENFORCE_FROM`은 쓰지 않음)
- 응답: `403` + `{ "error": { "code": "overseas_consent_required", "message": "해외 AI 처리 동의가 없어 AI 기능을 쓸 수 없어요. 동의하면 다시 이용할 수 있어요.", "details": { "reason": "withdrawn" | "declined", "bundle": "storage" | "ai_processing" } } }`(문구 초안 — 오너·법률 검토 대기).
- 조회 실패: 테이블 없음(마이그레이션 적용 전) → 서버 기록 없음으로 판정(가입 메타 거부만 반영) / 기타 오류 → 허용 + 서버 로그(D-2 fail-open).
- 다시 동의하려면 기존 `POST /api/consents`(`overseas_transfer` + `scope.bundle` + `action: "agree"`). ai_processing 철회도 같은 API(`action: "withdraw"`)다 — 새 API 없음.

### GET `/api/account/overseas-storage-withdrawal/preview`

로그인 필요, 요청 제한(`rateLimiter`). 해외 서버 저장(storage) 동의 철회 = 계정 삭제가 지금 가능한지, 막지 않는 안내, 삭제 전에 알려야 하는 남은 이용. 타입 `OverseasStorageWithdrawalPreview`(`packages/shared-types`).

```json
{
  "allowed": true,
  "blocker": null,
  "message": "해외 서버 저장 동의를 철회하면 계정과 학습 기록이 모두 삭제되고 되돌릴 수 없어요.",
  "notices": [
    { "code": "refund_in_progress", "message": "진행 중인 환불이 있어요. 계정을 삭제해도 환불은 계속 처리돼요." },
    { "code": "paid_credits_remaining", "message": "남은 유상 크레딧이 있어요. 계정을 삭제한 뒤에도 개인정보 보호책임자 이메일(soojin.jennifer@gmail.com)로 환불을 요청할 수 있어요." }
  ],
  "remaining": { "paidCredits": 30, "bonusCredits": 5, "basicPeriodEnd": null }
}
```

오너 결정 2026-12-20(약관 v1.2 제11조 3항 "환불을 신청한 뒤 탈퇴할 수 있고, 환불을 받으려고 계정을 유지할 필요는 없다"): 환불 진행·남은 크레딧은 막지 않는다.

| `blocker` | 조건(위에서부터 먼저 맞는 것) |
|---|---|
| `payment_in_progress` | `incomplete` 구독 + 그 구독의 `pending`·`unknown` 주문(첫 결제 처리 중) |
| `toss_paid_period` | 토스 구독 `active`·`cancel_scheduled`·`past_due`이고 `current_period_end > now` → 구독 관리에서 해지·환불 먼저 |
| `apple_subscription` | Apple 구독 `active`·`cancel_scheduled`이고 기간 남음(App Store 해지 후 기간 종료까지, D-3) |
| `null` | 허용(`allowed: true`) |

| `notices[].code` | 조건 | 비고 |
|---|---|---|
| `refund_in_progress` | 이 회원 주문의 `payment_refunds`가 `requested`·`unknown`·`failed` | 탈퇴 뒤에도 정기 작업(재전송)·관리자 환불이 주문 id로 처리한다 |
| `paid_credits_remaining` | 유상(paid) 크레딧 잔액 > 0 | 환불 요청 창구는 개인정보처리방침 v1.1 11번 보호책임자 이메일(크레딧 판매는 꺼져 있어 안내만) |

- `notices`는 막힘과 관계없이 채운다(없으면 `[]`). `remaining.paidCredits`·`bonusCredits`: 지금 쓸 수 있는 잔액(만료분 제외). `basicPeriodEnd`: 토스·Apple 이용 기간이 남아 있으면 그 끝(ISO), 없으면 null.
- 탈퇴 회원 행: 계정을 지우면 주문·구독·카드·결제 세션의 `user_id`가 null이 된다(FK set null). 서버 매퍼는 `userId: string | null`로 읽고, 환불 재전송·즉시 해지 환불 확인·관리자 환불·대사(세션 고착 정리 포함)·일일 토스 대사가 그대로 동작한다. 갱신은 탈퇴 회원 구독을 청구하지 않고 건너뛴다(`[billing-alert] job_failed` step `renewal_withdrawn_member`). 갱신 미리보기의 `user`는 `"withdrawn"`. 학생이 탈퇴한 보호자 동의 링크는 404.
- 서버는 자동 해지·환불·빌링키 삭제를 하지 않는다(D-5). 결제 상태를 읽지 못하면 `503 internal_unavailable`(fail-closed).

### POST `/api/account/overseas-storage-withdrawal`

로그인 필요, 요청 제한. 본문 `{ "idempotencyKey": "<8~128자 [A-Za-z0-9_.:-]>" }`(`OverseasStorageWithdrawalRequest`).

1. 막힘을 다시 검사 → 있으면 `409 withdrawal_blocked`, `details: { reason: <blocker> }`, `message`는 미리보기와 같은 문구. 아무것도 기록·삭제하지 않는다. 환불 진행·남은 크레딧은 막지 않는다.
2. `consent_events`에 storage·ai_processing `withdraw` 두 행(한 번에, 키 `storage-withdrawal:{uid}:{idempotencyKey}:{bundle}`, membership).
3. `auth.admin.deleteUser` → `204`(본문 없음). 학습 기록은 cascade, 결제·환불·크레딧 기록은 set null(법정 보관).

| 상태 | 코드 | 의미 |
|---|---|---|
| 204 | — | 철회 기록 + 계정 삭제 완료. 웹은 로컬 세션을 지우고 `/login`으로 |
| 400 | `validation_error` | 키 형식 오류 |
| 409 | `withdrawal_blocked` | 막힘(`details.reason`: `payment_in_progress`·`toss_paid_period`·`apple_subscription`) |
| 503 | `internal_unavailable` | `consent_events` 테이블 없음 또는 결제 상태 확인 불가 — 지우지 않음 |
| 500 | `internal_error` | 삭제 실패. 같은 키로 다시 보내면 기록은 건너뛰고 삭제만 다시 시도 |

### `POST /api/consents/signup-sync` — 가입 S02

12/30 이후 가입 메타데이터에 `overseas_storage_agreed_at`(시행 시각 이후, 64자 이하)과 `overseas_document_version === "overseas-transfer-2026-12"`가 있으면 `overseas_transfer` storage `agree`, 그리고 `overseas_ai_processing`(`"agree"|"decline"`)이 있으면 ai_processing 해당 행을 남긴다(키 `signup-sync:{uid}:overseas_transfer:{bundle}:{version}`). 약관 묶음(terms·privacy_collection)과 **따로 insert**한다. 응답 `{ recorded, reason }`의 `recorded`는 두 묶음 합계, 하나라도 새로 넣으면 `reason: "recorded"`. 메타 키 상수는 `validation`의 `OVERSEAS_SIGNUP_METADATA_KEYS`(`SIGNUP_CONSENT_TIMESTAMP_KEYS`에는 넣지 않음 — 기존 회원 게이트 없음).

### 결제·보호자 동의 이력(`consent_events`)과 IP·UA

- 12/30 00:00 KST(`CONSENT_CUTOVER_AT`)부터: 토스 `checkout/start`·`retry`(동의와 함께 보낸 경우)·Apple `purchase-start`마다 `paid_subscription` 1건(키 `paid:{subscriptionConsentId}`, scope `{ subscriptionConsentId, shownAmount, interval, provider }`, 5년 보관). 보호자 `decision`(approve→`agree`, decline→`decline`)·`revoke`(→`withdraw`)마다 `guardian_payment` 1건(대상 학생, `actorType: "guardian"`, `guardianReference` = `guardian_consents.id`, 이름·연락처 없음, 키 `guardian:{id}:{decision}`).
- 기록 실패는 응답에 영향 없음: 테이블 없음 → 서버 경고, 기타 오류 → `[billing-alert] consent_record_failed`(warn).
- 동의 기록에 IP·User-Agent를 저장하지 않는다(`subscription_consents.ip·user_agent`, `guardian_consents.*_ip·*_user_agent`는 null, RPC `p_ip`·`p_ua`에는 null). 기존 값은 `supabase/migrations/20270204000000_consent_ip_ua_purge.sql`이 null로 비운다(컬럼 drop은 다음 단계). 요청 제한의 `req.ip`는 그대로 쓴다.

### 오류 코드(P1b 추가)

`overseas_consent_required`(403), `withdrawal_blocked`(409).
