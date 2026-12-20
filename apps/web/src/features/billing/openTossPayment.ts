import { loadTossPayments } from "./tossSdk";

/** 토스 일반결제창을 여는 데 필요한 start 응답 값(크레딧 충전 `credits/checkout/start`). */
export interface TossPaymentSession {
  clientKey: string;
  customerKey: string;
  orderId: string;
  orderName: string;
  amount: number;
  successUrl: string;
  failUrl: string;
}

/**
 * 토스 SDK v2를 불러와 일반결제(카드) 결제창(`requestPayment`)을 연다. 카드 등록창(`openTossBillingAuth`)과 같은 SDK 로더를 쓰고
 * 새 npm 의존성은 없다. 창으로 이동하면 이 페이지를 떠난다. 스크립트 로드·초기화 실패나 사용자가 창을 닫은 경우는 reject.
 */
export async function openTossPayment(session: TossPaymentSession): Promise<void> {
  const toss = await loadTossPayments(session.clientKey);
  await toss.payment({ customerKey: session.customerKey }).requestPayment({
    method: "CARD",
    amount: { currency: "KRW", value: session.amount },
    orderId: session.orderId,
    orderName: session.orderName,
    successUrl: session.successUrl,
    failUrl: session.failUrl,
  });
}
