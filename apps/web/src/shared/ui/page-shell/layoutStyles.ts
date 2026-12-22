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

/** Subheadline(15/20) 글자 크기만 — 색은 쓰는 곳이 정한다(가입 동의 게이트 오류 문구 등). */
export const SUBHEADLINE = "text-[15px] leading-[20px]";

/** Subheadline Semibold(15/20 590) primary — 카드 안 입력 묶음 제목(가입 동의 연령 2택 "나이를 골라 주세요"). */
export const SUBHEADLINE_SEMIBOLD = `text-label-primary ${SUBHEADLINE} font-[590]`;

/** Footnote(13/18) 글자 크기만 — 색은 쓰는 곳이 정한다(`FOOTNOTE`·`FOOTNOTE_LABEL`이 이 값으로 만든다, 국외 이전 표 본문 칸). */
export const FOOTNOTE_SIZE = "text-[13px] leading-[18px]";

/** Footnote Semibold secondary(13/18 590) — 입력칸 라벨·라디오 그룹 이름·설정 섹션 제목. */
export const FOOTNOTE_LABEL = `text-label-secondary ${FOOTNOTE_SIZE} font-[590]`;

/** Title 2(22/28 Bold) primary — 팝업 제목(`PanelDialog` `<h2>`)·요금제 선택 카드 가격(BILL-12A `617:1773`). */
export const TITLE2 = "text-label-primary text-[22px] leading-[28px] font-bold";

/** Headline(17/22 590) primary — 카드 안 소제목·플랜 이름. */
export const HEADLINE = "text-label-primary text-[17px] leading-[22px] font-[590]";

/**
 * 문단 안 텍스트 링크의 44px 히트 영역(Stage QA LOW). 위아래 음수 여백으로 줄 높이(20px)는 그대로 둔다 — 44 − 2×12 = 20.
 */
export const INLINE_LINK_TOUCH = "inline-flex min-h-11 items-center -my-3";

/**
 * Title 1 가운데 제목이 있는 페이지 본문 묶음 — 제목·콘텐츠를 가운데 세로로 쌓고 Figma Body `gap 24`
 * (구독 결제 BILL-3A/3B·8A·보호자 동의 5A·결제 내역 BILL-11·설정 BILL-10A~E). 페이지 파일에서 직접 쓰지 않고 `TitledPage`를 쓴다(설정 제외).
 */
export const PAGE_STACK = "flex w-full flex-col items-center gap-6";

/** 넓은 콘텐츠 폭(Figma 1040px — 보호자 동의 두 칸, 구독 결제 BILL-8A 콘텐츠). */
export const WIDE_CONTENT = "w-full max-w-[1040px]";

/**
 * 같은 폭 두 칸(Figma 8A `Cards` 512 + 16 + 512, 보호자 동의 `490:264`(유력, 2026-11-29 재매핑)). `lg`(1024) 미만은 1열 — DOM 순서가 읽기 순서다.
 * 카드 높이는 각자(`items-start`).
 */
export const TWO_COLUMN_EQUAL = `grid ${WIDE_CONTENT} grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start`;

/**
 * 구독 결제(BILL-3A/3B `504:968`) 콘텐츠 폭 — `lg`(1024) 이상 Figma `Cards` 1040(두 칸), 미만(iPad 세로·Split View)은
 * 구독 신청 카드 폭 600으로 한 열. 섹션 제목 "구독 관리"와 카드 묶음이 같은 폭을 쓴다.
 */
export const CHECKOUT_PAGE_CONTENT = "w-full max-w-[600px] lg:max-w-[1040px]";

/**
 * 구독 결제 두 칸 — 왼쪽 Plan Card 424(`501:7931`) + gap 16 + 오른쪽 Subscribe Card 600(`504:1366`) Figma 비율.
 * `lg` 미만은 1열(DOM 순서 = 읽기 순서: 현재 플랜 → 구독 신청). 카드 높이는 각자(`items-start`).
 */
export const PLAN_CHECKOUT_COLUMNS =
  "grid w-full grid-cols-1 gap-4 lg:grid-cols-[minmax(0,424fr)_minmax(0,600fr)] lg:items-start";

/**
 * 크레딧 충전(BILL-12B `592:1036`) 콘텐츠 폭 — Figma `592:1045` 786 실측. 가로 1194에서도 한 칸(design 사전 검토 2026-12-20),
 * iPad 세로·Split View는 `AppPageShell` 안쪽 여백까지 줄어든다.
 */
export const CREDIT_CHARGE_CONTENT = "w-full max-w-[786px]";

/** 세로로 쌓는 카드·폼 묶음 간격 16(크레딧 충전 카드 1→카드 2, Figma `592:1047` / 보호자 동의 입력 폼 5A). */
export const CARD_STACK = "flex flex-col gap-4";

/**
 * 결제 내역·청구서(BILL-11 `494:841`) 콘텐츠 폭 — Figma History Card `494:854` 720 실측(기존 `PaymentHistoryList` 값 이동).
 */
export const HISTORY_CONTENT = "w-full max-w-[720px]";

/**
 * 섹션 제목(Title 3 `<h2>`) → 콘텐츠 간격 12px(Figma 3A·8A `Cards` y 37 − 25). Q-15 오너 결정(2026-12-08): 5A·11도 12로 통일
 * (Figma 5A·11도 섹션 제목을 `Content` 안으로 옮겨 12로 반영 2026-12-09).
 */
export const SECTION_GAP = "gap-3";

/** Title 3(20/25 590) primary — 화면 안 섹션 제목(구독 결제 "구독 관리" `<h2>`). `TitledPage` 안에서만 쓴다. */
export const TITLE3 = "text-label-primary text-[20px] leading-[25px] font-[590]";

/** Footnote(13/18 Regular) secondary — 카드 아래 안내 문구(BILL-8D·BILL-11). */
export const FOOTNOTE = `text-label-secondary ${FOOTNOTE_SIZE}`;
