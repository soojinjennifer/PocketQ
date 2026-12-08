import { useId } from "react";
import { ELEVATED_CARD_SHADOW } from "../card/ElevatedCard";
import { FILTER_PILL_SHAPE } from "../filter-pill/FilterPill";

export interface ChoiceOption<V extends string> {
  value: V;
  title: string;
  description?: string;
}

interface ChoiceGroupProps<V extends string> {
  /** 그룹 이름(`aria-labelledby`) — 화면의 보이는 제목 id. */
  labelledBy: string;
  /** 선택 전 비활성 버튼 안내처럼 그룹 설명이 있으면 그 id. */
  describedBy?: string;
  options: readonly ChoiceOption<V>[];
  /** null이면 아무것도 고르지 않은 상태(미리 선택 없음, L1 §4.5). */
  value: V | null;
  onChange: (value: V) => void;
  /**
   * card: 연령 선택(Figma Grade Card `35:35`, 연령 확인 `517:1209`), pill: FilterPill 모양(둥근 pill),
   * chip: 보호자 관계(BILL-5A `507:3062` — 흰 작은 Grade Card: `radius 8`·`px 10`·`Elevation/Card` 그림자).
   */
  variant: "card" | "pill" | "chip";
  disabled?: boolean;
}

/**
 * 네이티브 라디오 그룹(`role="radiogroup"`) — 화살표 키·스페이스 동작은 브라우저 기본 그대로다. 라디오는 `peer sr-only`로 숨기고
 * 보이는 카드/pill이 `peer-checked`·`peer-focus-visible`로 상태를 그린다.
 * 결정 필요 D-3: Figma에 선택·초점 상태가 없어 card는 `ring-brand` 후보, pill은 `FilterPill` 선택 색을 쓴다.
 */
const SELECTED_RING = "peer-checked:ring-2 peer-checked:ring-brand";
const PEER_FOCUS =
  "peer-focus-visible:ring-2 peer-focus-visible:ring-brand peer-focus-visible:ring-offset-2";

const OPTION_STYLES: Record<ChoiceGroupProps<string>["variant"], string> = {
  card: `bg-bg-elevated flex h-[84px] flex-1 flex-col items-center justify-center gap-[3px] rounded-[16px] px-2.5 py-5 ${ELEVATED_CARD_SHADOW} ${SELECTED_RING} ${PEER_FOCUS}`,
  pill: `${FILTER_PILL_SHAPE} min-h-11 bg-bg-elevated text-label-secondary peer-checked:bg-brand peer-checked:text-label-on-dark ${PEER_FOCUS}`,
  // Figma Grade Card(`507:3080`): 글자 16 Regular `label/primary`, "부"·"모" 폭 46 → `min-w-[46px]`. 높이 34는 터치 44px 미달 →
  // `min-h-11` 유지(메모 `492:491` 결정). 선택 색은 pill과 같다(D-3: Figma 선택 상태 없음).
  chip: `inline-flex shrink-0 items-center justify-center min-h-11 min-w-[46px] rounded-[8px] px-2.5 text-[16px] font-normal bg-bg-elevated text-label-primary ${ELEVATED_CARD_SHADOW} peer-checked:bg-brand peer-checked:text-label-on-dark ${PEER_FOCUS}`,
};

const GROUP_STYLES: Record<ChoiceGroupProps<string>["variant"], string> = {
  card: "flex flex-col gap-4 sm:flex-row",
  pill: "flex flex-wrap gap-2",
  chip: "flex flex-wrap gap-2",
};

export function ChoiceGroup<V extends string>({
  labelledBy,
  describedBy,
  options,
  value,
  onChange,
  variant,
  disabled = false,
}: ChoiceGroupProps<V>) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={GROUP_STYLES[variant]}
    >
      {options.map((option) => (
        <label
          key={option.value}
          className={`${variant === "card" ? "flex flex-1" : "inline-flex"} ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
            className="peer sr-only"
          />
          <span className={OPTION_STYLES[variant]}>
            {variant === "card" ? (
              <>
                <span className="text-label-primary text-[22px] leading-[28px] font-bold">
                  {option.title}
                </span>
                {/* 접근 가능한 이름이 "제목 설명"으로 띄어 읽히게 공백을 둔다(flex 안이라 화면에는 드러나지 않음). */}
                {option.description ? " " : null}
                {option.description ? (
                  <span className="text-label-secondary text-[13px] leading-[18px]">
                    {option.description}
                  </span>
                ) : null}
              </>
            ) : (
              option.title
            )}
          </span>
        </label>
      ))}
    </div>
  );
}
