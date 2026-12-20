import { TERMS_REVISED_HREF, TERMS_REVISION_LABEL } from "../../../shared/lib/legal/legalRevision";
import {
  ConsentChecklist,
  type ConsentChecklistRow,
} from "../../../shared/ui/consent-checklist/ConsentChecklist";
import type { CreditConsentState } from "./creditConsent";

interface CreditConsentListProps {
  value: CreditConsentState;
  onChange: (next: CreditConsentState) => void;
  disabled: boolean;
  hintId: string;
  hintText: string;
}

/**
 * 충전 동의 두 항목(D-C1: ① 충전 조건 확인 ② 이용약관·환불정책 동의 — 보호자 문장은 고지 줄). 미리 체크하지 않는다.
 * ① 문구는 임시(결정 필요). 약관은 유료 상품 계약 기준인 v1.2 전문(구독 동의와 같은 표기).
 */
const ROWS: readonly ConsentChecklistRow<keyof CreditConsentState>[] = [
  { key: "conditions", label: "충전 조건을 확인했습니다" },
  {
    key: "termsRefund",
    label: `이용약관·환불정책에 동의합니다 (${TERMS_REVISION_LABEL})`,
    link: { href: TERMS_REVISED_HREF, documentName: "이용약관" },
  },
];

export function CreditConsentList({ value, onChange, disabled, hintId, hintText }: CreditConsentListProps) {
  return (
    <ConsentChecklist
      variant="plain"
      rows={ROWS}
      value={value}
      onChange={(next) => onChange({ conditions: next.conditions, termsRefund: next.termsRefund })}
      legend="충전 동의 (모두 필수)"
      disabled={disabled}
      hintId={hintId}
      hintText={hintText}
    />
  );
}
