import {
  PRIVACY_REVISED_HREF,
  PRIVACY_REVISION_LABEL,
  TERMS_REVISED_HREF,
  TERMS_REVISION_LABEL,
} from "../../shared/lib/legal/legalRevision";
import type { ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import { isRevisedConsentVersion, type AgeBand } from "./signupConsent";

/**
 * 가입 동의 게이트(AUTH-G1 `601:1545`·`601:1578`)·만 14세 미만 팝업(`601:1833`) 문구. Figma 섹션 `601:1544`.
 * 문구 조정은 이 파일만 고친다. 결정 필요 항목은 Figma 메모 `601:1849`와 `docs/SIGNUP_CONSENT_DESIGN.md`.
 *
 * 재동의 게이트(AUTH-G2)는 일괄 재동의 폐지(`docs/legal/POLICY_2026-12.md` §5)로 쓰지 않는다 — 그 문구도 두지 않는다.
 */
export const CONSENT_GATE_COPY = {
  title: "시작하기 전에 확인해 주세요",
  /** 제목 아래 설명(Subheadline 15/20). */
  description: "수풀잉을 이용하려면 나이를 고르고 아래 내용에 동의해 주세요.",
  submitLabel: "동의하고 시작하기",
  /** 44px 텍스트 링크 행의 보조 동작. */
  declineLabel: "동의하지 않고 나가기",
} as const;

/**
 * 연령 2택(AUTH-11, L1_AUTH §2, Figma AUTH-G1 카드 `601:1551`). 그룹 제목은 보이는 Subheadline Semibold 행이고, 그 id가
 * 라디오 그룹의 `aria-labelledby`다.
 */
export const AGE_BAND_LABEL = "나이를 골라 주세요";
export const AGE_BAND_OPTIONS: readonly ChoiceOption<AgeBand>[] = [
  { value: "14_plus", title: "만 14세 이상이에요", description: "본인 동의로 시작해요" },
  { value: "under_14", title: "만 14세 미만이에요", description: "보호자 동의가 필요해요" },
];

/** 동의 행이 가리키는 문서 한 건. */
export interface ConsentDocumentCopy {
  /** 앞의 "(필수)"는 공용 체크리스트가 붙인다. */
  label: string;
  href: string;
}

export interface ConsentDocumentsCopy {
  terms: ConsentDocumentCopy;
  privacy: ConsentDocumentCopy;
}

/**
 * 기록할 동의 버전(`consentPolicyVersionAt`)에 맞는 필수 동의 행 문구·문서 주소(게이트·`/register` 공용). 화면이 보여 주는 문서와
 * 기록하는 버전이 항상 같아야 한다.
 * - 2026-10-29(현행): `/terms.html`·`/privacy.html`, 버전 표기 없음
 * - 2026-12-30(개정): `/terms-v1.2.html`·`/privacy-v1.1.html`, "(v1.2)"·"(v1.1)" 표기
 */
export function consentDocumentsFor(policyVersion: string): ConsentDocumentsCopy {
  if (isRevisedConsentVersion(policyVersion)) {
    return {
      terms: { label: `이용약관에 동의합니다 (${TERMS_REVISION_LABEL})`, href: TERMS_REVISED_HREF },
      privacy: { label: `개인정보처리방침에 동의합니다 (${PRIVACY_REVISION_LABEL})`, href: PRIVACY_REVISED_HREF },
    };
  }
  return {
    terms: { label: "이용약관에 동의합니다", href: "/terms.html" },
    privacy: { label: "개인정보처리방침에 동의합니다", href: "/privacy.html" },
  };
}

/** 만 14세 미만 안내의 공통 제목·준비 문구(AUTH-13 1/15 전). 개시 확정 표현을 쓰지 않는다. */
const UNDER_AGE_TITLE = "지금은 만 14세 이상만 가입할 수 있어요";
const UNDER_AGE_PREPARING = "2027년 1월 15일부터 보호자(법정대리인) 동의를 거쳐 가입할 수 있도록 준비하고 있어요.";

/** 게이트에서 만 14세 미만을 골랐을 때의 팝업(G2b `601:1833`). 이미 만든 계정이 있어 삭제 동작을 둔다. */
export const UNDER_AGE_DIALOG_COPY = {
  title: UNDER_AGE_TITLE,
  description: `${UNDER_AGE_PREPARING}\n지금 만든 계정과 기록은 삭제할 수 있어요.`,
  actionLabel: "삭제하고 나가기",
  cancelLabel: "취소",
} as const;

/**
 * `/register` 폼에서 만 14세 미만을 골랐을 때(AUTH-11). 아직 계정이 없어 삭제할 것이 없으므로 확인 버튼 하나만 둔다.
 * 결정 필요: Figma 프레임 없음(AUTH-G1은 게이트만 그렸다).
 */
export const REGISTER_UNDER_AGE_DIALOG_COPY = {
  title: UNDER_AGE_TITLE,
  description: UNDER_AGE_PREPARING,
  actionLabel: "확인",
} as const;
