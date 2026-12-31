/**
 * shared-types
 *
 * API 스키마와 무관한 Provider 독립적 도메인 타입만 정의한다.
 * 런타임 의존성이 전혀 없는 순수 타입 선언 전용 패키지다 (zod 등 금지).
 */

/** 학생 학년: 중1~중3, 고1~고3 */
export type Grade = "M1" | "M2" | "M3" | "H1" | "H2" | "H3";

/** 풀이 요청 시 선택 옵션 (개념 설명 / 풀이 각각 켜고 끌 수 있다) */
export interface SolveOptions {
  concept: boolean;
  solution: boolean;
}

/** 풀이 생성에 사용하는 AI 제공자 */
export type AiProvider = "openai" | "claude";

/** 이미지에서 인식된 문제 원문/LaTeX */
export interface RecognizedProblem {
  recognizedText: string;
  recognizedLatex: string | null;
}

/** AI가 생성한 개념 설명·풀이·답 결과 */
export interface Solution {
  conceptMd: string | null;
  solutionMd: string | null;
  answerMd: string;
  conceptTags: string[];
  aiProvider: AiProvider;
  aiModel: string;
  /**
   * 도형 시각화(PRD §4.12 FIG, `docs/FIGURE_SPEC.md`). 선택 필드 — 기존 응답·저장 데이터에는 없다.
   * 서버 검증을 통과한 명세만 담긴다(Stage 3부터 채워짐, Stage 1은 타입만 추가).
   */
  figures?: FigureSpec[];
  /** 풀이 단계(stepId) ↔ 도형(figureId) 연결. `figures`와 함께 선택 필드다. */
  stepFigureRefs?: StepFigureRef[];
}

/** 후속 질문(채팅) 메시지의 발화자 */
export type ChatRole = "user" | "assistant";

/** 후속 질문(채팅) 대화 이력의 개별 메시지 */
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** API 전역에서 사용하는 에러 코드 */
export type ErrorCode =
  | "validation_error"
  | "unauthorized"
  | "recognition_failed"
  | "not_math_problem"
  | "provider_error"
  | "timeout"
  | "rate_limited"
  /** 요청이 현재 리소스 상태와 충돌한다(예: 이미 가입 동의가 기록된 계정의 미동의 계정 삭제 요청, 409). */
  | "conflict"
  /** 무료 이용(오픈 무료 운영·체험)이 끝났고 Basic 구독이 없어 새 AI 요청을 처리할 수 없다(402, L1_BILLING §3.4). */
  | "subscription_required"
  /** 결제(구독 신청)가 아직 열리지 않았다 — 기능 스위치·키·DB 설정 중 하나라도 닫힘(403, 결제 Phase 2 Q-O1). */
  | "billing_unavailable"
  /** 만 19세 미만인데 같은 조건(플랜·금액·주기)의 승인된 보호자 동의가 없다(403, L1 §4.5·§8). */
  | "guardian_consent_required"
  /** 연령 신고가 필요하거나(미신고) 요청이 연령 신고와 맞지 않는다(409). */
  | "age_declaration_required"
  /** 다른 결제사(Apple)로 진행 중인 구독이 있다(409, L1 §8). */
  | "subscription_exists_other_provider"
  /** 이미 Basic 구독 중이다(active·cancel_scheduled·past_due, 409). */
  | "already_subscribed"
  /** 결제 세션이 없거나 본인 것이 아니거나 만료·대체됐다(409). */
  | "checkout_session_invalid"
  /** successUrl로 돌아온 customerKey가 로그인 사용자의 값과 다르다(403, L1 §6.2). */
  | "customer_key_mismatch"
  /** 토스페이먼츠 인증·서버 오류(502). 카드 거절 같은 결제 실패는 HTTP 오류가 아니다(`CheckoutResult.outcome`). */
  | "billing_provider_error"
  /** 보호자 동의(또는 철회) 링크가 없거나 결제가 열리지 않았다(404). */
  | "guardian_token_invalid"
  /** 보호자 동의 링크가 만료됐다(410). */
  | "guardian_token_expired"
  /** 보호자 동의 요청을 보낼 발송 수단이 준비되지 않았다(503, Q-O5). */
  | "guardian_notifier_unavailable"
  /**
   * 보호자 본인확인이 필요한 승인인데 본인확인이 끝나지 않았거나 관계 확인(`guardianRelationshipConfirmed`)이 없다(403, 2026-12-24 D11).
   * `details.reason`: `"identity_not_verified"` | `"relationship_not_confirmed"`.
   */
  | "guardian_identity_required"
  /** 보호자 본인확인을 지금 쓸 수 없다 — 미성년 결제가 닫혀 있거나 포트원 조회 실패(503). 다시 시도할 수 있다. */
  | "identity_verification_unavailable"
  /** 발급한 본인인증 요청이 30분을 넘겼다(410). 본인인증을 다시 시작한다. */
  | "identity_verification_expired"
  /** 포트원 본인인증이 완료되지 않았다(미완료·실패·다른 채널·id 불일치·생년월일·이름 확인 불가, 409). */
  | "identity_not_verified"
  /** 본인인증한 사람이 만 19세 미만이다 — 법정대리인(성년)만 동의할 수 있다(403). */
  | "guardian_not_adult"
  /** 본인인증한 사람의 이름이 학생이 적은 보호자 이름과 다르다(403). 이름은 비교만 하고 저장하지 않는다. */
  | "guardian_name_mismatch"
  /** 관리할 토스 구독이 없다(404, 결제 Phase 3). */
  | "subscription_not_found"
  /** 지금 상태에서는 해지할 수 없다(incomplete·expired·refunded·기간 종료, 409). */
  | "not_cancellable"
  /** 해지 예약 상태가 아니라 해지를 취소할 수 없다(409). */
  | "cancel_not_scheduled"
  /** 관리자가 환불하며 해지 예약한 구독이라 사용자가 해지를 취소할 수 없다(409, 결제 3-3). */
  | "cancel_not_undoable"
  /** 이용 기간이 이미 끝났다(409). */
  | "period_ended"
  /** App Store에서 결제한 구독이라 App Store에서 관리해야 한다(409, L1 §8). */
  | "managed_by_app_store"
  /** 환불 금액이 남은 결제 금액보다 크다(409). */
  | "refund_exceeds_amount"
  /** 같은 주문의 환불이 이미 진행 중이다(409). */
  | "refund_in_progress"
  /** 관리자 인증 실패(401) 또는 허용되지 않은 사용자(403). */
  | "admin_unauthorized"
  /** 주문을 찾지 못했다(404, 관리자 환불). */
  | "order_not_found"
  /** 내부 작업 엔드포인트가 설정되지 않았다(CRON_SECRET 미설정, 503). */
  | "internal_unavailable"
  /** 토스 웹훅 수신이 열려 있지 않다(TOSS_WEBHOOK_SECRET 미설정, 503 — 토스가 재전송한다, 결제 3-2). */
  | "webhook_unavailable"
  /** 토스 웹훅 서명 없음·불일치·전송 시각 5분 초과(401, 결제 3-2). */
  | "webhook_signature_invalid"
  /** Apple 서명 거래(JWS)·알림을 검증하지 못했거나 우리 앱·상품·환경의 거래가 아니다(400, L1 §8). `details.reason`에 이유 코드. */
  | "apple_transaction_invalid"
  /** 이 Apple 거래(originalTransactionId)는 다른 계정에 연결돼 있다(409, L1 §6A.3). */
  | "apple_transaction_owned_by_other_user"
  /** Apple 인앱결제가 열려 있지 않다(서버 설정·DB 스위치·상품 미설정, 403, L1 §6A.1). */
  | "apple_iap_disabled"
  /** 요청 본문이 너무 크다(413, JSON 본문 한도 100KB 초과). */
  | "payload_too_large"
  /** Basic 즉시 중도해지·환불이 열려 있지 않다(서버 플래그 USER_IMMEDIATE_REFUND_ENABLED off, 404 — 정책 2026-12 P1). */
  | "immediate_refund_unavailable"
  /**
   * 즉시 중도해지 신청의 `expectedAmount`(사용자가 확인한 견적 금액)가 서버가 접수 시각으로 다시 계산한 금액과 다르다(409, 정책 2026-12 P1).
   * 해지하지 않았다 — `details.quote`(새 `BillingRefundQuoteResponse`)를 다시 확인받는다.
   */
  | "quote_changed"
  /** 무료 체험·무료 운영 기간이 남아 있어 지금은 구독을 신청할 수 없다(409 — 체험을 유지하고 끝난 뒤 신청, 정책 2026-12 §5). */
  | "free_access_active"
  /**
   * 국외 이전(AI 처리·해외 서버 저장) 동의를 철회했거나 거부해 AI 기능을 쓸 수 없다(403, 정책 2026-12 P1b).
   * `details: { reason: "withdrawn" | "declined", bundle: "storage" | "ai_processing" }`. 어댑터·크레딧 호출 전에 막는다.
   */
  | "overseas_consent_required"
  /** 해외 서버 저장 동의 철회(=계정 삭제)를 지금 할 수 없다(409 — 구독 기간·첫 결제 처리 중). `details: { reason: OverseasStorageWithdrawalBlocker }`. */
  | "withdrawal_blocked"
  // 선불 크레딧 C2(토스 일반결제 충전·관리자 조정·환불, L1_BILLING §6B.6~§6B.7, docs/API_SPEC.md "선불 크레딧 C2")
  /** 충전 결제가 닫혀 있다(스위치·약관 시행·환불 요약·일반결제 키 중 하나라도 없음, 403). */
  | "credits_disabled"
  /** 충전권이 없거나 판매 중이 아니다(404). */
  | "credit_pack_not_found"
  /** 승인 요청 금액이 주문 금액과 다르다(400 — 토스를 호출하지 않았다). */
  | "credit_amount_mismatch"
  /** 충전 주문이 없거나 본인 것이 아니다(404). */
  | "credit_order_not_found"
  /** 승인할 수 없는 주문(failed·expired·canceled 등, 409). 이미 paid면 오류 대신 저장 결과를 돌려준다. */
  | "credit_order_not_payable"
  /** 화면에 보여 준 금액·크레딧·차감액·약관·차감 조건 버전이 지금 값과 다르다(409, `details`에 지금 값). */
  | "credit_conditions_changed"
  /** 환불 대상 주문의 크레딧이 문제 차감 예약 중이다(409 — 예약이 풀린 뒤 다시). */
  | "credit_hold_active"
  /** 환불 금액·회수 수량이 미환불 금액·남은 양보다 크다(409). */
  | "credit_refund_exceeds"
  /** 환불 조건 불충족(withdrawal_7d 7일 경과·사용함, paid_balance 남은 유상 0 — 409, `details.reason`). */
  | "credit_refund_not_allowed"
  /** 환불 요청의 expectedAmount가 서버 재계산과 다르다(409, `details.quote`에 새 견적). */
  | "credit_refund_quote_changed"
  /** 관리자 크레딧 회수할 잔액이 모자란다(409). */
  | "credit_adjust_insufficient"
  | "internal_error";

/**
 * 해외 서버 저장(storage) 동의 철회(=계정 삭제)를 막는 이유(정책 2026-12 P1b). 서버가 자동 해지·환불하지 않는다.
 * 환불 진행·남은 크레딧은 막지 않는다(약관 v1.2 제11조 3항: 환불을 신청한 뒤 탈퇴할 수 있고 환불을 받으려고 계정을 유지할 필요가 없다) —
 * `notices`로만 알린다.
 */
export type OverseasStorageWithdrawalBlocker =
  /** 토스 Basic 구독의 이미 결제한 기간이 남아 있다(active·cancel_scheduled·past_due). 구독 관리에서 해지·환불을 먼저 한다. */
  | "toss_paid_period"
  /** App Store 구독 기간이 남아 있다(App Store에서 해지 후 기간 종료까지, D-3). */
  | "apple_subscription"
  /** 첫 결제가 처리 중이다(incomplete 구독 + pending·unknown 주문). 결과가 나온 뒤 다시 시도한다. */
  | "payment_in_progress"
  /** 크레딧 충전 결제를 승인하는 중이다(credit_orders confirming·unknown, D-6). 결과가 나온 뒤 다시 시도한다. */
  | "credit_payment_in_progress";

/** 철회 전에 알릴 것(막지 않음). */
export type OverseasStorageWithdrawalNoticeCode =
  /** 이 회원 주문의 환불이 아직 끝나지 않았다(requested·unknown·failed). 탈퇴해도 환불은 계속 처리된다. */
  | "refund_in_progress"
  /** 유상 크레딧 잔액이 남아 있다. 개인정보처리방침의 개인정보 보호책임자 이메일로 환불을 요청할 수 있다. */
  | "paid_credits_remaining";

export interface OverseasStorageWithdrawalNotice {
  code: OverseasStorageWithdrawalNoticeCode;
  /** 서버 문구(그대로 표시). */
  message: string;
}

/**
 * 철회(=계정 삭제) 전에 알려야 하는 남은 이용(약관 v1.2 제11조 3항). 막힘 여부와 관계없이 항상 채운다.
 * - `paidCredits`·`bonusCredits`: 지금 쓸 수 있는 유상·무상(보너스) 크레딧 잔액(만료분 제외)
 * - `basicPeriodEnd`: 토스·App Store Basic 이용 기간 끝(ISO). 남은 기간이 없으면 null
 */
export interface OverseasStorageWithdrawalRemaining {
  paidCredits: number;
  bonusCredits: number;
  basicPeriodEnd: string | null;
}

/**
 * `GET /api/account/overseas-storage-withdrawal/preview` 응답. `allowed`이면 `blocker`는 null. `message`는 서버 문구(그대로 표시).
 * `notices`는 막힘과 관계없이 채운다(없으면 빈 배열).
 */
export interface OverseasStorageWithdrawalPreview {
  allowed: boolean;
  blocker: OverseasStorageWithdrawalBlocker | null;
  message: string;
  notices: OverseasStorageWithdrawalNotice[];
  remaining: OverseasStorageWithdrawalRemaining;
}

/** `POST /api/account/overseas-storage-withdrawal` 요청. 같은 키의 재시도는 동의 기록을 다시 남기지 않고 삭제만 다시 시도한다. */
export interface OverseasStorageWithdrawalRequest {
  idempotencyKey: string;
}

/** 이미지에서 줄 단위로 인식된 학생 풀이(WORK-2, 진단 전 인식 결과). */
export interface WorkLine {
  /** 1-base 줄 번호. */
  lineNo: number;
  /** 줄 단위로 인식된 LaTeX. */
  latex: string;
  /** 인식 신뢰도가 낮아 학생 확인/수정이 필요한 줄이면 true. */
  isLowConfidence: boolean;
}

/** CAS(Computer Algebra System)가 판정한 줄 단위 정답 검증 결과. */
export interface CasStepVerification {
  lineNo: number;
  isValid: boolean;
}

/** 관련 개념 하나에 대한 제목+설명(DIAG "#개념설명" 토글 카드용). */
export interface ConceptExplanation {
  /** `Diagnosis.relatedConcepts`의 항목 이름과 매칭된다. */
  name: string;
  /** 개념 제목(예: "이차함수의 표준형과 꼭짓점"). */
  title: string;
  /** 개념 정의/핵심 원리 설명(마크다운). */
  explanationMd: string;
}

/** 학생 풀이 진단 결과(DIAG). */
export interface Diagnosis {
  /** 마지막으로 유효했던 줄 번호(1-base). 첫 줄부터 막혔으면 0. */
  lastValidLine: number;
  /** 최초로 부적합했던 줄 번호(DIAG-2 "막힌 지점"). 오류 없이 중단된 경우(DIAG-4 "중단형")면 `null`. */
  stallLine: number | null;
  /** `error_taxonomy.name`(DIAG-3). 오류가 없으면 `null`. */
  errorTypeLabel: string | null;
  /** 오류 상세 설명(DIAG-2). */
  errorDetail: string | null;
  /** 막힌 지점과 연결된 개념(DIAG-2 "관련 개념"). */
  relatedConcepts: string[];
  /** 정답에 도달했지만 표기·논리 비약이 있는 경우(DIAG-6). */
  reachedAnswerWithNotes: boolean;
  /** 진단 신뢰도가 임계값 미만이면 단정하지 않고 완화 표현으로 전환한다(DIAG-5). */
  isLowConfidence: boolean;
  /** `relatedConcepts` 각 항목에 대한 제목+설명("#개념설명" 해시태그 토글 카드용). */
  conceptExplanations: ConceptExplanation[];
  /**
   * 학생이 사용 중인(또는 사용하려던) 해법을 LLM이 식별한 결과(RESUME 단계가 이어풀기를 같은
   * 해법으로 진행하기 위한 근거). `method_catalog` 테이블이 아직 없어 LLM이 구조화 JSON으로
   * 직접 이름을 생성한다 — 식별할 수 없으면 `null`.
   */
  identifiedMethod: { methodId: string; methodName: string } | null;
  /**
   * RESUME-4: 식별된 해법이 이 문제에 실제로 적용 가능한지 여부. `false`면 "내 방법으로 계속"을
   * 비활성화해야 한다(`ResumeModeBar.ownModeDisabled`).
   */
  isMethodApplicable: boolean;
  /** `isMethodApplicable`이 `false`일 때만 그 이유를 채운다. 적용 가능하면 `null`. */
  methodApplicabilityNote: string | null;
  /**
   * 원 문제의 정답을 구조화된 LaTeX로 담은 값(RESUME-5 CAS 최종 답 검증의 기준값).
   * `identifiedMethod`와 동일한 방식으로 `diagnose()` 호출 시 LLM이 문제 텍스트로부터 직접
   * 생성한다(별도 `method_catalog`/정답 테이블과의 DB 조인 없음).
   */
  problemAnswerLatex: string;
}

/** 이어풀기(RESUME) 요청 모드 — "내 방법으로 계속" 또는 "다른 방법으로"(PRD §4.7). */
export type ResumeMode = "own" | "alternative";

/**
 * `POST /api/problems/:problemId/resume` 요청 바디. 문제/진단 데이터는 서버가 저장소에서
 * problemId로 다시 조회하므로 클라이언트가 중복해서 보내지 않는다.
 */
export interface ResumeRequest {
  problemId: string;
  mode: ResumeMode;
}

/** 이어풀기(RESUME) 생성 결과 — `ResumeResultCard`(features/ai-solution)가 그대로 렌더링하는 모양. */
export interface ResumeSolution {
  mode: ResumeMode;
  /**
   * 2026-09 design-agent Figma 실측(`255:92`) 이후 의미 재정의: 원래는 "식별/제안된 해법명"이었으나,
   * `ResumeResultCard`의 15px Semibold 헤드라인 행은 Figma 예시상 **"이어가는 지점 요약"**
   * (예: "3번째 줄부터 이어가기")을 보여준다. 필드명은 백엔드(프롬프트/파서/테스트, 1차 구현·검증
   * 완료분)를 다시 건드리는 리스크를 피하기 위해 `methodName`을 그대로 유지하기로 했다(2차 화면
   * 연결 작업 오너 판단). `buildResumePrompt`(`prompts/system.ts`)와 `FakeLLMAdapter.resume()`은
   * 이 새 의미에 맞춰 "이어가는 지점 요약"(예: "n번째 줄부터 이어가기"/"새로운 방법으로 처음부터
   * 풀기") 문구를 생성하도록 수정 완료했다(`docs/PROJECT_STATUS.md` 참고) — 더 이상 "완전제곱식"/
   * "판별식" 같은 해법명을 채워 넣지 않는다.
   */
  methodName: string;
  /** 이어풀기 각 단계("무엇을"과 "왜", RESUME-3)를 담은 본문. */
  solutionMd: string;
  answerMd: string;
  /** RESUME-5: CAS 최종 답 검증 통과 여부. */
  verified: boolean;
  /** 도형 시각화(PRD §4.12 FIG). `Solution.figures`와 동일한 의미의 선택 필드다. */
  figures?: FigureSpec[];
  /** 이어풀기 단계(stepId) ↔ 도형(figureId) 연결. 선택 필드다. */
  stepFigureRefs?: StepFigureRef[];
}

/**
 * 이어풀기(RESUME) 스트리밍 이벤트. `SolveStreamEvent`(apps/api LLMAdapter)와 형태는 비슷하지만
 * payload가 `Solution`이 아니라 `ResumeSolution`이라 별도 타입으로 둔다 — PRD §6.2 Step G 문구는
 * `SolveStreamEvent` 재사용을 암시하지만, 승인된 `ResumeResultCard`의 데이터 모양과 맞지 않아
 * 신규 타입으로 분리했다.
 */
export type ResumeStreamEvent = { delta: string } | { done: true; result: ResumeSolution } | { error: string };

/* -------------------------------------------------------------------------------------------------
 * 도형 시각화(FigureSpec) — PRD §4.12 FIG, 상세 규약은 `docs/FIGURE_SPEC.md`.
 *
 * - 순수 데이터 명세만 정의한다. AI가 만든 JavaScript·HTML·SVG를 담는 필드는 없다.
 * - 스타일(색·선 두께 등) 필드는 두지 않는다 — 렌더러가 `role`·강조 상태를 디자인 토큰에 매핑한다.
 * - 도형 내부의 선택값은 `T | null` + 필수 키로 둔다(OpenAI strict 구조화 출력과 대응).
 * - 수치 라벨 문자열(예: "5cm")은 받지 않는다. 길이·각도 표시는 `showLength`/`showMeasure`로
 *   렌더러가 계산한 값을 쓴다.
 * - 런타임 검증 스키마는 `validation` 패키지(`packages/validation/src/figures.ts`)에 있다.
 * ---------------------------------------------------------------------------------------------- */

/** 풀이 단계 ID. 형식 `^s[1-9][0-9]?$`(s1~s99). sN은 풀이 섹션의 N번째 `**N단계**`에 대응한다. */
export type FigureStepId = string;

/** 도형 내부 요소 ID. 형식 `^[A-Za-z][A-Za-z0-9_]{0,15}$`. */
export type FigureElementId = string;

/** 함수 그래프용 제한 수식 AST. 문자열 수식은 받지 않는다(eval 금지). */
export type ExprNode =
  | { type: "num"; value: number }
  | { type: "var"; name: "x" }
  | { type: "const"; name: "pi" | "e" }
  | { type: "add" | "sub" | "mul" | "div" | "pow"; args: [ExprNode, ExprNode] }
  | { type: "neg"; arg: ExprNode }
  | { type: "fn"; name: "sin" | "cos" | "tan" | "sqrt" | "abs" | "ln" | "log10" | "exp"; arg: ExprNode };

/** 요소의 의미 역할 — 원문 조건(given) / 보조 요소(auxiliary) / 결과(result). */
export type FigureElementRole = "given" | "auxiliary" | "result";

/** 모든 도형 요소의 공통 필드. */
export interface FigureElementBase {
  id: FigureElementId;
  /** 표시 라벨(1~16자, 제어문자와 `<`·`>`·`&` 금지). 없으면 null. */
  label: string | null;
  role: FigureElementRole;
  /** 처음 나타나는 단계. null이면 처음부터 표시한다. */
  appearAt: FigureStepId | null;
}

/** 좌표를 직접 갖는 자유 점. */
export interface FigurePointElement extends FigureElementBase {
  type: "point";
  x: number;
  y: number;
}

/** 두 점의 중점(파생 — 좌표를 갖지 않는다). */
export interface FigureMidpointElement extends FigureElementBase {
  type: "midpoint";
  of: [FigureElementId, FigureElementId];
}

/** 점 `from`에서 선(`to`: segment/line/ray/lineEquation)에 내린 수선의 발(파생). */
export interface FigureFootElement extends FigureElementBase {
  type: "foot";
  from: FigureElementId;
  to: FigureElementId;
}

/** 두 곡선/직선의 교점(파생). 해가 둘이면 `pick`으로 고른다. */
export interface FigureIntersectionElement extends FigureElementBase {
  type: "intersection";
  of: [FigureElementId, FigureElementId];
  pick: 0 | 1;
}

/**
 * 원 밖의 점 `from`에서 원 `circle`에 그은 접선의 접점(파생).
 * `select`: 중심 O에서 볼 때 벡터 OP(P=from)를 반시계(ccw)/시계(cw) 방향으로 돌려 만나는 접점.
 */
export interface FigureTangentPointElement extends FigureElementBase {
  type: "tangentPoint";
  circle: FigureElementId;
  from: FigureElementId;
  select: "ccw" | "cw";
}

/** 함수 그래프 위 x좌표의 점(파생 — y는 그래프에서 계산한다). */
export interface FigurePointOnGraphElement extends FigureElementBase {
  type: "pointOnGraph";
  graph: FigureElementId;
  x: number;
}

/** 두 점을 지나는 선분/직선/반직선. */
export interface FigureLineLikeElement extends FigureElementBase {
  type: "segment" | "line" | "ray";
  through: [FigureElementId, FigureElementId];
  showLength: boolean;
}

/** 방정식 ax + by = c로 정의한 직선. */
export interface FigureLineEquationElement extends FigureElementBase {
  type: "lineEquation";
  a: number;
  b: number;
  c: number;
}

/** 원. `radius`와 `through` 중 정확히 하나만 값을 갖는다. */
export interface FigureCircleElement extends FigureElementBase {
  type: "circle";
  center: FigureElementId;
  radius: number | null;
  through: FigureElementId | null;
}

/** 다각형(꼭짓점 3~12개). */
export interface FigurePolygonElement extends FigureElementBase {
  type: "polygon";
  vertices: FigureElementId[];
}

/** 각 ∠abc(꼭짓점은 가운데 점 b). */
export interface FigureAngleElement extends FigureElementBase {
  type: "angle";
  points: [FigureElementId, FigureElementId, FigureElementId];
  showMeasure: boolean;
  rightAngleMark: boolean;
}

/** y = expr(x) 함수 그래프. `domain`이 null이면 boundingBox 가로 범위 전체. */
export interface FigureFunctionGraphElement extends FigureElementBase {
  type: "functionGraph";
  expr: ExprNode;
  domain: [number, number] | null;
}

export type FigureElement =
  | FigurePointElement
  | FigureMidpointElement
  | FigureFootElement
  | FigureIntersectionElement
  | FigureTangentPointElement
  | FigurePointOnGraphElement
  | FigureLineLikeElement
  | FigureLineEquationElement
  | FigureCircleElement
  | FigurePolygonElement
  | FigureAngleElement
  | FigureFunctionGraphElement;

/** 제약의 출처 — 문제 원문 조건(given) / 풀이 중 도출(derived). */
export type FigureConstraintSource = "given" | "derived";

export type FigureConstraint = { source: FigureConstraintSource } & (
  | { type: "perpendicular" | "parallel" | "equalLength"; a: FigureElementId; b: FigureElementId }
  | { type: "length"; segment: FigureElementId; value: number }
  | { type: "angleMeasure"; angle: FigureElementId; degrees: number }
  | { type: "pointOnCircle"; point: FigureElementId; circle: FigureElementId }
  | { type: "pointOnLine"; point: FigureElementId; line: FigureElementId }
  | { type: "tangent"; line: FigureElementId; circle: FigureElementId }
  | { type: "collinear"; points: FigureElementId[] }
);

/** 단계별 강조/숨김 상태. 앞 단계에서 나타난 요소는 `hide`에 없으면 유지된다. */
export interface FigureStepState {
  stepId: FigureStepId;
  highlight: FigureElementId[];
  hide: FigureElementId[];
}

/** 보기 모드 — 고정(fixed) 또는 제약을 보존하는 탐색(explore, 지정한 자유 점만 드래그 가능). */
export type FigureInteraction = { mode: "fixed" } | { mode: "explore"; draggable: FigureElementId[] };

/** 도형 명세 1건(schemaVersion 1). */
export interface FigureSpec {
  schemaVersion: 1;
  /** 형식 `^fig-[a-z0-9]{1,16}$`. */
  figureId: string;
  kind: "geometry" | "function";
  /** 텍스트 대체 설명(1~500자). 렌더링 실패·접근성용. */
  description: string;
  /** [left, top, right, bottom] — left < right, top > bottom. */
  boundingBox: [number, number, number, number];
  axes: { visible: boolean; xLabel: string | null; yLabel: string | null };
  grid: { visible: boolean };
  /** geometry이면 true만 허용(동일 축 단위 비율). */
  keepAspectRatio: boolean;
  interaction: FigureInteraction;
  /** 의존 순서대로 나열한다(앞쪽 요소만 참조 가능 — 참조 검증은 Stage 2 검증기). */
  elements: FigureElement[];
  constraints: FigureConstraint[];
  steps: FigureStepState[];
}

/** 풀이 단계 ↔ 도형 연결. */
export interface StepFigureRef {
  stepId: FigureStepId;
  figureId: string;
}

/* ----------------------------------------------------------------------------------------------
 * CHAT 도형 맥락(Stage 5, `docs/FIGURE_SPEC.md` §17). 서버가 메모리의 검증 도형으로만 만든다 —
 * 클라이언트는 학생이 보고 있는 단계(`ChatFigureContextRequest.step`)만 보낸다. CHAT은 도형을 생성하지 않는다.
 * ---------------------------------------------------------------------------------------------- */

/** `POST /api/problems/:problemId/chat` 요청의 선택 필드. step: 1~99 = 그 단계, null = 최종. 탐색 상태 필드는 없다. */
export interface ChatFigureContextRequest {
  step: number | null;
  /**
   * 학생이 보고 있는 결과(선택). 같은 문제에 AI 풀이와 이어풀기 결과가 함께 있을 때 `step`을 어느 결과의 단계로 볼지 정한다.
   * 없으면 서버는 기존대로 solve 결과를 우선한다.
   */
  source?: "solve" | "resume";
}

export type ChatFigureEmphasis = "default" | "highlight" | "dim";

export interface ChatFigureElementSummary {
  id: FigureElementId;
  type: FigureElement["type"];
  label: string | null;
  role: FigureElementRole;
  /** 이 요소가 참조하는 요소 ID(의존 순서). */
  refs: FigureElementId[];
  /** 기준 단계에서 보이는지. */
  visible: boolean;
  /** 보일 때만 값이 있다. */
  emphasis: ChatFigureEmphasis | null;
  /** 점류 요소의 좌표(자유 점은 명세 값, 파생점은 계산 값, 소수 셋째 자리). */
  point?: { x: number; y: number };
}

export interface ChatFigureConstraintSummary {
  type: FigureConstraint["type"];
  source: FigureConstraintSource;
  /** 제약이 가리키는 요소 ID. */
  targets: FigureElementId[];
  /** 수치 제약(length.value, angleMeasure.degrees)의 값. */
  value?: number;
}

/** 검증 도형 1개의 CHAT용 요약(`buildFigureChatSummary`). 길이 상한을 넘으면 elements·constraints 없이 truncated. */
export interface ChatFigureSummary {
  figureId: string;
  kind: FigureSpec["kind"];
  description: string;
  /** 기준 단계("final" 또는 1..99). */
  step: number | "final";
  elements?: ChatFigureElementSummary[];
  constraints?: ChatFigureConstraintSummary[];
  truncated?: true;
}

/**
 * 이어풀기 결과와 함께 저장하는 진단 맥락(Stage 5 §12.3). 진단에 실제로 쓴 학생 풀이 줄과 진단의 최소 근거 2값.
 * 줄별 판정(확인/막힌 지점)은 저장하지 않고 화면이 `lastValidLine`·`stallLine`으로 같은 함수(`deriveWorkLineJudgments`)로 계산한다.
 */
export interface ResumeWorkContext {
  lines: { lineNo: number; latex: string }[];
  lastValidLine: number;
  stallLine: number | null;
}

/**
 * 저장된 진단 1건(오답노트, PRD MYPAGE-8). 진단에 실제로 쓴 풀이 줄과 화면 표시에 필요한 진단 값만 담는다.
 * 줄별 판정은 `ResumeWorkContext`와 같이 저장하지 않고 `deriveWorkLineJudgments`로 계산한다.
 */
export interface SavedDiagnosis extends ResumeWorkContext {
  errorTypeLabel: string | null;
  errorDetail: string | null;
  relatedConcepts: string[];
  reachedAnswerWithNotes: boolean;
  isLowConfidence: boolean;
}

/** 이력 목록 항목의 진단 요약(MYPAGE-7 상태 배지 계산용). */
export type DiagnosisSummary = Pick<SavedDiagnosis, "stallLine" | "reachedAnswerWithNotes" | "isLowConfidence">;

/**
 * 결제·구독 이용 권한 상태(L1_BILLING §3.4). 우선순위 basic_active → open_promo → trial → credit → expired.
 * 결제사(toss/apple)와 무관하게 같은 규칙으로 판정한다.
 * credit(선불 크레딧 C1): 크레딧 스위치(`billing_settings.credits_enabled`)가 켜져 있고 잔액이 문제당 차감액 이상이다.
 * 스위치가 꺼져 있으면 서버는 credit을 내려주지 않는다.
 */
export type EntitlementState = "basic_active" | "open_promo" | "trial" | "credit" | "expired";

/** 화면 안내 배너 종류(L1_BILLING §4.1). 무료 운영 안내 / 체험 남은 기간 / 무료 이용 종료. */
export type BillingNoticeKind = "open_promo" | "trial" | "expired";

/**
 * 이용 권한이 없는(expired) 이유(V-5). 402 `details.reason`·`BillingStatusResponse.expiredReason`에 쓴다 — 판정(`entitlement`)은 바꾸지 않는다.
 * trial_ended 무료 체험·운영 종료(결제 이력 없음 포함) / payment_failed 결제 실패 / canceled 해지 후 기간 종료 / refunded 환불 / ended 그 밖의 종료·사유 조회 실패.
 */
export type BillingExpiredReason =
  | "trial_ended"
  | "payment_failed"
  | "canceled"
  | "refunded"
  | "ended"
  /** 선불 크레딧 C1(DC-5): 크레딧 계정이 있는데 잔액이 문제당 차감액보다 적다. 크레딧 스위치가 켜져 있을 때만 나온다. */
  | "credits_exhausted";

/** 구독을 결제한 곳. 웹은 토스페이먼츠, iOS 앱은 Apple 인앱결제. */
export type BillingProvider = "toss" | "apple";

/** 구독 상태(L1_BILLING §5.3). */
export type SubscriptionStatus =
  | "incomplete"
  | "active"
  | "cancel_scheduled"
  | "past_due"
  | "expired"
  | "refunded";

/** `GET /api/billing/status` 응답(Phase 1). 모든 시각은 ISO 8601 UTC 문자열이고, 문구는 서버가 KST 기준으로 만든다. */
export interface BillingStatusResponse {
  entitlement: EntitlementState;
  /** 새 AI 풀이·후속 질문을 쓸 수 있는지. AI 라우트의 402 판정과 같은 값이다. */
  canUseAi: boolean;
  /** max(체험 종료, 오픈 무료 운영 종료). 체험 종료를 알 수 없으면 null. */
  freeAccessEndAt: string | null;
  trialEndsAt: string | null;
  openPromoEndAt: string;
  /** 화면 안내 배너. 안내할 것이 없으면(Basic 구독 중 등) null. */
  notice: { kind: BillingNoticeKind; message: string } | null;
  /** 권한을 주는 구독(basic_active일 때). 없으면 null. */
  subscription: { provider: BillingProvider; status: SubscriptionStatus; currentPeriodEnd: string } | null;
  serverNow: string;
  /**
   * expired일 때 이유(V-5, 선택). 웹은 이 값으로 분기하지 않는다 — 문구는 `notice.message`. expired가 아니면 생략한다.
   * (2026-12-22) 같은 이유가 실리는 402 `details.reason`은 웹이 `credits_exhausted`일 때만 분기한다(크레딧 부족 팝업 BILL-12D).
   */
  expiredReason?: BillingExpiredReason;
  /**
   * 웹에서 구독 신청(토스 결제)을 열 수 있는지(결제 Phase 2, Q-O1). false면 구독 신청 CTA·설정의 구독 신청 행을 그리지 않는다.
   * Phase 2 서버는 항상 채운다. Phase 1 응답과의 호환(웹 기존 픽스처)을 위해 타입은 선택으로 둔다 — 없으면 false로 본다.
   */
  checkoutAvailable?: boolean;
}

// ───────────────────────────────────────────────────────────────────────────
// 결제·구독 Phase 2 — 구독 신청·첫 결제·연령 신고·보호자 동의 (L1_BILLING §4.2·§4.5·§6.1·§8, docs/API_SPEC.md)
// 금액·날짜·고지 문구는 모두 서버 값이다. 화면은 그대로 보여준다(F13).
// ───────────────────────────────────────────────────────────────────────────

/** 만 19세 이상/미만 자기 신고(L1 §4.5). */
export type AgeDeclaration = "adult_19_plus" | "minor_under_19";

/** 보호자 관계. */
export type GuardianRelation = "father" | "mother" | "legal_guardian";

/** 학생 화면에서 보는 보호자 동의 상태. none은 요청한 적 없음. */
export type GuardianConsentStatus = "none" | "pending" | "approved" | "declined" | "expired" | "revoked";

/** 구독 신청을 막는 이유(`GET /api/billing/checkout-preview`). null이면 신청할 수 있다. */
export type CheckoutBlocker =
  | "age_declaration_required"
  | "guardian_consent_required"
  /**
   * 만 19세 미만인데 보호자 본인확인 절차가 아직 없어 결제를 시작할 수 없다(약관 v1.2 제6조의8 제2항, 2026-12-20).
   * 승인된 보호자 동의가 있어도 이 값이 온다. 화면은 보호자 동의 요청 폼을 열지 않고 안내만 한다.
   */
  | "guardian_verification_unavailable"
  | "guardian_pending"
  | "other_provider"
  | "already_subscribed"
  /** 무료 체험·무료 운영 기간 중(정책 2026-12 §5): 체험을 유지하고 끝난 뒤 신청한다 — 카드 등록·결제를 하지 않는다. */
  | "free_access_active";

export interface BillingPlanSummary {
  id: string;
  name: string;
  /** 원(KRW). plans.amount. */
  amount: number;
  interval: "month";
}

export interface BillingCardSummary {
  /** 카드사 이름(토스 cardCompany). 모르면 null. */
  company: string | null;
  /** 마스킹 번호(예: "****123*"). 모르면 null. */
  numberMasked: string | null;
}

/** `GET /api/billing/checkout-preview` — 결제가 닫혀 있으면 `{ available: false }`만 온다. */
export type CheckoutPreviewResponse = CheckoutPreviewClosed | CheckoutPreviewOpen;

export interface CheckoutPreviewClosed {
  available: false;
}

export interface CheckoutPreviewOpen {
  available: true;
  blocker: CheckoutBlocker | null;
  ageDeclaration: AgeDeclaration | null;
  plan: BillingPlanSummary;
  /** 오늘 결제 금액(원). */
  todayAmount: number;
  /** 다음 결제일 "YYYY-MM-DD"(KST, 월말 규칙 반영). 오늘 결제한다고 가정한 값. */
  nextBillingDate: string;
  /** 결제 기준일(1~31). 매월 이 날짜(없는 달은 말일)에 결제한다. */
  anchorDay: number;
  termsVersion: string;
  refundPolicyVersion: string;
  refundNotice: string;
  refundPolicyUrl: string | null;
  /** 무료 체험·무료 운영 중에 결제하면 남은 무료 기간이 사라진다는 고지(Q-O14). */
  freeAccessNotice: { willForfeit: boolean; freeAccessEndAt: string | null; message: string | null };
  /** 카드 등록은 됐는데 첫 결제가 안 된 구독(incomplete)의 재결제 정보. 없으면 null. */
  retry: {
    available: boolean;
    card: BillingCardSummary;
    lastFailureMessage: string | null;
    /** true면 재결제 전에 동의 두 개를 다시 받는다(마지막 동의가 24시간을 넘었거나 조건이 바뀜, Q-O7). */
    consentRequired: boolean;
  } | null;
  /**
   * 다른 결제사(Apple)로 진행 중인 구독과 그 상태. 없으면 null(3A DA7-5b — 웹이 Apple active와 past_due를 구분한다).
   * 미성년 Apple 구독자가 승인된 보호자 동의가 없으면 blocker는 `other_provider`보다 보호자 단계가 먼저 온다(DA7-5).
   */
  otherProvider: { provider: "apple"; status: SubscriptionStatus } | null;
}

/** `POST /api/billing/age-declaration` */
export interface AgeDeclarationRequest {
  declaration: AgeDeclaration;
}

export interface AgeDeclarationResponse {
  declaration: AgeDeclaration;
  declaredAt: string;
}

/** `POST /api/billing/guardian-consents` */
export interface GuardianConsentRequest {
  guardianName: string;
  relation: GuardianRelation;
  email: string;
}

export interface GuardianConsentRequestResponse {
  status: "pending" | "approved";
  guardianNameMasked: string | null;
  contactMasked: string | null;
  /** pending일 때 링크 만료 시각. */
  expiresAt: string | null;
  /** 다시 보내기를 누를 수 있는 시각(60초 쿨다운). */
  resendAvailableAt: string | null;
  /** 학생이 입력한 보호자 관계 코드(마스킹 대상 아님). */
  relation: GuardianRelation | null;
  /** pending일 때 이번 발송 시각(= 요청 일시). approved 재사용이면 null. */
  requestedAt: string | null;
}

/** `GET /api/billing/guardian-consents/current` */
export interface GuardianConsentCurrentResponse {
  status: GuardianConsentStatus;
  guardianNameMasked?: string;
  contactMasked?: string;
  decidedAt?: string;
  expiresAt?: string;
  resendAvailableAt?: string;
  /** 보호자 관계 코드. */
  relation?: GuardianRelation;
  /** 요청 일시 = 마지막 발송 시각(없으면 생성 시각). 다시 보내면 갱신된다. */
  requestedAt?: string;
}

/** `POST /api/billing/checkout/start` — 금액은 보내지 않는다(보내도 무시). */
export interface CheckoutStartRequest {
  planId: "basic_monthly";
  agreeRecurring: true;
  agreeTermsRefund: true;
  /** 화면에 보여 준 다음 결제일 "YYYY-MM-DD"(동의 기록용, F13). */
  shownNextBillingDate: string;
}

export interface CheckoutStartResponse {
  checkoutId: string;
  customerKey: string;
  /** 토스 SDK v2 초기화용 클라이언트 키(공개값). 시크릿 키는 서버 밖으로 나가지 않는다. */
  clientKey: string;
  successUrl: string;
  failUrl: string;
}

/** `POST /api/billing/checkout/confirm` — successUrl 쿼리의 authKey·customerKey와 start의 checkoutId. */
export interface CheckoutConfirmRequest {
  checkoutId: string;
  authKey: string;
  customerKey: string;
}

export type CheckoutOutcome = "succeeded" | "payment_failed" | "processing" | "auth_failed";

/** confirm·retry 결과. 결제 실패는 HTTP 오류가 아니라 outcome으로 온다. processing이면 잠시 뒤 같은 요청을 다시 보낸다. */
export interface CheckoutResult {
  outcome: CheckoutOutcome;
  /** succeeded일 때. 서버 실제 값(F13). */
  subscription?: { currentPeriodEnd: string; nextBillingDate: string };
  failure?: { code: string; message: string };
  card?: BillingCardSummary;
}

/**
 * `POST /api/billing/retry` — 24시간 안의 같은 조건 동의가 있으면 빈 본문 `{}`도 된다(Q-O7).
 * 없으면 400 `validation_error`(details.consentRequired = true) → 동의 두 개를 받아 다시 보낸다.
 */
export type CheckoutRetryRequest = { agreeRecurring: true; agreeTermsRefund: true } | Record<string, never>;

/** 보호자 화면 상태(공개 토큰 API). */
export type GuardianLinkState = "pending" | "approved" | "declined" | "expired" | "revoked";

/** 보호자 동의 범위. 구독(매월 자동결제)과 크레딧 충전 1건은 따로 동의받는다(L1 §6B.8). */
export type GuardianConsentScope = "subscription" | "credit_packs";

/** 보호자 화면의 충전 조건(요청할 때 보여 주기로 저장한 값 — 그 뒤 충전권이 바뀌어도 그대로다). */
export interface GuardianCreditTerms {
  packId: string;
  /** 결제 금액(원). */
  amount: number;
  /** 유상 크레딧. */
  credits: number;
  bonusCredits: number;
  /** credits + bonusCredits. */
  totalCredits: number;
  creditsPerProblem: number;
  /** 문제 1개 값(원) = creditsPerProblem × 1크레딧 단가. */
  wonPerProblem: number;
}

/** `GET /api/guardian-consents/:token` — 로그인 없음. 학생 전체 이메일은 넣지 않는다. */
export interface GuardianConsentView {
  state: GuardianLinkState;
  /** 예전 서버 응답에는 없을 수 있다 — 없으면 "subscription"으로 본다. */
  scope?: GuardianConsentScope;
  /** scope가 "credit_packs"일 때만. */
  credit?: GuardianCreditTerms;
  service: string;
  studentNickname: string | null;
  studentEmailMasked: string | null;
  /** 충전 동의(scope "credit_packs")면 null. */
  plan: { name: string; amount: number; interval: "month" } | null;
  paymentMethods: ("card" | "app_store")[];
  cancelGuide: string;
  refundNotice: string;
  refundPolicyUrl: string | null;
  termsVersion: string;
  minorContractNotice: string;
  guardianNameMasked: string;
  /** approved·declined·revoked일 때 결정 시각. */
  decidedAt?: string;
  /** revoked일 때 철회 시각. */
  revokedAt?: string;
  /** 보호자 본인확인 상태(2026-12-24). 예전 서버 응답에는 없을 수 있다 — 없으면 `required: false`로 본다. */
  identity?: GuardianIdentityStatus;
}

/**
 * 보호자 화면의 본인확인 상태. `required`가 true일 때만 `storeId`·`channelKey`(포트원 SDK 공개값, 웹 env 없음)를 싣는다.
 * 본인확인 결과(이름·전화번호·생년월일)는 어디에도 싣지 않는다.
 */
export interface GuardianIdentityStatus {
  /** 승인에 본인확인이 필요한지(미성년 Basic 결제가 열려 있을 때 true). 거절에는 필요 없다. */
  required: boolean;
  /** 이 동의 링크로 본인확인을 마쳤는지. */
  verified: boolean;
  storeId?: string;
  channelKey?: string;
}

/** `POST /api/guardian-consents/:token/identity-verification` — 본인인증 시작(포트원 SDK `requestIdentityVerification`에 넘길 값). */
export interface GuardianIdentityStartResponse {
  /** 서버가 만든 본인인증 id(`gv_` + 32자 hex). 30분 동안 유효, 다시 시작하면 이전 id는 무효. */
  identityVerificationId: string;
  storeId: string;
  channelKey: string;
}

/** `POST /api/guardian-identity-verifications/:identityVerificationId/complete` — 본인인증 결과 확인. */
export interface GuardianIdentityCompleteResponse {
  verified: true;
  verifiedAt: string;
}

/** `POST /api/guardian-consents/:token/decision` */
export interface GuardianDecisionRequest {
  decision: "approve" | "decline";
  /** 보호자가 다시 입력한 이름(공백 정규화 후 대조, 5회 실패 시 링크 만료). */
  guardianNameConfirm: string;
  /**
   * 법정대리인 관계 확인(2026-12-24 D11). 본인확인이 필요한 승인(`identity.required`)이면 `true`가 있어야 한다. 문구는 Figma에서 정한다.
   */
  guardianRelationshipConfirmed?: true;
}

export interface GuardianDecisionResponse {
  state: "approved" | "declined";
  /** 철회 링크를 동의 완료 메일로 보냈는지("철회 가능 여부"가 아님). 철회 토큰 원문은 승인 응답의 revokeToken에만 한 번 싣는다(Q-16 A안). */
  revokeAvailable: boolean;
  /** 결정 시각. */
  decidedAt: string;
  /**
   * 승인 응답에만, 한 번 — 동의 완료 메일과 같은 철회 토큰(Q-16 A안). 거절·재조회 응답에는 없다.
   * 브라우저 메모리에만 두고 URL·storage·로그에 남기지 않는다.
   */
  revokeToken?: string;
}

/** `POST /api/guardian-consents/:token/revoke` — 여기서 :token은 동의 토큰이 아니라 철회 토큰이다. */
export interface GuardianRevokeResponse {
  state: "revoked";
  /** 예전 서버 응답에는 없을 수 있다 — 없으면 "subscription"으로 본다. */
  scope?: GuardianConsentScope;
  /** 충전 동의일 때만: 철회 전에 이미 결제했는지(받은 크레딧은 그대로 쓴다). */
  creditOrderPaid?: boolean;
  /** 철회 당시 진행 중이던 구독의 결제사. 없으면 null. */
  provider: BillingProvider | null;
  /** 토스 구독이 해지 예약으로 바뀌었으면 이용 가능 종료 시각. */
  usableUntil?: string;
  /** 철회 시각. */
  revokedAt: string;
}

// ───────────────────────────────────────────────────────────────────────────
// 결제·구독 Phase 3-1 — 구독 관리·해지·해지 취소·카드 변경·결제내역·내부 작업·관리자 환불 (계획 .omc/plans/billing_phase3.md §2.4)
// 날짜는 서버가 KST로 계산해 "YYYY-MM-DD"로 준다. 웹은 날짜를 계산하지 않고 형식만 바꾼다(DN-3).
// `...LastDay`/`usableUntilDate`는 **마지막 이용일(포함)**, `periodEnd`/`currentPeriodEnd`는 반열린 구간 끝(다음 기간 시작 시각, ISO)이다.
// ───────────────────────────────────────────────────────────────────────────

/** 결제내역 행 상태. canceled = 결제 취소(중복 결제 자동 취소 등), refunded = 환불. */
export type PaymentItemStatus = "paid" | "failed" | "canceled" | "partial_canceled" | "refunded";

export type PaymentItemKind = "initial" | "renewal" | "retry" | "apple";

export interface PaymentItem {
  id: string;
  provider: BillingProvider;
  kind: PaymentItemKind;
  /** 승인 시각(ISO). 실패 행은 시도(주문 생성) 시각. */
  paidAt: string;
  /** 결제일(KST "YYYY-MM-DD", paidAt의 날짜). */
  paidDate: string;
  /** 이용 기간 시작(ISO). */
  periodStart: string;
  /** 이용 기간 끝(ISO, 반열린 구간 끝 = 다음 기간 시작). */
  periodEnd: string;
  /** 이용 기간 시작 날짜(KST "YYYY-MM-DD"). */
  periodStartDate: string;
  /** 이용 기간 마지막 날(KST "YYYY-MM-DD", 포함) = periodEnd − 1일의 날짜(DN-3). */
  periodLastDay: string;
  /** 원. Apple처럼 금액을 모르면 null. */
  amount: number | null;
  status: PaymentItemStatus;
  /** 화면 표시용 상태 문구(서버 문구). */
  statusLabel: string;
  receiptUrl: string | null;
  /** 영수증 링크 대신 보여 줄 안내(Apple 등). */
  receiptNote: string | null;
}

/** `GET /api/billing/payments?cursor&limit` */
export interface PaymentHistoryResponse {
  items: PaymentItem[];
  nextCursor: string | null;
}

export interface SubscriptionActions {
  cancel: boolean;
  undoCancel: boolean;
  changeCard: boolean;
  /** past_due 재결제(`POST /api/billing/retry`). */
  retry: boolean;
  manageInAppStore: boolean;
  /**
   * 즉시 중도해지·환불(`GET /api/billing/refund-quote` → `POST /api/billing/cancel-immediate`, 정책 2026-12 §2.1). 서버 플래그
   * `USER_IMMEDIATE_REFUND_ENABLED`가 꺼져 있으면 false(또는 생략 — 구 서버) → 웹은 선택지를 그리지 않는다.
   */
  cancelImmediate?: boolean;
  /**
   * 보호자 동의 요청(`POST /api/billing/guardian-consents`)을 보낼 수 있는지(미성년 Apple 구독자 안내의 "보호자 동의 요청하기").
   * 보호자 본인확인 절차 전(약관 v1.2 제6조의8 제2항, 2026-12-20)에는 false. 생략(구 서버)도 false로 본다.
   */
  requestGuardian?: boolean;
}

/** `GET /api/billing/subscription` — 구독 관리 화면(8A/8B/8D) 데이터. 구독 이력이 없으면 provider·status가 null. */
export interface BillingSubscriptionResponse {
  provider: BillingProvider | null;
  status: SubscriptionStatus | null;
  planName: string | null;
  amount: number | null;
  /** 반열린 구간 끝(ISO). */
  currentPeriodEnd: string | null;
  /** 현재 이용 기간 마지막 날(KST "YYYY-MM-DD", 포함). active에서도 준다(8C "M월 D일까지" 문구용, DN-3). */
  currentPeriodLastDay: string | null;
  /** 다음 결제일(KST). 해지 예약·past_due·만료면 null. */
  nextBillingDate: string | null;
  /** 해지 예약·past_due·Apple 해지 예약일 때 이용 가능한 마지막 날(KST, 포함). 그 밖은 null. */
  usableUntilDate: string | null;
  cancelScheduled: boolean;
  canUndoCancel: boolean;
  card: BillingCardSummary | null;
  cardStatus: "active" | "replaced" | "deleted" | null;
  pastDue: { failedAt: string | null; message: string | null } | null;
  guardian: { status: GuardianConsentStatus; decidedAt: string | null; nameMasked: string | null } | null;
  actions: SubscriptionActions;
  /** 서버 안내 문구(해지 예약·past_due 등). */
  notice: string | null;
  /**
   * 안내 코드(결제 3-2 W1). `card_deleted`: 토스 active·해지 예약 구독의 카드가 토스에서 삭제됐다(BILLING_DELETED) — 다음 결제가 실패한다.
   * 문구는 오너 확정 전(O-3)이라 서버는 코드만 준다(`notice`는 이 경우 바꾸지 않는다). 없으면 null 또는 생략.
   * `apple_payment_failed`(2026-11-29): Apple 구독이 결제 실패로 끝났다(expired) — `notice`는 402·배너와 같은 Apple 결제 실패 문구.
   */
  noticeCode?: BillingSubscriptionNoticeCode | null;
  /** 최근 결제(최신순). 개수는 서버 상수(Figma 8A 실측 1건, DN-5). */
  recentPayments: PaymentItem[];
}

/** `POST /api/billing/cancel` — 이미 해지 예약이면 같은 본문(멱등). */
export interface CancelSubscriptionResponse {
  status: "cancel_scheduled";
  /** 이용 가능한 마지막 날(KST, 포함). */
  usableUntilDate: string;
  message: string;
}

/** 즉시 중도해지 환불 근거: 7일 미사용 전액 | 잔여기간 비례(정책 2026-12 §2.1). */
export type BasicRefundBasis = "full_unused" | "prorated";

/** `GET /api/billing/refund-quote` — 지금 즉시 중도해지하면 받을 환불 견적(서버 시각 기준). 확정 금액은 신청 접수 시각으로 서버가 다시 계산한다. */
export interface BillingRefundQuoteResponse {
  /** 환불 예정 금액(원). 0일 수 있다. */
  amount: number;
  basis: BasicRefundBasis;
  /** 남은 유료 이용 기간(초, 대상 회차 합). */
  remainingSeconds: number;
  /** 결제한 이용 기간의 끝(ISO, 반열린 구간 끝). */
  periodEnd: string;
  /** 그 마지막 이용일(KST "YYYY-MM-DD", 포함). */
  periodLastDay: string;
  /** 견적 기준 시각(ISO). 즉시 해지하면 이 무렵(접수 시각)에 Basic 이용이 끝난다. */
  quotedAt: string;
  /** 7일 미사용 전액 환불 기한(ISO, 배타적 끝) — 가장 최근 결제 회차 기준. */
  fullRefundDeadline: string;
  /** 환불 방법: 결제한 카드의 승인 취소. */
  refundMethod: "card_cancel";
  /** 구독에 등록된 카드(표시용). 없으면 null. */
  card: BillingCardSummary | null;
}

/** 즉시 중도해지 환불 처리 상태(사용자 표시용): done 완료 · processing 카드사 처리 중 · attention 담당자 확인 중 · none 환불액 없음. */
export type ImmediateRefundStatus = "done" | "processing" | "attention" | "none";

/** `POST /api/billing/cancel-immediate` — 같은 Idempotency-Key 재요청·연타는 같은 본문(환불은 한 번). */
export interface CancelImmediateResponse {
  status: "refunded";
  /** 접수 시각(ISO) — 금액 확정 기준. */
  requestedAt: string;
  amount: number;
  basis: BasicRefundBasis;
  remainingSeconds: number;
  refundStatus: ImmediateRefundStatus;
  message: string;
}

/** `POST /api/billing/cancel/undo` */
export interface UndoCancelResponse {
  status: "active" | "past_due";
  /** 다음 결제일(KST). past_due로 돌아가면 null. */
  nextBillingDate: string | null;
  /** 결제 시각이 이미 지나 바로 갱신 결제를 시도했는지. */
  renewalAttempted: boolean;
}

/** `POST /api/billing/card/change/start` */
export interface CardChangeStartResponse {
  changeId: string;
  customerKey: string;
  clientKey: string;
  successUrl: string;
  failUrl: string;
}

/** `POST /api/billing/card/change/confirm` — successUrl 쿼리의 authKey·customerKey와 start의 changeId. */
export interface CardChangeConfirmRequest {
  changeId: string;
  authKey: string;
  customerKey: string;
}

export interface CardChangeResult {
  outcome: "succeeded" | "auth_failed" | "processing";
  card?: BillingCardSummary;
  failure?: { code: string; message: string };
}

/** tick의 Apple 단계 결과(3A). Apple 서버 기능이 닫혀 있으면 tick 응답의 `apple`은 null. */
export interface AppleTickResult {
  /** 이번 tick에서 처리한 알림(재처리 포함). */
  notifications: { processed: number; ignored: number; failed: number };
  /** 일 1회 전체 대사. 실행 조건이 아니면 null. */
  daily: { synced: number; drift: number; failed: number; historyRecorded: number } | null;
}

/**
 * 구독 관리 안내 코드. `card_deleted`(결제 3-2): 문구는 웹이 오너 확정 문구로 보여 준다(O-3).
 * `apple_payment_failed`(2026-11-29): 문구는 서버 `notice`, 웹은 Apple past_due 안내 형태(문구 + iPad 설정 경로)로 그린다.
 */
export type BillingSubscriptionNoticeCode = "card_deleted" | "apple_payment_failed";

/** tick의 토스 일일 전체 대조 단계 결과(3-2 §3). 실행 조건이 아니면 null. */
export interface TossDailyReconcileResult {
  /** 대조한 창(ISO). */
  windowStart: string;
  windowEnd: string;
  tossTransactions: number;
  ordersCompared: number;
  mismatches: number;
  autoFixed: number;
  /** 예산·429·페이지 상한으로 창 끝까지 못 봤다(30분 뒤 이어서). */
  partial: boolean;
}

/** `POST /internal/billing/tick` (CRON_SECRET) */
export interface BillingTickResponse {
  ran: boolean;
  /** 다른 실행이 lease를 잡고 있어 이번 실행을 건너뛰었다. */
  leaseHeld: boolean;
  reconcile: { checked: number; fixed: number } | null;
  expired: number | null;
  renewals: { due: number; charged: number; failed: number; unknown: number; skipped: number; dryRun: boolean; enabled: boolean } | null;
  /** Apple 알림 재처리·일 1회 대사(3A). Apple 서버 기능이 닫혀 있거나 이번 범위가 아니면 null. */
  apple: AppleTickResult | null;
  /** 토스 일일 전체 대조(3-2). 실행 조건이 아니거나 범위가 아니면 null. */
  tossDaily?: TossDailyReconcileResult | null;
  /** 선불 크레딧 C1: 기한이 지난 예약(hold)을 반환한 건수. 크레딧 단계가 없거나 범위가 아니면 생략·null. */
  creditHoldsReleased?: number | null;
  /** 선불 크레딧 C2: 충전 주문 정리·환불 재전송·충전 일일 대조. 단계가 없으면 생략, 실패·범위 밖이면 null. */
  creditOrders?: CreditOpsTickResult | null;
}

/** 갱신 미리보기 예상 결과(claim 조건과 같은 순서). */
export type RenewalPreviewPrediction = "ok" | "no_card" | "guardian_missing" | "inflight" | "already_ordered";

/** `GET /internal/billing/renewal-preview?from&to` (CRON_SECRET, 읽기 전용, 3-2 §4) */
export interface RenewalPreviewResponse {
  from: string;
  to: string;
  switches: {
    /** env BILLING_RENEWALS_ENABLED. */
    envEnabled: boolean;
    /** 결제 env 설정(토스 키·암호화 키) 유효. */
    configOk: boolean;
    /** DB billing_settings.renewals_enabled. 읽지 못하면 null. */
    dbEnabled: boolean | null;
    /** DB billing_settings.renewal_dry_run. 읽지 못하면 null. */
    dryRun: boolean | null;
    /** 세 스위치가 모두 열리고 dry-run이 아니면 true(실제 청구). */
    charging: boolean;
  };
  /** 마지막 tick(billing_tick lease) 종료 시각·결과. 없으면 null. */
  lastTick: { finishedAt: string | null; result: Record<string, unknown> | null } | null;
  summary: { total: number; amount: number } & Record<RenewalPreviewPrediction, number>;
  items: {
    /** 앞 4자만. */
    subscription: string;
    user: string;
    nextBillingAt: string | null;
    /** 청구 시각(next_billing_at + 3시간). */
    attemptAt: string | null;
    currentPeriodEnd: string | null;
    amount: number | null;
    predicted: RenewalPreviewPrediction;
  }[];
}

/** `GET /internal/billing/reconcile-report?date=` (CRON_SECRET) — 최근 7일(또는 date 하루) 일일 대조 요약. */
export interface ReconcileReportResponse {
  reports: {
    runDate: string;
    windowStart: string | null;
    windowEnd: string | null;
    tossTransactions: number;
    ordersCompared: number;
    mismatches: number;
    autoFixed: number;
    partial: boolean;
    runs: number;
    details: unknown[];
    updatedAt: string | null;
  }[];
}

/** `POST /admin/billing/refund` — 관리자 전용(UI 없음). */
export interface AdminRefundRequest {
  /** 토스 orderId(payment_orders.order_id). */
  orderId: string;
  /** 원. 없으면 남은 전액. */
  amount?: number;
  reason: string;
  /** none: 구독을 바꾸지 않는다(중복 결제 수동 환불 등). */
  entitlementAction: "revoke_now" | "keep_until_period_end" | "none";
  idempotencyKey: string;
}

export interface AdminRefundResponse {
  refundId: string;
  status: "done" | "unknown";
  canceledAmount: number;
  orderStatus: string;
  subscriptionStatus: SubscriptionStatus | null;
}

// ───────────────────────────────────────────────────────────────────────────
// 결제·구독 Phase 3A — Apple 인앱결제 (계획 .omc/plans/billing_phase3a.md §4, L1 §6A·§8)
// 권한 판정은 결제사를 보지 않는다. 금액은 "보여 준 값" 기록일 뿐 청구액이 아니다(청구는 App Store가 한다).
// ───────────────────────────────────────────────────────────────────────────

/** `GET /api/billing/apple/purchase-eligibility` — StoreKit 구매 전 자격 확인. */
export interface AppleEligibilityResponse {
  /** App Store Connect 자동 갱신 구독 Product ID(plans.apple_product_id). */
  productId: string;
  /** StoreKit `appAccountToken`으로 넘길 값(= profiles.customer_key, UUID). */
  appAccountToken: string;
  termsVersion: string;
  refundPolicyVersion: string;
  shownInterval: "month";
  /** 미성년이면 보호자 동의 요약, 아니면 null. */
  guardian: { status: GuardianConsentStatus } | null;
}

/** `POST /api/billing/apple/purchase-start` — 결제 전 고지 동의 기록. */
export interface ApplePurchaseStartRequest {
  productId: string;
  /** StoreKit price를 앱이 원 단위 정수로 바꾼 값(보여 준 값 기록용). */
  shownAmount: number;
  /** StoreKit displayPrice(예: "₩27,000"). */
  displayPrice: string;
  agreements: { terms: true; autoRenew: true; refund: true };
}

export interface ApplePurchaseStartResponse {
  consentId: string;
  appAccountToken: string;
  productId: string;
}

/** `POST /api/billing/apple/transactions` — 첫 구매·미완료 거래(Transaction.updates)·복원 공통. */
export interface AppleTransactionRequest {
  /** StoreKit 2 `Transaction.jwsRepresentation`(최대 16KB). */
  signedTransaction: string;
  source?: "purchase" | "updates" | "restore";
}

export type AppleTransactionOutcome =
  | "active"
  | "cancel_scheduled"
  | "past_due"
  | "expired"
  | "refunded"
  | "other_provider_conflict"
  | "sandbox_not_allowed"
  | "other_apple_subscription";

export interface AppleTransactionResponse {
  outcome: AppleTransactionOutcome;
  /** 반영 뒤 Basic 이용 권한(getEntitlement). */
  basicActive: boolean;
  /** Apple 구독 이용 기간 끝(ISO). 반영되지 않았으면 null. */
  currentPeriodEnd: string | null;
  /** 앱이 `transaction.finish()` 해도 되는지. 서버에 확정 기록됐으면 true. */
  finish: boolean;
  /** 충돌·샌드박스 등 안내 문구. 없으면 null. */
  notice: string | null;
}

/** `POST /admin/billing/apple/test-notification` */
export interface AppleTestNotificationRequest {
  environment: "Sandbox" | "Production";
}

export interface AppleTestNotificationResponse {
  testNotificationToken: string;
}

/** `GET /admin/billing/apple/test-notification/:token?environment=` */
export interface AppleTestNotificationStatusResponse {
  sendAttempts: { attemptDate: string | null; result: string | null }[];
}

// ───────────────────────────────────────────────────────────────────────────
// 선불 크레딧 C1 — 잔액·충전권·설정 조회(`GET /api/billing/credits`). 화면(C4)은 이 값을 그대로 보여준다.
// 1크레딧 = won_per_credit원, 문제 1개 = credits_per_problem크레딧(서버 설정값).
// ───────────────────────────────────────────────────────────────────────────

/** 충전권 1종. 금액·크레딧은 서버 값이다(화면이 계산하지 않는다). */
export interface CreditPackSummary {
  id: string;
  name: string;
  /** 결제 금액(원). */
  amount: number;
  /** 유상 크레딧. */
  credits: number;
  /** 보너스 크레딧(현금 환불 대상 아님). 차감은 충전 거래 오래된 순서, 한 거래 안에서 유상 → 그 거래 보너스(C2 FIFO). */
  bonusCredits: number;
  /** credits + bonusCredits. */
  totalCredits: number;
}

/** `GET /api/billing/credits` 응답. */
export interface BillingCreditsResponse {
  /** 크레딧 스위치. false면 크레딧으로 AI를 쓸 수 없고 차감도 없다. */
  enabled: boolean;
  /** 지금 쓸 수 있는 잔액(예약 중인 크레딧 제외). */
  balance: number;
  paidBalance: number;
  bonusBalance: number;
  creditsPerProblem: number;
  wonPerCredit: number;
  packs: CreditPackSummary[];
}

/** 크레딧 사용 내역 한 줄의 종류(`GET /api/billing/credits/history`). 원장 종류를 화면 단위로 묶었다. */
export type CreditHistoryKind = "charge" | "use" | "use_cancel" | "refund" | "refund_cancel" | "adjust" | "expire";

export interface CreditHistoryItem {
  id: string;
  /** ISO 시각. */
  occurredAt: string;
  kind: CreditHistoryKind;
  /** 서버가 정한 표시 문구(예: "충전"·"문제 풀이"). */
  label: string;
  /** 크레딧 증감(사용은 음수). 0인 원장 행(확정·환불 완료 기록)은 내려 주지 않는다. */
  delta: number;
  /** 이 행 직후 잔액. */
  balanceAfter: number;
}

export interface CreditHistoryResponse {
  items: CreditHistoryItem[];
  nextCursor: string | null;
}

// ───────────────────────────────────────────────────────────────────────────
// 선불 크레딧 C2 — 토스 일반결제 충전(`/api/billing/credits/checkout/*`), 주문 조회, 관리자 조정·환불.
// 계약 원문: docs/API_SPEC.md "선불 크레딧 C2". 금액·크레딧·문제 수는 모두 서버 값이다(화면이 계산하지 않는다).
// ───────────────────────────────────────────────────────────────────────────

/** 충전 결제 화면(12B)에서 결제를 막는 이유. null이면 충전할 수 있다. */
export type CreditCheckoutBlocker =
  | "age_declaration_required"
  /** 만 19세 미만 충전이 닫혀 있다(본인확인 또는 env MINOR_CREDIT_PURCHASE_ENABLED 꺼짐). */
  | "guardian_verification_unavailable"
  | "guardian_consent_required"
  | "guardian_pending"
  /** 승인 중(confirming·unknown)인 충전 주문이 있다. */
  | "credit_payment_in_progress";

export interface CreditCheckoutPack extends CreditPackSummary {
  /** floor(totalCredits / creditsPerProblem). */
  problems: number;
}

export interface CreditBalanceSummary {
  balance: number;
  paidBalance: number;
  bonusBalance: number;
}

/** 12B 잔액 줄("N문제 · M크레딧")용. 문제 수도 서버 값이다(화면이 계산하지 않는다, D-W2 2026-12-20). */
export interface CreditPreviewBalance extends CreditBalanceSummary {
  /** floor(balance / creditsPerProblem). creditsPerProblem이 0 이하면 0. */
  problems: number;
}

/** `POST /api/billing/credits/guardian-consents` — 고른 충전권 1건의 보호자 동의 요청. 금액·크레딧은 서버가 충전권에서 읽는다. */
export interface CreditGuardianConsentRequest extends GuardianConsentRequest {
  packId: string;
}

/** 지금 결제에 쓸 수 있는 충전 동의(아직 쓰지 않음, 조건이 지금 충전권과 같음, 승인 뒤 7일 이내). */
export interface CreditGuardianApproval {
  packId: string;
  guardianNameMasked: string;
  decidedAt: string;
  /** 이 시각까지 결제해야 한다. */
  usableUntil: string;
}

/** `GET /api/billing/credits/guardian-consents/current` */
export interface CreditGuardianConsentCurrentResponse extends GuardianConsentCurrentResponse {
  /** 가장 최근 요청의 충전권. status가 none이면 없다. */
  packId?: string;
  approvals: CreditGuardianApproval[];
}

export interface CreditCheckoutPreviewOpen {
  available: true;
  blocker: CreditCheckoutBlocker | null;
  ageDeclaration: "adult_19_plus" | "minor_under_19" | null;
  /**
   * 만 19세 미만 충전이 열려 있을 때만: 보호자 동의 상태. 동의는 충전권마다 다르다 — `approvals`에 없는 충전권은 동의를 요청해야 한다.
   * 성인이거나 닫혀 있으면 null, 예전 서버 응답에는 없다.
   */
  guardian?: CreditGuardianConsentCurrentResponse | null;
  /** 만 19세 미만도 보호자 동의를 받아 충전할 수 있는지(연령 확인 화면 문구용). 예전 서버 응답에는 없다 — 없으면 닫힘. */
  minorPurchaseOpen?: boolean;
  balance: CreditPreviewBalance;
  creditsPerProblem: number;
  wonPerCredit: number;
  packs: CreditCheckoutPack[];
  /** 결제 전 필수 고지 줄(서버 문구, 순서 그대로 표시). */
  notices: string[];
  /** billing_settings.credit_refund_notice. */
  creditRefundNotice: string;
  /** "환불정책 보기" 링크. */
  refundPolicyUrl: string;
  /** Basic·체험·무료 운영 중일 때만 문구, 아니면 null(D-C7). */
  noChargeNotice: string | null;
  termsVersion: string;
  refundPolicyVersion: string;
  /** 지금 차감 조건 버전. start에 shownPricingVersion으로 돌려보낸다. */
  pricingVersion: string;
}

/** `GET /api/billing/credits/checkout-preview` — 닫혀 있으면 `{ available: false }`. */
export type CreditCheckoutPreviewResponse = CreditCheckoutPreviewOpen | { available: false };

/** `POST /api/billing/credits/checkout/start` 본문. shown* 값은 비교에만 쓴다(청구·지급은 credit_packs). */
export interface CreditCheckoutStartRequest {
  packId: string;
  agreeConditions: true;
  agreeTermsRefund: true;
  shownAmount: number;
  shownCredits: number;
  shownCreditsPerProblem: number;
  shownTermsVersion: string;
  shownPricingVersion: string;
}

export interface CreditCheckoutStartResponse {
  /** `cr_` + 32hex. */
  orderId: string;
  amount: number;
  orderName: string;
  customerKey: string;
  /** TOSS_PAYMENT_CLIENT_KEY(공개 키). */
  clientKey: string;
  successUrl: string;
  /** `…/billing/credits/fail?creditOrderId={orderId}`(서버가 붙인다). */
  failUrl: string;
}

/** 409 `credit_conditions_changed`의 `details`(지금 값). */
export interface CreditConditionsChangedDetails {
  packId: string;
  amount: number;
  credits: number;
  creditsPerProblem: number;
  termsVersion: string;
  pricingVersion: string;
}

export interface CreditCheckoutConfirmRequest {
  orderId: string;
  paymentKey: string;
  amount: number;
}

export interface CreditOrderSummary {
  orderId: string;
  amount: number;
  credits: number;
  bonusCredits: number;
}

export type CreditCheckoutResult =
  | { outcome: "succeeded"; order: CreditOrderSummary; balance: CreditBalanceSummary }
  | { outcome: "processing" }
  | { outcome: "payment_failed"; failure: { code: string; message: string } };

export interface CreditCheckoutAbortRequest {
  creditOrderId: string;
  /** 토스 fail 쿼리(있으면). */
  orderId?: string;
  code?: string;
  message?: string;
}

export type CreditOrderStatus = "pending" | "confirming" | "paid" | "failed" | "unknown" | "expired" | "canceled" | "partial_canceled";

export interface CreditCheckoutAbortResponse {
  orderId: string;
  status: CreditOrderStatus;
}

/** `GET /api/billing/credits/orders/:orderId`. */
export interface CreditOrderStatusResponse {
  orderId: string;
  status: CreditOrderStatus;
  amount: number;
  credits: number;
  bonusCredits: number;
  /**
   * 결과가 나왔으면 confirm과 같은 결과(paid → succeeded, failed·expired → payment_failed). 진행 중이면 processing.
   * 환불된 주문(canceled·partial_canceled)에는 없다 — status로 판단한다(succeeded로 보이지 않게, 2026-12-20).
   */
  outcome?: CreditCheckoutResult["outcome"];
  balance?: CreditBalanceSummary;
}

export type CreditRefundKind = "withdrawal_7d" | "paid_balance" | "claim";

export type CreditRefundNotAllowedReason =
  | "withdrawal_period_over"
  | "credits_expired"
  | "credits_used"
  | "no_paid_balance"
  | "hold_active"
  | "refund_in_progress"
  | "order_not_refundable";

/** `POST /admin/billing/credits/refund-quote` 응답(읽기 전용, D-5). */
export interface CreditRefundQuoteResponse {
  orderId: string;
  kind: CreditRefundKind;
  allowed: boolean;
  reason: CreditRefundNotAllowedReason | null;
  /** 환불액(원). claim은 관리자가 정하므로 null. */
  amount: number | null;
  basis: {
    orderAmount: number;
    refundedAmount: number;
    remainingPaidCredits: number;
    remainingBonusCredits: number;
    wonPerCredit: number;
    /** 충전일(KST) 다음 날부터 7일째 23:59:59 KST(ISO, +09:00). */
    withdrawalDeadline: string;
    /** 판정 기준 시각(요청의 requestedAt, 없으면 지금). */
    requestedAt: string;
  };
  /** 회수될 크레딧. claim은 관리자가 정할 수 있는 최대치(그 주문 lot 남은 양). */
  reclaim: { paidCredits: number; bonusCredits: number };
  fee: 0;
}

/** `POST /admin/billing/credits/refund` 응답. */
export interface CreditRefundResponse {
  refundId: string;
  status: "done" | "unknown" | "failed";
  refundedAmount: number;
  reclaimed: { paidCredits: number; bonusCredits: number };
  orderStatus: CreditOrderStatus;
  /** 토스가 취소를 거절했을 때 그 오류 코드. */
  details?: { code: string };
}

/** `POST /admin/billing/credits/adjust` 응답. */
export interface CreditAdjustResponse {
  result: "applied" | "duplicate";
  balance: number;
}

/** tick의 크레딧 충전 정리 단계 결과. */
export interface CreditOpsTickResult {
  /** confirming·unknown 주문 조회로 정리(지급·실패 확정). */
  resolved: number;
  /** pending 30분 경과 → expired. */
  expired: number;
  /** 미확정 충전 환불 재전송·확정. */
  refundsRetried: number;
  /** 충전 일일 대조(실행 조건이 아니면 null). */
  daily: { transactions: number; ordersCompared: number; mismatches: number; autoFixed: number; ledgerMismatches: number; partial: boolean } | null;
}
