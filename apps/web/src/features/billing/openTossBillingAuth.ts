import { loadTossPayments } from "./tossSdk";

/** 토스 카드 등록창을 여는 데 필요한 start 응답 값(구독 신청 `checkout/start`·카드 변경 `card/change/start` 공통). */
export interface TossBillingAuthSession {
  clientKey: string;
  customerKey: string;
  successUrl: string;
  failUrl: string;
}

/**
 * 토스 SDK v2를 불러와 카드 등록창(`requestBillingAuth`)을 연다(결제 Phase 2 `useStartCheckout`의 SDK 부분을 같은 feature 안에서 공유).
 * 창으로 이동하면 이 페이지를 떠난다. 스크립트 로드·초기화 실패나 사용자가 창을 닫은 경우는 reject.
 */
export async function openTossBillingAuth(session: TossBillingAuthSession): Promise<void> {
  const toss = await loadTossPayments(session.clientKey);
  await toss.payment({ customerKey: session.customerKey }).requestBillingAuth({
    method: "CARD",
    successUrl: session.successUrl,
    failUrl: session.failUrl,
  });
}
