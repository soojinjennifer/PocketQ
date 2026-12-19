import { useId, useMemo } from "react";
import { ChoiceGroup } from "../../shared/ui/choice-group/ChoiceGroup";
import {
  ConsentChecklist as SharedConsentChecklist,
  type ConsentChecklistRow,
} from "../../shared/ui/consent-checklist/ConsentChecklist";
import { OverseasTransferTable } from "../../shared/ui/overseas-transfer-table/OverseasTransferTable";
import { SUBHEADLINE_SEMIBOLD } from "../../shared/ui/page-shell/layoutStyles";
import { STANDALONE_TEXT_LINK_STYLE } from "../../shared/ui/text-link/textLinkStyle";
import {
  AGE_BAND_LABEL,
  AGE_BAND_OPTIONS,
  consentDocumentsFor,
  consentIncompleteHintFor,
  REVISED_CONSENT_COPY,
} from "./consentGateCopy";
import { isRevisedConsentVersion, type ConsentState } from "./signupConsent";

type DocumentConsentKey = "terms" | "privacy";
type OverseasConsentKey = "overseasStorage" | "overseasAi";

function documentRowsFor(policyVersion: string): readonly ConsentChecklistRow<DocumentConsentKey>[] {
  const documents = consentDocumentsFor(policyVersion);
  const revised = isRevisedConsentVersion(policyVersion);
  return [
    { key: "terms", label: documents.terms.label, link: { href: documents.terms.href, documentName: "이용약관" } },
    {
      key: "privacy",
      label: documents.privacy.label,
      link: { href: documents.privacy.href, documentName: "개인정보처리방침" },
      ...(revised ? { description: REVISED_CONSENT_COPY.collectionDescription } : {}),
    },
  ];
}

const OVERSEAS_ROWS: readonly ConsentChecklistRow<OverseasConsentKey>[] = [
  { key: "overseasStorage", label: REVISED_CONSENT_COPY.storageLabel, description: REVISED_CONSENT_COPY.storageDescription },
  {
    key: "overseasAi",
    label: REVISED_CONSENT_COPY.aiLabel,
    requirement: "optional",
    description: REVISED_CONSENT_COPY.aiDescription,
  },
];

interface ConsentChecklistProps {
  value: ConsentState;
  onChange: (next: ConsentState) => void;
  /** 기록할 동의 버전(`useConsentPolicyVersion`). 이 버전의 문서 링크·표기·행 구성을 보여 준다. */
  policyVersion: string;
  /**
   * 체크리스트 표면. `boxed`(기본, 흰 카드 + 구분선)는 `/register` 폼, `plain`(배경·구분선 없음)은 흰 카드 안에 놓이는 가입 동의
   * 게이트(AUTH-G1)·랜딩 사전 단계가 쓴다.
   */
  variant?: "boxed" | "plain";
  /** 제출 중에는 연령 선택과 체크박스를 비활성화한다. 문서 링크는 계속 열 수 있다. */
  disabled?: boolean;
  /**
   * 넘기면 이 id로 sr-only 안내(버전별 `consentIncompleteHintFor`)를 렌더한다. 호출부는 같은 id를 제출 버튼의
   * `aria-describedby`에 연결한다(A-5).
   */
  hintId?: string;
}

/**
 * 가입 동의 입력(AUTH-11, `docs/SIGNUP_CONSENT_DESIGN.md` §3, L1_AUTH §2). 제어 컴포넌트다.
 * 가입 동의 게이트·`/register`·랜딩 사전 단계가 같은 컴포넌트를 쓴다. 만 14세 미만을 골랐을 때의 안내는 호출부가 맡는다.
 *
 * - 구버전(2026-10-29): 연령 2택 → 필수 2항목(약관·처리방침) — 기존 DOM 그대로.
 * - 개정본(2026-12-30~, 정책 2026-12 P1b): 연령 2택 → "가입 동의 (필수)"(약관 v1.2·개인정보 수집·이용 + 요약) → 소제목 "개인정보 국외 이전"
 *   + 표 → "개인정보 국외 이전 동의"(해외 서버 저장 필수·AI 처리 선택) → 처리방침 전문 링크. 처리방침 전체 동의 행은 없다(방침 v1.1).
 *   두 묶음은 법적 근거가 달라(방침 1번 "동의" / 6번 "따로 동의") fieldset을 나눈다. 결정 필요: Figma 프레임 없음(X-1).
 *
 * 체크리스트 표시부는 `shared/ui/consent-checklist`이고 여기서는 행 정의만 한다.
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
  const revised = isRevisedConsentVersion(policyVersion);
  const documentRows = useMemo(() => documentRowsFor(policyVersion), [policyVersion]);
  const hintText = consentIncompleteHintFor(policyVersion);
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
        rows={documentRows}
        value={{ terms: value.terms, privacy: value.privacy }}
        onChange={(next) => onChange({ ...value, terms: next.terms, privacy: next.privacy })}
        legend={revised ? REVISED_CONSENT_COPY.signupLegend : "가입 동의 (모두 필수)"}
        variant={variant}
        disabled={disabled}
        hintId={hintId}
        hintText={hintText}
      />
      {revised ? (
        <>
          <p className={SUBHEADLINE_SEMIBOLD}>{REVISED_CONSENT_COPY.overseasHeading}</p>
          <OverseasTransferTable />
          <SharedConsentChecklist
            rows={OVERSEAS_ROWS}
            value={{ overseasStorage: value.overseasStorage, overseasAi: value.overseasAi }}
            onChange={(next) => onChange({ ...value, overseasStorage: next.overseasStorage, overseasAi: next.overseasAi })}
            legend={REVISED_CONSENT_COPY.overseasLegend}
            variant={variant}
            disabled={disabled}
          />
          <a
            href={REVISED_CONSENT_COPY.privacyHref}
            target="_blank"
            rel="noopener noreferrer"
            className={STANDALONE_TEXT_LINK_STYLE}
          >
            {REVISED_CONSENT_COPY.privacyFullLinkLabel}
            {" "}
            <span className="sr-only">(새 탭)</span>
          </a>
        </>
      ) : null}
    </>
  );
}
