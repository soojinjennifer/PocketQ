import { createHash } from "node:crypto";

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
  /** `DONE`이면 취소 성공. DONE 외 값은 문서에 없다([확인 불가]). 응답에 없으면 null — 합산에서는 DONE으로 본다. */
  cancelStatus: string | null;
}

/** 성공한 취소(cancelStatus DONE, 없으면 DONE으로 간주)의 금액 합. */
export function sumDoneCancels(cancels: readonly TossCancel[] | null | undefined): number {
  return (cancels ?? []).reduce((sum, cancel) => (cancel.cancelStatus === null || cancel.cancelStatus === "DONE" ? sum + (cancel.cancelAmount ?? 0) : sum), 0);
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
  /** 카드사 이름(예: "현대"). 최상위 `cardCompany`가 없으면 `card.issuerCode`를 코드표(`tossCardCompany.ts`)로 바꾼 값, 그것도 없으면 null. */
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

/**
 * 거래 조회 결과 1건(`GET /v1/transactions`, 결제 3-2 §3). 우리가 읽는 필드만 — customerKey·mId·receiptUrl은 버린다(`parseTossTransactions`).
 * 판정은 이 값으로 하지 않고 개별 결제 조회(`getPaymentByOrderId`)로만 한다(위험 R4, 필드 의미 [확인 필요]).
 */
export interface TossTransaction {
  transactionKey: string | null;
  paymentKey: string | null;
  orderId: string | null;
  /** 토스 결제 상태(DONE·CANCELED·PARTIAL_CANCELED 등). */
  status: string | null;
  transactionAt: string | null;
  amount: number | null;
  method: string | null;
}

export interface ListTransactionsInput {
  /** `yyyy-MM-dd'T'HH:mm:ss`(KST 벽시계). */
  startDate: string;
  endDate: string;
  /** 커서: 앞 페이지 마지막 transactionKey. */
  startingAfter?: string;
  /** 1~5000(토스 기본 100). */
  limit: number;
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
   * 빌링키 삭제(G5-③, 발급 뒤 저장 실패 시 고아 빌링키 정리). `DELETE /v1/billing/{billingKey}` — 성공은 200 + 빈 본문.
   * 404 NOT_FOUND_BILLING(이미 없음)도 성공으로 끝낸다. 재시도는 `deleteBillingKeyWithRetry`.
   */
  deleteBillingKey(billingKey: string): Promise<void>;
  /** 거래 조회(일일 전체 대조, 타임아웃 65초 — 토스 문서: 최대 60초). 오류 INVALID_DATE·INVALID_TRANSACTION_KEY(400)·429. */
  listTransactions(input: ListTransactionsInput): Promise<TossTransaction[]>;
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

/** 우리 키·설정 문제(401 UNAUTHORIZED_KEY, 403 API_KEY_ACCESS_DENIED·INCORRECT_BASIC_AUTH_FORMAT). 결제는 일어나지 않았다. */
export function isTossCredentialError(error: TossApiError): boolean {
  return (
    error.status === 401 ||
    error.code === "API_KEY_ACCESS_DENIED" ||
    error.code === "UNAUTHORIZED_KEY" ||
    error.code === "INCORRECT_BASIC_AUTH_FORMAT"
  );
}

/**
 * "이미 처리됐거나 처리 중일 수 있음" 계열 4xx(결제 3-2a T3-a). 확정 실패로 보지 않고 unknown으로 둔 뒤 결제 조회로 확정한다.
 * DUPLICATED_ORDER_ID: 같은 orderId가 이미 승인됐을 수 있다. 나머지는 앞선 같은 요청이 처리 중이거나 반복 요청으로 막힌 경우다.
 */
export const TOSS_MAYBE_PROCESSED_CODES: ReadonlySet<string> = new Set([
  "DUPLICATED_ORDER_ID",
  "ALREADY_PROCESSING_REQUEST",
  "DUPLICATED_REQUEST",
  "FORBIDDEN_CONSECUTIVE_REQUEST",
  "IDEMPOTENT_REQUEST_PROCESSING",
]);

/**
 * 빌링 결제 요청 오류가 "결제되지 않았음이 확정"인지. 4xx(키 오류·처리 중 409·429·TOSS_MAYBE_PROCESSED_CODES 제외)는 토스가 요청을 거절한 것이다.
 * 5xx는 결제 기관 오류라 승인 여부를 모른다 → unknown으로 두고 조회한다.
 */
export function isDefinitiveChargeFailure(error: TossApiError): boolean {
  if (error.status >= 500) return false;
  if (error.status === 409 || error.status === 429) return false;
  if (TOSS_MAYBE_PROCESSED_CODES.has(error.code)) return false;
  return error.status >= 400;
}

/** 빌링키 발급 중 "잠시 후 다시" 계열(409 처리 중·429 과다 요청). 카드 재등록이 아니라 PROVIDER_ERROR(502)로 안내한다(T3-f). */
export function isTossRetryLater(error: TossApiError): boolean {
  return error.status === 409 || error.status === 429;
}

/** 빌링키 삭제의 "이미 없음"(404 NOT_FOUND_BILLING). 지우려던 상태가 이미 됐으므로 성공으로 본다(T5-b). */
export function isTossBillingNotFound(error: unknown): boolean {
  return error instanceof TossApiError && error.status === 404 && error.code === "NOT_FOUND_BILLING";
}

/**
 * 빌링키 발급 Idempotency-Key(T2-d): `"iss_" + sha256hex(authKey)`. authKey 원문은 헤더·로그에 싣지 않는다.
 * 같은 authKey 재요청의 재생 동작은 [확인 필요] — 재생되지 않아도 현행(일회용 authKey 거절 → 재등록 안내)과 같다.
 */
export function issueIdempotencyKey(authKey: string): string {
  return `iss_${createHash("sha256").update(authKey, "utf8").digest("hex")}`;
}

export const BILLING_KEY_DELETE_RETRY_DELAY_MS = 1_000;

export type DeleteBillingKeyOutcome = { ok: true; notFound: boolean } | { ok: false; code: string };

/**
 * 빌링키 삭제(best-effort, T5-b/c): 404 NOT_FOUND_BILLING은 성공, 그 밖의 실패는 1초 뒤 1회 재시도한다.
 * 결과만 돌려주고 알림·로그는 호출 측이 남긴다(빌링키는 어디에도 싣지 않는다).
 */
export async function deleteBillingKeyWithRetry(
  toss: TossClient,
  billingKey: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<DeleteBillingKeyOutcome> {
  let lastCode = "network";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await sleep(BILLING_KEY_DELETE_RETRY_DELAY_MS);
    try {
      await toss.deleteBillingKey(billingKey);
      return { ok: true, notFound: false };
    } catch (error) {
      if (isTossBillingNotFound(error)) return { ok: true, notFound: true };
      lastCode = error instanceof TossApiError ? error.code : error instanceof TossNetworkError ? error.kind : "network";
    }
  }
  return { ok: false, code: lastCode };
}

/** 결제 조회의 "결제 없음"(404 NOT_FOUND_PAYMENT). */
export function isTossPaymentNotFound(error: unknown): boolean {
  return error instanceof TossApiError && error.status === 404 && (error.code === "NOT_FOUND_PAYMENT" || error.code === "NOT_FOUND");
}
