export interface CheckoutConsentState {
  recurring: boolean;
  termsRefund: boolean;
}

export const EMPTY_CHECKOUT_CONSENT: CheckoutConsentState = {
  recurring: false,
  termsRefund: false,
};

/** 비활성 결제 버튼의 사유(sr-only, A-5와 같은 방식). */
export const CHECKOUT_CONSENT_HINT = "두 항목에 모두 동의하면 결제할 수 있어요";

export function isCheckoutConsentComplete(state: CheckoutConsentState): boolean {
  return state.recurring && state.termsRefund;
}
