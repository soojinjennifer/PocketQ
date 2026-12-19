import {
  PRIVACY_REVISED_HREF,
  TERMS_REVISED_HREF,
  TERMS_REVISION_LABEL,
} from "../../shared/lib/legal/legalRevision";
import { OVERSEAS_CONSENT_ROW_BY_BUNDLE } from "../../shared/lib/legal/overseasTransferCopy";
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
  /** 개정본(2026-12-30~) 설명 — 표·국외 이전 안내를 "확인"하는 내용이 늘었다. 초안 — 오너·법률 검토 대기. */
  revisedDescription: "수풀잉을 이용하려면 나이를 고르고 아래 내용을 확인해 주세요.",
  submitLabel: "동의하고 시작하기",
  /** 44px 텍스트 링크 행의 보조 동작. */
  declineLabel: "동의하지 않고 나가기",
} as const;

/**
 * 개정본 게이트의 "동의하지 않고 나가기" 확인(D-13 — 이미 만들어진 계정을 지운다). 만 14세 미만 팝업(G2b `601:1833`)과 같은 모양.
 * 초안 — 오너·법률 검토 대기. 결정 필요: Figma 프레임 없음(X-1), 구버전 게이트는 로그아웃 그대로(X-8).
 */
export const DECLINE_CONFIRM_DIALOG_COPY = {
  title: "동의하지 않고 나갈까요?",
  description: "필수 항목에 동의하지 않으면 계정을 만들 수 없어요.\n지금 만들어진 계정은 삭제돼요.",
  actionLabel: "삭제하고 나가기",
  cancelLabel: "돌아가기",
  deleting: "계정을 삭제하는 중",
} as const;

/** 비활성 제출 버튼의 사유(sr-only, A-5). 구버전은 기존 문구 그대로. */
export const CONSENT_INCOMPLETE_HINT = "나이를 고르고 두 항목에 모두 동의하면 시작할 수 있어요";
/** 개정본 — 필수는 약관·수집이용·해외 서버 저장 세 개(AI 처리는 선택). 초안 — 오너·법률 검토 대기. */
export const CONSENT_INCOMPLETE_HINT_REVISED = "나이를 고르고 필수 항목 세 개에 모두 동의하면 시작할 수 있어요";

export function consentIncompleteHintFor(policyVersion: string): string {
  return isRevisedConsentVersion(policyVersion) ? CONSENT_INCOMPLETE_HINT_REVISED : CONSENT_INCOMPLETE_HINT;
}

export function consentGateDescriptionFor(policyVersion: string): string {
  return isRevisedConsentVersion(policyVersion) ? CONSENT_GATE_COPY.revisedDescription : CONSENT_GATE_COPY.description;
}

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
    // 처리방침 v1.1은 "방침 전체 동의를 따로 받지 않음"(1번 앞 문단) — 행은 가입 시 개인정보 수집·이용 동의이고, 방침은 그 근거 문서로 연다.
    return {
      terms: { label: `이용약관에 동의합니다 (${TERMS_REVISION_LABEL})`, href: TERMS_REVISED_HREF },
      privacy: { label: "개인정보 수집·이용에 동의합니다", href: PRIVACY_REVISED_HREF },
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

/**
 * 개정본 가입 동의의 추가 문구(정책 2026-12 P1b, D-10·S02). 초안 — 오너·법률 검토 대기.
 * 수집·이용 요약은 `public/privacy-v1.1.html` 1번 표 중 근거가 "동의"인 회원가입·학습 설정 행의 항목·목적·보유 기간만 옮겼다(새 사실 없음).
 * 거부 권리·불이익 문장은 방침·약관에 없어 넣지 않았다(결정 필요 X-15).
 */
export const REVISED_CONSENT_COPY = {
  signupLegend: "가입 동의 (필수)",
  collectionDescription:
    "수집 항목: 이메일, 이름 또는 닉네임, 프로필 이미지 주소, 소셜 계정 고유 식별자(카카오·구글 가입) / 이메일, 비밀번호(복호화할 수 없게 저장), 닉네임(이메일 가입), 학년. 목적: 회원 식별, 로그인 유지, 문의 응대, 학년에 맞는 풀이와 설명 제공. 보유 기간: 회원 탈퇴 시까지.",
  overseasHeading: "개인정보 국외 이전",
  overseasLegend: "개인정보 국외 이전 동의",
  privacyFullLinkLabel: "개인정보처리방침 전문 보기",
  privacyHref: PRIVACY_REVISED_HREF,
  /** 국외 이전 두 행 — 행 문구·거부 효과는 `/consent/overseas`와 같다(shared). AI 행은 "나중에 설정에서 바꿀 수 있어요"를 덧붙인다. */
  storageLabel: OVERSEAS_CONSENT_ROW_BY_BUNDLE.storage.label,
  storageDescription: OVERSEAS_CONSENT_ROW_BY_BUNDLE.storage.refusal,
  aiLabel: OVERSEAS_CONSENT_ROW_BY_BUNDLE.ai_processing.label,
  aiDescription: `${OVERSEAS_CONSENT_ROW_BY_BUNDLE.ai_processing.refusal} 동의는 나중에 설정에서 바꿀 수 있어요.`,
} as const;

/** 랜딩 사전 동의 문구. 초안 — 오너·법률 검토 대기(X-16 기존 회원 안내 표현). */
export const SIGNUP_PRE_CONSENT_COPY = {
  title: "가입 전에 확인해 주세요",
  description: "처음 가입하는 경우 아래 내용에 동의해 주세요. 동의 내용은 가입을 마칠 때 기록돼요.",
  continueKakao: "카카오로 계속하기",
  continueGoogle: "Google로 계속하기",
  hasAccount: "이미 계정이 있어요",
} as const;
