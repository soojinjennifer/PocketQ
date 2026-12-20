export type CreditStatusKind = "minorUnavailable" | "inProgress" | "empty" | "error";

/** 12B 안내 문구(Figma 없음 — 임시, 결정 필요 D-W3). */
export const CREDIT_STATUS_COPY: Record<CreditStatusKind, { title: string; description: string }> = {
  // 만 19세 미만 — 보호자 본인확인 절차 전(약관 v1.2 제6조의8 제2항, 서버 D-7). 충전권·동의·버튼은 그리지 않는다.
  minorUnavailable: {
    title: "만 19세 미만은 지금 충전할 수 없어요",
    description: "보호자 본인확인 절차가 준비되면 보호자 동의를 받아 충전할 수 있어요.",
  },
  inProgress: {
    title: "확인 중인 충전 결제가 있어요",
    description: "결제 결과가 나오면 다시 충전할 수 있어요. 잠시 후 다시 불러와 주세요.",
  },
  empty: {
    title: "지금은 크레딧을 충전할 수 없어요",
    description: "충전권 판매가 다시 열리면 충전할 수 있어요.",
  },
  error: {
    title: "충전 정보를 불러오지 못했어요",
    description: "인터넷 연결을 확인하고 다시 시도해 주세요.",
  },
};
