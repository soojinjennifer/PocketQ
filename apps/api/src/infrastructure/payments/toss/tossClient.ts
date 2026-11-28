/**
 * 토스페이먼츠 자동결제(빌링) API 어댑터 인터페이스(L1_BILLING §6.1). 실제 구현은 `tossHttpClient.ts`, 테스트는 `fakeTossClient.ts`.
 *
 * 확인한 공식 문서(2026-11-24):
 * - 빌링 결제창 연동: https://docs.tosspayments.com/guides/v2/billing/integration
 *   (API 개별 연동 키 사용, successUrl 쿼리 `customerKey`·`authKey`, failUrl 쿼리 `code`·`message`,
 *    `POST /v1/billing/authorizations/issue {authKey, customerKey}` 응답 필드 `billingKey`·`cardCompany`·`cardNumber`·
 *    `card{issuerCode, acquirerCode, number, cardType, ownerType}`, `POST /v1/billing/{billingKey}` 응답은 Payment 객체)
 * - API 키: https://docs.tosspayments.com/reference/using-api/api-keys (개별 연동 키는 `test_ck`/`live_ck`, `test_sk`/`live_sk`)
 * - 인증·멱등키: https://docs.tosspayments.com/reference/using-api/authorization
 *   (Basic base64("{secret}:"), `Idempotency-Key` 최대 300자·15일 유효, 처리 중 같은 키 → 409 `IDEMPOTENT_REQUEST_PROCESSING`,
 *    테스트 오류 재현 헤더 `TossPayments-Test-Code`)
 * - 오류 코드: https://docs.tosspayments.com/reference/error-codes (오류 본문 `{code, message}`, 404 `NOT_FOUND_PAYMENT`,
 *   401 `UNAUTHORIZED_KEY`, 403 `REJECT_CARD_COMPANY` 등 카드 거절, 5xx `FAILED_INTERNAL_SYSTEM_PROCESSING` 등)
 * - 결제 조회: `GET /v1/payments/orders/{orderId}`(https://docs.tosspayments.com/reference)
 *
 * 확인 필요(문서에서 확정하지 못함 — 테스트 키로 실제 응답을 보고 맞춘다):
 * - 빌링 결제 거절 시 HTTP 상태가 항상 4xx인지(카드사 거절이 200 + status ABORTED로 오는 경우가 있는지)
 * - 계약 전 테스트 키로 빌링 결제 승인까지 되는지(가이드는 "테스트 상점 키로 테스트 가능"이라고만 한다)
 * - Payment.card.number 마스킹 형식이 발급 응답과 같은지
 */

/** 토스 Payment 객체 중 우리가 읽는 필드만. 나머지는 버린다(`sanitizeTossPayment`). */
export interface TossPayment {
  paymentKey: string | null;
  orderId: string | null;
  /** READY | IN_PROGRESS | WAITING_FOR_DEPOSIT | DONE | CANCELED | PARTIAL_CANCELED | ABORTED | EXPIRED */
  status: string | null;
  approvedAt: string | null;
  totalAmount: number | null;
  method: string | null;
  card: TossCardInfo | null;
  receiptUrl: string | null;
  failure: { code: string; message: string } | null;
  /** 취소(환불) 내역. 결제 3단계 환불·대사에서 읽는다. 없으면 생략 또는 null. */
  cancels?: TossCancel[] | null;
}

/** Payment.cancels[] 중 우리가 읽는 필드. */
export interface TossCancel {
  transactionKey: string | null;
  cancelAmount: number | null;
  canceledAt: string | null;
}

export interface TossCardInfo {
  issuerCode: string | null;
  acquirerCode: string | null;
  /** 토스가 일부 마스킹한 번호. 우리는 끝 4자리만 더 줄여 쓴다(maskCardNumber). */
  number: string | null;
  cardType: string | null;
  ownerType: string | null;
}

/** 빌링키 발급 결과. billingKey는 즉시 암호화해 저장하고 이 객체는 로그·응답에 싣지 않는다. */
export interface TossBillingAuthorization {
  billingKey: string;
  customerKey: string;
  /** 카드사 이름(예: "현대"). 응답에 없으면 null. */
  cardCompany: string | null;
  cardNumber: string | null;
  card: TossCardInfo | null;
}

export interface IssueBillingKeyInput {
  authKey: string;
  customerKey: string;
}

export interface ChargeBillingInput {
  billingKey: string;
  customerKey: string;
  amount: number;
  orderId: string;
  orderName: string;
  /** = orderId(§1.3-5). 300자 이하. */
  idempotencyKey: string;
}

export interface CancelPaymentInput {
  cancelReason: string;
  /** 없으면 전액 취소. */
  cancelAmount?: number;
  /** = payment_refunds.idempotency_key. 같은 키 재요청은 토스가 첫 결과를 돌려준다. */
  idempotencyKey: string;
}

export interface TossClient {
  issueBillingKey(input: IssueBillingKeyInput): Promise<TossBillingAuthorization>;
  chargeBilling(input: ChargeBillingInput): Promise<TossPayment>;
  getPaymentByOrderId(orderId: string): Promise<TossPayment>;
  /**
   * 결제 취소(환불) `POST /v1/payments/{paymentKey}/cancel {cancelReason, cancelAmount?}`(L1 §6.1).
   * 확인 필요: 취소 API의 Idempotency-Key 지원 범위(계획 R1). 응답은 Payment 객체(cancels[] 포함).
   */
  cancelPayment(paymentKey: string, input: CancelPaymentInput): Promise<TossPayment>;
  /**
   * 빌링키 삭제(G5-③, 발급 뒤 저장 실패 시 고아 빌링키 정리). 확인 필요: 엔드포인트(`DELETE /v1/billing/{billingKey}`로 가정)와 응답 형식(계획 R1).
   */
  deleteBillingKey(billingKey: string): Promise<void>;
}

/** 토스가 HTTP 오류 응답(`{code, message}`)을 준 경우. 요청은 토스에 도달했다. */
export class TossApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "TossApiError";
    this.status = status;
    this.code = code;
  }
}

/** 응답을 받지 못했다(타임아웃·네트워크 끊김·본문 파싱 실패). 결제가 됐는지 모른다 → 조회 전 재청구 금지(§6.5). */
export class TossNetworkError extends Error {
  readonly kind: "timeout" | "network" | "invalid_response";
  constructor(kind: "timeout" | "network" | "invalid_response", message: string) {
    super(message);
    this.name = "TossNetworkError";
    this.kind = kind;
  }
}

/** 우리 키·설정 문제(401 UNAUTHORIZED_KEY, 403 API_KEY_ACCESS_DENIED). 결제는 일어나지 않았다. */
export function isTossCredentialError(error: TossApiError): boolean {
  return error.status === 401 || error.code === "API_KEY_ACCESS_DENIED" || error.code === "UNAUTHORIZED_KEY";
}

/**
 * 빌링 결제 요청 오류가 "결제되지 않았음이 확정"인지. 4xx(키 오류·처리 중 409·429 제외)는 토스가 요청을 거절한 것이다.
 * 5xx는 결제 기관 오류라 승인 여부를 모른다 → unknown으로 두고 조회한다.
 */
export function isDefinitiveChargeFailure(error: TossApiError): boolean {
  if (error.status >= 500) return false;
  if (error.status === 409 || error.status === 429) return false;
  return error.status >= 400;
}

/** 결제 조회의 "결제 없음"(404 NOT_FOUND_PAYMENT). */
export function isTossPaymentNotFound(error: unknown): boolean {
  return error instanceof TossApiError && error.status === 404 && (error.code === "NOT_FOUND_PAYMENT" || error.code === "NOT_FOUND");
}
