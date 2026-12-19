import { TERMS_REVISED_HREF, TERMS_REVISION_LABEL } from "../../shared/lib/legal/legalRevision";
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

/**
 * 약관은 정적 문서 링크, 환불정책 링크(서버 값)는 고지 카드(`CheckoutNoticeCard`)에 있다. 유료 상품은 개정 약관 v1.2(환불 기준 제6조의7 포함)로
 * 계약하므로 날짜와 관계없이 v1.2 전문을 가리키고, 표기는 가입 동의 행과 같게 "(v1.2)"를 붙인다(정책 2026-12 P1b 5번).
 */
const ROWS: readonly ConsentChecklistRow<keyof CheckoutConsentState>[] = [
  { key: "recurring", label: "정기결제(자동결제)에 동의합니다" },
  {
    key: "termsRefund",
    label: `이용약관·환불정책에 동의합니다 (${TERMS_REVISION_LABEL})`,
    link: { href: TERMS_REVISED_HREF, documentName: "이용약관" },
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
