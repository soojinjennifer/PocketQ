import {
  PRIVACY_CHANGES_HREF,
  PRIVACY_REVISION_LABEL,
  TERMS_CHANGES_HREF,
  TERMS_REVISION_LABEL,
} from "../../shared/lib/legal/legalRevision";
import type { ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import type { AgeBand, ConsentGateMode } from "./signupConsent";

/**
 * 가입 동의 게이트(AUTH-G1 `601:1545`·`601:1578`)·재동의 게이트(AUTH-G2 `601:1615`, 세로 `601:1766`)·팝업(`601:1816`·`601:1833`) 문구.
 * Figma 섹션 `601:1544`. 문구 조정은 이 파일만 고친다. 결정 필요 항목은 Figma 메모 `601:1849`와 `docs/SIGNUP_CONSENT_DESIGN.md`.
 */
interface GateModeCopy {
  title: string;
  /** 제목 아래 설명(Subheadline 15/20). */
  description: string;
  submitLabel: string;
  /** 44px 텍스트 링크 행의 보조 동작. */
  declineLabel: string;
}

export const CONSENT_GATE_COPY: Readonly<Record<ConsentGateMode, GateModeCopy>> = {
  initial: {
    title: "시작하기 전에 확인해 주세요",
    description: "수풀잉을 이용하려면 나이를 고르고 아래 내용에 동의해 주세요.",
    submitLabel: "동의하고 시작하기",
    declineLabel: "동의하지 않고 나가기",
  },
  reconsent: {
    title: "이용약관과 개인정보처리방침이 바뀌었어요",
    description: `2026년 12월 30일부터 새 이용약관(${TERMS_REVISION_LABEL})과 개인정보처리방침(${PRIVACY_REVISION_LABEL})이 시행돼요. 계속 이용하려면 다시 동의해 주세요.`,
    submitLabel: "동의하고 계속하기",
    declineLabel: "동의하지 않아요",
  },
};

/**
 * 연령 2택(AUTH-11, L1_AUTH §2, Figma AUTH-G1 카드 `601:1551`). 그룹 제목은 보이는 Subheadline Semibold 행이고, 그 id가
 * 라디오 그룹의 `aria-labelledby`다.
 */
export const AGE_BAND_LABEL = "나이를 골라 주세요";
export const AGE_BAND_OPTIONS: readonly ChoiceOption<AgeBand>[] = [
  { value: "14_plus", title: "만 14세 이상이에요", description: "본인 동의로 시작해요" },
  { value: "under_14", title: "만 14세 미만이에요", description: "보호자 동의가 필요해요" },
];

/** 필수 동의 행 문구(게이트·`/register` 공용). 앞의 "(필수)"는 공용 체크리스트가 붙인다. */
export const TERMS_CONSENT_LABEL = `이용약관에 동의합니다 (${TERMS_REVISION_LABEL})`;
export const PRIVACY_CONSENT_LABEL = `개인정보처리방침에 동의합니다 (${PRIVACY_REVISION_LABEL})`;

/** 재동의 게이트의 비교 페이지 행(`MenuRow`, 새 탭). */
export const RECONSENT_COMPARE_LINKS = [
  { label: "이용약관 바뀐 내용 비교 보기", href: TERMS_CHANGES_HREF },
  { label: "개인정보처리방침 바뀐 내용 비교 보기", href: PRIVACY_CHANGES_HREF },
] as const;

/** 만 14세 미만 "준비 중" 팝업(G2b `601:1833`). AUTH-13(1/15) 전까지. 설명은 모드마다 다르다. */
export const UNDER_AGE_DIALOG_COPY = {
  title: "만 14세 미만은 보호자 동의 가입을 준비하고 있어요 (1월 중 오픈)",
  description: {
    initial: "지금 만든 계정과 기록은 삭제할 수 있어요.",
    reconsent: "계정과 학습 기록은 삭제할 수 있어요.",
  } satisfies Record<ConsentGateMode, string>,
  actionLabel: "삭제하고 나가기",
  cancelLabel: "취소",
} as const;

/**
 * 재동의 거부 확인 팝업(G2 `601:1816`). 설명은 약관 v1.2 제11조 제2항(유료 이용권 탈퇴 안내)을 줄여 담은 임시 문구다 —
 * 결정 필요: 법률 확인 뒤 확정.
 */
export const DECLINE_DIALOG_COPY = {
  title: "동의하지 않으면 수풀잉을 계속 이용할 수 없어요",
  description:
    "계정을 삭제하면 학습 기록도 함께 지워지고 되돌릴 수 없어요. 남은 크레딧은 사라지고, App Store 구독은 따로 해지해야 해요.\n로그아웃하면 다음에 로그인할 때 다시 물어봐요.",
  actionLabel: "계정 삭제",
  cancelLabel: "로그아웃",
} as const;

/**
 * `/register` 폼에서 만 14세 미만을 골랐을 때(AUTH-11). 아직 계정이 없어 삭제할 것이 없으므로 확인 버튼 하나만 둔다.
 * 결정 필요: Figma 프레임 없음(AUTH-G1은 게이트만 그렸다).
 */
export const REGISTER_UNDER_AGE_DIALOG_COPY = {
  title: UNDER_AGE_DIALOG_COPY.title,
  description: "보호자 동의 가입이 열리면 가입할 수 있어요.",
  actionLabel: "확인",
} as const;
