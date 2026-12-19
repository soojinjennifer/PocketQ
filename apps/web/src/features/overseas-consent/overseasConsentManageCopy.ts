import type { OverseasStorageWithdrawalBlocker } from "shared-types";

/**
 * 해외 서버 이용 동의 관리(`/settings/overseas-consent`)·설정 행·풀이 화면 403 팝업 문구(정책 2026-12 P1b, D-8).
 * 초안 — 오너·법률 검토 대기. 사실은 `public/privacy-v1.1.html` 6번·`public/terms-v1.2.html` 제11조에서만 가져왔다
 * (`.omc/plans/policy_2026_12_p1b_design.md` §6-1). 결정 필요: Figma 프레임 없음(X-1).
 */

/** 설정 행 값(6자 이내 — 320pt Split View에서 라벨이 줄바꿈되지 않게). X-2: 기록 없는 기존 회원은 "동의 필요". */
export const OVERSEAS_SETTINGS_VALUE = {
  allAgreed: "모두 동의",
  aiNotAgreed: "AI 미동의",
  needed: "동의 필요",
} as const;

export const OVERSEAS_MANAGE_COPY = {
  settingsLabel: "해외 서버 이용 동의",
  pageTitle: "해외 서버 이용 동의",
  cardTitle: "개인정보 국외 이전 동의",
  description: "수풀잉은 아래 해외 업체의 서버를 이용해요. 동의는 항목마다 따로 철회할 수 있어요.",
  effectNotice:
    "철회하면 그 뒤의 해당 전송을 멈춰요. 이미 진행 중인 요청은 끝까지 처리되고, 법령에 따라 보관하는 결제·동의 기록은 정해진 기간 동안 보관돼요.",
  privacyLinkLabel: "개인정보처리방침 6번 전문 보기",
  loading: "불러오는 중",
  loadFailed: "동의 상태를 불러오지 못했어요. 다시 시도해 주세요.",
  retry: "다시 시도",
  statusAgreed: "동의함",
  statusNotAgreed: "동의하지 않음",
  statusNone: "동의 기록 없음",
  goAgree: "동의하러 가기",
  storageTitle: "계정·학습 기록 저장과 서버 운영 (Supabase, Render)",
  storageEffect: "철회하면 계정을 더 이용할 수 없어 계정과 학습 기록을 삭제해요. 삭제한 기록은 되살릴 수 없어요.",
  storageAction: "철회하고 계정 삭제",
  aiTitle: "AI 풀이 요청 처리 (Mondrian AI(Runyour)를 통해 OpenAI가 처리)",
  aiEffect: "철회하면 문제 인식과 AI 풀이·진단·질문 기능을 이용할 수 없어요. 저장된 학습 기록은 계속 볼 수 있어요.",
  aiAction: "철회하기",
  aiWithdrawn: "AI 풀이 요청 처리 동의를 철회했어요.",
  aiWithdrawFailed: "철회하지 못했어요. 다시 시도해 주세요.",
} as const;

export const AI_WITHDRAW_CONFIRM_COPY = {
  title: "AI 풀이 요청 처리 동의를 철회할까요?",
  description: "철회하면 문제 인식과 AI 풀이·진단·질문을 이용할 수 없어요.\n저장된 학습 기록은 계속 볼 수 있어요.",
  actionLabel: "철회하기",
  cancelLabel: "취소",
} as const;

export const STORAGE_WITHDRAW_COPY = {
  checkingTitle: "계정 삭제 확인",
  checking: "확인하는 중",
  checkFailedTitle: "지금은 확인할 수 없어요",
  checkFailed: "철회할 수 있는지 확인하지 못했어요. 잠시 후 다시 시도해 주세요.",
  blockedTitle: "지금은 철회할 수 없어요",
  toManage: "구독 관리로",
  close: "닫기",
  confirmTitle: "동의를 철회하고 계정을 삭제할까요?",
  deletedNow: "계정과 학습 기록이 바로 삭제되고 되살릴 수 없어요.",
  keptRecords: "결제·환불·동의 기록은 법령에 따라 계정과 분리해 정해진 기간 동안 보관해요.",
  cancel: "취소",
  confirm: "철회하고 삭제하기",
  deleting: "계정을 삭제하는 중",
  deleteFailed: "계정을 삭제하지 못했어요. 다시 시도해 주세요.",
} as const;

/**
 * 탈퇴 전 고지(약관 v1.2 제11조 3항 — 남은 유상·보너스 크레딧과 Basic 이용 기간). 값이 있을 때만 줄을 보인다. X-13.
 * 크레딧 수는 서버 잔액 그대로, 날짜는 `formatKstMonthDayTime`(KST, "1월 29일 자정")이 만든 글자다.
 */
export const STORAGE_WITHDRAW_REMAINING_COPY = {
  heading: "삭제하기 전에 확인해 주세요",
  paidCredits: (count: number) => `남은 유상 크레딧 ${count.toLocaleString("ko-KR")}개`,
  bonusCredits: (count: number) => `남은 보너스 크레딧 ${count.toLocaleString("ko-KR")}개는 계정과 함께 사라져요.`,
  basicPeriodEnd: (date: string) => `Basic 이용 기간이 ${date}까지 남아 있어요.`,
} as const;

/** 막힘 이유별 이동 버튼. Apple 구독은 앱 안에서 해지할 수 없어 닫기만 둔다(App Store 안내 글자는 서버 문구). X-5·X-12. */
export const STORAGE_BLOCKER_ACTION: Record<OverseasStorageWithdrawalBlocker, "manage" | "none"> = {
  toss_paid_period: "manage",
  refund_in_progress: "manage",
  apple_subscription: "none",
  credits_remaining: "manage",
};

export const OVERSEAS_REQUIRED_MODAL_COPY = {
  title: "해외 서버 이용 동의가 필요해요",
  description: "AI 풀이 요청 처리에 동의하지 않아 이 기능을 이용할 수 없어요.\n저장된 학습 기록은 계속 볼 수 있어요.",
  actionLabel: "동의하러 가기",
  cancelLabel: "닫기",
} as const;
