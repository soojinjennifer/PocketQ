import { useId, useMemo } from "react";
import { ChoiceGroup } from "../../shared/ui/choice-group/ChoiceGroup";
import {
  ConsentChecklist as SharedConsentChecklist,
  type ConsentChecklistRow,
} from "../../shared/ui/consent-checklist/ConsentChecklist";
import { SUBHEADLINE_SEMIBOLD } from "../../shared/ui/page-shell/layoutStyles";
import { AGE_BAND_LABEL, AGE_BAND_OPTIONS, consentDocumentsFor } from "./consentGateCopy";
import type { ConsentState } from "./signupConsent";

/** 비활성 제출 버튼의 사유를 스크린리더에 알리는 안내(A-5). 게이트와 회원가입이 공유한다. */
export const CONSENT_INCOMPLETE_HINT = "나이를 고르고 두 항목에 모두 동의하면 시작할 수 있어요";

type DocumentConsentKey = "terms" | "privacy";

function consentRowsFor(policyVersion: string): readonly ConsentChecklistRow<DocumentConsentKey>[] {
  const documents = consentDocumentsFor(policyVersion);
  return [
    { key: "terms", label: documents.terms.label, link: { href: documents.terms.href, documentName: "이용약관" } },
    {
      key: "privacy",
      label: documents.privacy.label,
      link: { href: documents.privacy.href, documentName: "개인정보처리방침" },
    },
  ];
}

interface ConsentChecklistProps {
  value: ConsentState;
  onChange: (next: ConsentState) => void;
  /** 기록할 동의 버전(`useConsentPolicyVersion`). 이 버전의 문서 링크·표기를 보여 준다. */
  policyVersion: string;
  /**
   * 체크리스트 표면. `boxed`(기본, 흰 카드 + 구분선)는 `/register` 폼, `plain`(배경·구분선 없음)은 흰 카드 안에 놓이는 가입 동의
   * 게이트(AUTH-G1)가 쓴다.
   */
  variant?: "boxed" | "plain";
  /** 제출 중에는 연령 선택과 체크박스를 비활성화한다. 문서 링크는 계속 열 수 있다. */
  disabled?: boolean;
  /**
   * 넘기면 이 id로 sr-only 안내(`CONSENT_INCOMPLETE_HINT`)를 렌더한다. 호출부는 같은 id를 제출 버튼의
   * `aria-describedby`에 연결한다(A-5).
   */
  hintId?: string;
}

/**
 * 가입 동의 입력(AUTH-11, `docs/SIGNUP_CONSENT_DESIGN.md` §3, L1_AUTH §2). 제어 컴포넌트다.
 * 위에서부터 연령 2택(보이는 제목 + 기본 선택 없는 `ChoiceGroup card` — 두 선택지는 같은 모양) → 필수 2항목 체크리스트.
 * 가입 동의 게이트와 `/register` 이메일 폼이 같은 컴포넌트를 쓴다. 만 14세 미만을 골랐을 때의 안내는 호출부가 맡는다.
 *
 * 체크리스트 표시부는 `shared/ui/consent-checklist`(boxed)이고 여기서는 행 정의만 한다.
 */
export function ConsentChecklist({
  value,
  onChange,
  policyVersion,
  variant = "boxed",
  disabled = false,
  hintId,
}: ConsentChecklistProps) {
  const ageLabelId = useId();
  const rows = useMemo(() => consentRowsFor(policyVersion), [policyVersion]);
  return (
    <>
      <div className="flex flex-col gap-2.5">
        <p id={ageLabelId} className={SUBHEADLINE_SEMIBOLD}>
          {AGE_BAND_LABEL}
        </p>
        <ChoiceGroup
          variant="card"
          labelledBy={ageLabelId}
          options={AGE_BAND_OPTIONS}
          value={value.ageBand}
          onChange={(ageBand) => onChange({ ...value, ageBand })}
          disabled={disabled}
        />
      </div>
      <SharedConsentChecklist
        rows={rows}
        value={{ terms: value.terms, privacy: value.privacy }}
        onChange={(next) => onChange({ ...value, terms: next.terms, privacy: next.privacy })}
        legend="가입 동의 (모두 필수)"
        variant={variant}
        disabled={disabled}
        hintId={hintId}
        hintText={CONSENT_INCOMPLETE_HINT}
      />
    </>
  );
}
