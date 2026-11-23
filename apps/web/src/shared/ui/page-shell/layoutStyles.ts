/**
 * 결제·보호자 화면 공통 레이아웃 클래스(같은 Tailwind 조합 3회 이상 반복 금지, frontend.md §2).
 */

/** 결제 흐름 카드 폭(Figma 560px — 연령·보호자 입력·대기·결과·처리 중·안내). */
export const FLOW_CARD = "w-full max-w-[560px]";

/** 구독 신청·재결제 카드 폭(Figma 600px). */
export const CHECKOUT_CARD = "w-full max-w-[600px]";

/** pill 버튼 터치 높이 44px 보완(`pill-glass` 42px, D-12/D-17). */
export const PILL_TOUCH = "min-h-11";

/** 카드 안 가운데 놓는 보조 pill 버튼. */
export const CENTERED_PILL = `${PILL_TOUCH} self-center`;

/** 카드 안 버튼 묶음 — 카드 폭 전체에서 가운데 정렬. */
export const BUTTON_ROW = "flex flex-wrap self-stretch justify-center gap-3";

/** Footnote Semibold secondary(13/18 590) — 입력칸 라벨·라디오 그룹 이름·설정 섹션 제목. */
export const FOOTNOTE_LABEL = "text-label-secondary text-[13px] leading-[18px] font-[590]";

/** Headline(17/22 590) primary — 카드 안 소제목·플랜 이름. */
export const HEADLINE = "text-label-primary text-[17px] leading-[22px] font-[590]";

/**
 * 문단 안 텍스트 링크의 44px 히트 영역(Stage QA LOW). 위아래 음수 여백으로 줄 높이(20px)는 그대로 둔다 — 44 − 2×12 = 20.
 */
export const INLINE_LINK_TOUCH = "inline-flex min-h-11 items-center -my-3";
