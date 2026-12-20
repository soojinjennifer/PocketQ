import { Fragment, useId } from "react";
import { ELEVATED_CARD_SHADOW } from "../card/ElevatedCard";
import { FILTER_PILL_SHAPE } from "../filter-pill/FilterPill";
import { FOOTNOTE } from "../page-shell/layoutStyles";

export interface ChoiceOption<V extends string> {
  value: V;
  title: string;
  /**
   * card 설명. 문자열은 한 줄(기존 DOM 그대로). 배열은 줄마다 한 줄씩 가운데 정렬로 쌓는다(크레딧 충전권 BILL-12B `602:3112`
   * "30,000원 ·" / "300크레딧 + 보너스 20크레딧"). 카드 높이 84는 그대로다(design 사전 검토 2026-12-20).
   */
  description?: string | readonly string[];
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
 * card 선택 상태(D-3 해소, 2026-12-20): Figma Grade Card `Selected=true`(예: BILL-12B `602:3112`)는 `Selected=false`(`35:35`)와
 * 같고 테두리만 1.5px solid `brand/indigo`(`--color-brand`)다. Tailwind 스케일에 1.5px가 없어 `border-[1.5px]`를 쓰고,
 * 선택 전에도 투명 테두리로 자리를 잡아 고를 때 크기가 흔들리지 않게 한다(border-box라 Figma 높이 84에 테두리가 포함된다).
 * 키보드 초점은 선택과 구별되도록 `ring-offset-2` 초점 링을 그대로 둔다.
 * pill·chip은 결정 필요 D-3 그대로 — Figma에 선택 상태가 없어 `FilterPill` 선택 색을 쓴다.
 */
const CARD_SELECTED_BORDER = "border-[1.5px] border-transparent peer-checked:border-brand";
const PEER_FOCUS =
  "peer-focus-visible:ring-2 peer-focus-visible:ring-brand peer-focus-visible:ring-offset-2";

const OPTION_STYLES: Record<ChoiceGroupProps<string>["variant"], string> = {
  card: `bg-bg-elevated flex h-[84px] flex-1 flex-col items-center justify-center gap-[3px] rounded-[16px] px-2.5 py-5 ${ELEVATED_CARD_SHADOW} ${CARD_SELECTED_BORDER} ${PEER_FOCUS}`,
  pill: `${FILTER_PILL_SHAPE} min-h-11 bg-bg-elevated text-label-secondary peer-checked:bg-brand peer-checked:text-label-on-dark ${PEER_FOCUS}`,
  // Figma Grade Card(`507:3080`): 글자 16 Regular `label/primary`, "부"·"모" 폭 46 → `min-w-[46px]`. 높이 34는 터치 44px 미달 →
  // `min-h-11` 유지(메모 `492:491` 결정). 선택 색은 pill과 같다(D-3: Figma 선택 상태 없음).
  chip: `inline-flex shrink-0 items-center justify-center min-h-11 min-w-[46px] rounded-[8px] px-2.5 text-[16px] font-normal bg-bg-elevated text-label-primary ${ELEVATED_CARD_SHADOW} peer-checked:bg-brand peer-checked:text-label-on-dark ${PEER_FOCUS}`,
};

/**
 * card 묶음(Figma Age Cards `601:1556`): 나란히 놓일 때 `gap 10`(`gap-2.5`). 제목·설명은 낱말 중간에서 끊기지 않게
 * `whitespace-nowrap`이다. 나란히/세로는 고정 폭 기준점이 아니라 내용으로 정한다 — 묶음은 `flex-wrap`, 카드는 `flex-1 basis-0`
 * (`min-w-0` 없음)이라 카드의 최소 폭이 min-content(한 줄 제목·설명 + 좌우 여백)가 된다. 두 장의 min-content + gap이 폭보다 크면
 * 둘째 카드가 다음 줄로 넘어가 전체 폭을 채운다. 글꼴(Apple/비Apple)마다 글자 폭이 달라도 넘치지 않는다.
 */
const GROUP_STYLES: Record<ChoiceGroupProps<string>["variant"], string> = {
  card: "flex flex-wrap gap-2.5",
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
          className={`${variant === "card" ? "flex flex-1 basis-0" : "inline-flex"} ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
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
                <span className="text-label-primary text-[20px] leading-[28px] font-bold whitespace-nowrap">
                  {option.title}
                </span>
                {/* 접근 가능한 이름이 "제목 설명"으로 띄어 읽히게 공백을 둔다(flex 안이라 화면에는 드러나지 않음). */}
                {option.description && option.description.length > 0 ? " " : null}
                {typeof option.description === "string" && option.description ? (
                  <span className={`${FOOTNOTE} whitespace-nowrap`}>{option.description}</span>
                ) : null}
                {typeof option.description !== "string" && option.description && option.description.length > 0 ? (
                  <span className={`${FOOTNOTE} text-center`}>
                    {option.description.map((line, index) => (
                      // 줄 사이 공백 — block 줄이라 화면에는 드러나지 않고, 접근 가능한 이름이 띄어 읽힌다.
                      <Fragment key={`${index}-${line}`}>
                        {index > 0 ? " " : null}
                        <span className="block whitespace-nowrap">{line}</span>
                      </Fragment>
                    ))}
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
