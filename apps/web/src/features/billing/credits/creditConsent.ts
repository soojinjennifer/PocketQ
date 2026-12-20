export interface CreditConsentState {
  conditions: boolean;
  termsRefund: boolean;
}

export const EMPTY_CREDIT_CONSENT: CreditConsentState = { conditions: false, termsRefund: false };

export function isCreditConsentComplete(state: CreditConsentState): boolean {
  return state.conditions && state.termsRefund;
}
