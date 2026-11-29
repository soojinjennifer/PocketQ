import {
  ConsentChecklist,
  type ConsentChecklistRow,
} from "../../shared/ui/consent-checklist/ConsentChecklist";
import { CHECKOUT_CONSENT_HINT, type CheckoutConsentState } from "./checkoutConsent";

interface CheckoutConsentListProps {
  value: CheckoutConsentState;
  onChange: (next: CheckoutConsentState) => void;
  disabled?: boolean;
  hintId: string;
}

/** 약관은 정적 문서 링크, 환불정책 링크(서버 값)는 고지 카드(`CheckoutNoticeCard`)에 있다. */
const ROWS: readonly ConsentChecklistRow<keyof CheckoutConsentState>[] = [
  { key: "recurring", label: "정기결제(자동결제)에 동의합니다" },
  {
    key: "termsRefund",
    label: "이용약관·환불정책에 동의합니다",
    link: { href: "/terms.html", documentName: "이용약관" },
  },
];

/** 구독 동의 두 항목(L1 §4.2) — 미리 체크하지 않는다. 표시부는 shared `ConsentChecklist` plain(Figma `504:1377`). */
export function CheckoutConsentList({
  value,
  onChange,
  disabled = false,
  hintId,
}: CheckoutConsentListProps) {
  return (
    <ConsentChecklist
      variant="plain"
      rows={ROWS}
      value={value}
      onChange={(next) => onChange({ recurring: next.recurring, termsRefund: next.termsRefund })}
      legend="구독 동의 (모두 필수)"
      disabled={disabled}
      hintId={hintId}
      hintText={CHECKOUT_CONSENT_HINT}
    />
  );
}
