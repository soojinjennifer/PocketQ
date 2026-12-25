/**
 * 높이 28px 소형 버튼의 터치 영역을 위아래 8px씩 투명하게 넓혀 44px로 만든다(PRD 접근성 최소 터치 타깃).
 * 보이는 크기와 배치는 그대로다. 위아래로 줄이 겹치면 세로 간격을 16px 이상 둬야 영역이 겹치지 않는다.
 */
export const COMPACT_TOUCH_AREA = "relative before:absolute before:-inset-y-2 before:inset-x-0 before:content-['']";
