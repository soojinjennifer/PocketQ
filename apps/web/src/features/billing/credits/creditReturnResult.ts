import type {
  CreditBalanceSummary,
  CreditCheckoutAbortRequest,
  CreditCheckoutResult,
  CreditOrderStatus,
  CreditOrderStatusResponse,
  CreditOrderSummary,
} from "shared-types";

/** 서버 주문번호 형식(`cr_` + 32hex). 맞지 않으면 API를 부르지 않는다. */
export const CREDIT_ORDER_ID_PATTERN = /^cr_[0-9a-f]{32}$/;

/** 12C 문구(Figma 없음 — 임시, 결정 필요 D-W8). */
export const CREDIT_RESULT_COPY = {
  successTitle: "크레딧을 충전했어요",
  failureTitle: "충전이 완료되지 않았어요",
  failureMessage: "결제가 취소됐거나 완료되지 않아 크레딧을 충전하지 않았어요. 다시 시도해 주세요.",
  invalidMessage: "결제 정보가 올바르지 않아요. 충전을 처음부터 다시 진행해 주세요.",
  checkFailedTitle: "충전 결과를 확인하지 못했어요",
  refundedTitle: "취소된 충전 결제예요",
  refundedMessage: "이 충전 결제는 취소·환불되어 이 화면에서 다시 승인할 수 없어요. 새로 충전하려면 처음부터 다시 진행해 주세요.",
  refundedAction: "확인",
  retryAction: "다시 시도",
  reconfirmAction: "다시 확인",
} as const;

export type CreditReturnState =
  | { kind: "processing"; exhausted: boolean }
  | { kind: "success"; order: CreditOrderSummary; balance: CreditBalanceSummary | null }
  | {
      kind: "failure";
      title: string;
      message: string;
      /** retry: 12B로 처음부터, reconfirm: 같은 요청을 다시(연결 실패 — 서버 멱등). */
      next: "retry" | "reconfirm";
    }
  | { kind: "refunded" };

export interface CreditSuccessQuery {
  orderId: string;
  paymentKey: string;
  amount: number;
}

/** successUrl 쿼리(토스가 붙인 paymentKey·orderId·amount). 형식이 하나라도 틀리면 null. */
export function parseCreditSuccessQuery(params: URLSearchParams): CreditSuccessQuery | null {
  const orderId = params.get("orderId");
  const paymentKey = params.get("paymentKey");
  const amount = params.get("amount");
  if (!orderId || !CREDIT_ORDER_ID_PATTERN.test(orderId)) return null;
  if (!paymentKey || paymentKey.trim() === "") return null;
  if (!amount || !/^\d{1,12}$/.test(amount)) return null;
  return { orderId, paymentKey, amount: Number(amount) };
}

/** failUrl 쿼리 → abort 본문(서버가 붙인 creditOrderId 형식이 틀리면 null). 토스 message는 화면에 글자로만 보인다. */
export function parseCreditFailQuery(params: URLSearchParams): {
  abort: CreditCheckoutAbortRequest | null;
  message: string | null;
} {
  const creditOrderId = params.get("creditOrderId");
  const message = params.get("message");
  const code = params.get("code");
  const tossOrderId = params.get("orderId");
  if (!creditOrderId || !CREDIT_ORDER_ID_PATTERN.test(creditOrderId)) return { abort: null, message };
  return {
    abort: {
      creditOrderId,
      ...(tossOrderId ? { orderId: tossOrderId } : {}),
      ...(code ? { code } : {}),
      ...(message ? { message } : {}),
    },
    message,
  };
}

export function failureState(message: string, next: "retry" | "reconfirm" = "retry", title: string = CREDIT_RESULT_COPY.failureTitle): CreditReturnState {
  return { kind: "failure", title, message, next };
}

/** confirm 결과 → 화면 상태. processing은 호출 측이 주문 조회로 이어 간다. */
export function fromCreditResult(result: CreditCheckoutResult): CreditReturnState {
  switch (result.outcome) {
    case "succeeded":
      return { kind: "success", order: result.order, balance: result.balance };
    case "payment_failed":
      return failureState(result.failure.message || CREDIT_RESULT_COPY.failureMessage);
    case "processing":
      return { kind: "processing", exhausted: true };
  }
}

const REFUNDED: readonly CreditOrderStatus[] = ["canceled", "partial_canceled"];

/** 주문 조회가 아직 진행 중인지(`pollWhileProcessing`이 다시 묻는다). */
export function isOrderSettled(order: CreditOrderStatusResponse): boolean {
  if (REFUNDED.includes(order.status)) return true;
  return order.outcome === "succeeded" || order.outcome === "payment_failed";
}

/**
 * 주문 조회 → 화면 상태. 환불된 주문(canceled·partial_canceled)은 `outcome`이 없고 status로 "취소된 결제"를 보여 준다
 * (succeeded로 보이지 않게). failed·expired는 서버 실패 문구가 없으므로 `fallbackMessage`(토스 fail message 등)를 쓴다.
 */
export function fromCreditOrder(order: CreditOrderStatusResponse, fallbackMessage?: string | null): CreditReturnState {
  if (REFUNDED.includes(order.status)) return { kind: "refunded" };
  if (order.outcome === "succeeded") {
    return {
      kind: "success",
      order: { orderId: order.orderId, amount: order.amount, credits: order.credits, bonusCredits: order.bonusCredits },
      balance: order.balance ?? null,
    };
  }
  if (order.outcome === "payment_failed" || order.status === "failed" || order.status === "expired") {
    return failureState(fallbackMessage || CREDIT_RESULT_COPY.failureMessage);
  }
  return { kind: "processing", exhausted: true };
}

/** abort 응답 상태 중 결과를 기다려야 하는 것(승인이 이미 시작됐거나 끝났다). */
export function abortNeedsOrderCheck(status: CreditOrderStatus): boolean {
  return status === "paid" || status === "confirming" || status === "unknown";
}
