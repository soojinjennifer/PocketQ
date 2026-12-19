import { OVERSEAS_PRIVACY_HREF } from "../../shared/lib/legal/overseasTransferCopy";

/**
 * 기존 회원 국외 이전 동의 화면 문구(`/consent/overseas`, 오너 결정 2026-12-19: 이메일로 동의 요청). 표·묶음 행 문구는
 * `shared/lib/legal/overseasTransferCopy.ts`(가입 동의와 공유)에 있다.
 * 메일을 열거나 링크를 누르는 것만으로는 동의가 아니다 — 이 화면에서 직접 고르고 저장해야 기록된다.
 * 결정 필요: Figma 프레임 없음(화면 구조·문구 확정 전). 철회 안내 문장(notice 2번째 줄)은 초안 — 오너·법률 검토 대기.
 */
export const OVERSEAS_CONSENT_COPY = {
  pageTitle: "해외 서버 이용 동의",
  cardTitle: "개인정보 국외 이전 동의",
  description: "수풀잉은 아래 해외 업체의 서버를 이용해요. 항목마다 따로 고를 수 있고, 고르지 않은 항목은 동의하지 않은 것으로 남아요.",
  notice: [
    "이 화면에서 직접 고르고 저장해야 동의로 기록돼요. 안내 메일을 열거나 링크를 누른 것만으로는 동의가 아니에요.",
    "동의는 마이페이지 › 설정 › 해외 서버 이용 동의에서 철회하거나, 개인정보처리방침에 적힌 개인정보 보호책임자 이메일로 철회할 수 있어요.",
  ],
  legend: "국외 이전 동의 항목",
  privacyLinkLabel: "개인정보처리방침 6번 전문 보기",
  privacyHref: OVERSEAS_PRIVACY_HREF,
  submit: "동의하고 저장",
  later: "나중에",
  noneSelected: "동의할 항목을 하나 이상 골라 주세요.",
  saveFailed: "동의 내용을 저장하지 못했어요. 다시 시도해 주세요.",
  savedTitle: "동의 내용을 저장했어요",
  savedDescription: "선택한 항목의 동의가 기록됐어요.",
  /** 결과 버튼·"나중에"가 돌아가는 화면 이름(`readOverseasConsentReturn`). */
  backTo: (label: string) => `${label} 화면으로`,
  loading: "동의 상태를 확인하는 중",
  alreadyAgreedHeading: "이미 동의한 항목",
  alreadyAgreedBadge: "동의함",
  allAgreedTitle: "모든 항목에 이미 동의했어요",
  allAgreedDescription: "동의를 바꾸려면 마이페이지 › 설정 › 해외 서버 이용 동의에서 철회할 수 있어요.",
} as const;
