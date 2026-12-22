import { FOCUS_RING } from "../focus/focusRing";
import { COMPACT_TOUCH_AREA } from "../touch-target/compactTouchArea";

type FilterPillSize = "default" | "compact";

interface FilterPillProps {
  label: string;
  selected: boolean;
  onClick: () => void;
  /** `"compact"`(Figma `622:13`)는 "풀이 내역 지우기"와 같은 높이 28px 토글이다. @default "default" */
  size?: FilterPillSize;
}

/** 포커스 키보드 사용자를 위한 공용 focus-visible 스타일(`shared/ui/button/Button`과 동일 규칙). */
const FOCUS_STYLE =
  "outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2";

// `shrink-0`: 마이페이지 필터 행(가로 스크롤 컨테이너) 안에서 Pill이 눌려 찌그러지지 않도록 한다
// — `flex-wrap` 컨테이너에서 쓰여도 줄바꿈 여부에는 영향이 없어 안전하다.
/** 필터 Pill 모양(포커스·색 제외). 결제 화면의 관계 선택 pill(`ChoiceGroup` pill)이 같은 모양을 쓴다. */
export const FILTER_PILL_SHAPE =
  "inline-flex shrink-0 items-center justify-center rounded-full px-[16px] py-[7px] text-[15px] font-[590]";
const BASE_STYLE = `${FILTER_PILL_SHAPE} ${FOCUS_STYLE}`;

const COMPACT_STYLE = `inline-flex h-7 shrink-0 items-center justify-center rounded-full px-[16px] text-[15px] font-[590] ${COMPACT_TOUCH_AREA} ${FOCUS_RING}`;

const SIZE_STYLES: Record<FilterPillSize, { base: string; on: string; off: string }> = {
  default: {
    base: BASE_STYLE,
    on: "bg-brand text-label-on-dark",
    off: "bg-bg-elevated text-label-secondary",
  },
  compact: {
    base: COMPACT_STYLE,
    on: "bg-brand text-label-on-dark active:bg-brand-deep",
    off: "bg-bg-elevated text-label-primary active:bg-fill-tint-brand",
  },
};

/**
 * Figma `4 · MyPage` 필터 Pill 행(node `40:56`) 실측 스타일. 선택 상태는 브랜드 채움
 * (`bg-brand`/`text-label-on-dark`), 비선택 상태는 카드와 같은 흰 배경(`bg-bg-elevated`) +
 * 보조 라벨색이며 **보더가 없다**(`NavTabBar`의 유리 탭과는 다른 컴포넌트다 — 그쪽은 탭 전환,
 * 이쪽은 목록 필터라 시각/의미가 모두 달라 별도 공통 컴포넌트로 분리했다).
 *
 * 실제 라벨은 호출 측이 데이터에서 동적으로 만들어 전달한다(Figma의 정적 예시 문구를 하드코딩하지
 * 않는다). 선택 여부/클릭 동작도 이 컴포넌트가 소유하지 않는다.
 */
export function FilterPill({ label, selected, onClick, size = "default" }: FilterPillProps) {
  const styles = SIZE_STYLES[size];

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`${styles.base} ${selected ? styles.on : styles.off}`}
    >
      {label}
    </button>
  );
}
