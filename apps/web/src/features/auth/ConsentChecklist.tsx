import {
  ConsentChecklist as SharedConsentChecklist,
  type ConsentChecklistRow,
} from "../../shared/ui/consent-checklist/ConsentChecklist";
import type { ConsentState } from "./signupConsent";

/** 비활성 제출 버튼의 사유를 스크린리더에 알리는 안내(A-5). 게이트와 회원가입이 공유한다. */
export const CONSENT_INCOMPLETE_HINT = "세 항목에 모두 동의하면 시작할 수 있어요";

const CONSENT_ROWS: readonly ConsentChecklistRow<keyof ConsentState>[] = [
  { key: "age14", label: "만 14세 이상입니다" },
  { key: "terms", label: "이용약관에 동의합니다", link: { href: "/terms.html", documentName: "이용약관" } },
  {
    key: "privacy",
    label: "개인정보처리방침에 동의합니다",
    link: { href: "/privacy.html", documentName: "개인정보처리방침" },
  },
];

interface ConsentChecklistProps {
  value: ConsentState;
  onChange: (next: ConsentState) => void;
  /** 제출 중에는 체크박스를 비활성화한다. 문서 링크는 계속 열 수 있다. */
  disabled?: boolean;
  /**
   * 넘기면 이 id로 sr-only 안내(`CONSENT_INCOMPLETE_HINT`)를 렌더한다. 호출부는 같은 id를 제출 버튼의
   * `aria-describedby`에 연결한다(A-5).
   */
  hintId?: string;
}

/**
 * 가입 동의 체크리스트(필수 3항목, `docs/SIGNUP_CONSENT_DESIGN.md` §3). 제어 컴포넌트다.
 * 가입 동의 게이트와 `/register` 이메일 폼이 같은 컴포넌트를 쓴다.
 *
 * 표시부는 `shared/ui/consent-checklist`(boxed, 결제 Phase 2 F9에서 승격 — DOM 그대로)이고 여기서는 행 정의만 한다.
 */
export function ConsentChecklist({ value, onChange, disabled = false, hintId }: ConsentChecklistProps) {
  return (
    <SharedConsentChecklist
      rows={CONSENT_ROWS}
      value={value}
      onChange={(next) => onChange({ age14: next.age14, terms: next.terms, privacy: next.privacy })}
      legend="가입 동의 (모두 필수)"
      disabled={disabled}
      hintId={hintId}
      hintText={CONSENT_INCOMPLETE_HINT}
    />
  );
}
