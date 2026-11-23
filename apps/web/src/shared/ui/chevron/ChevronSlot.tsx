import chevronIcon from "../../../assets/icons/keyboard-arrow-right.svg";

interface ChevronSlotProps {
  /** right: 행 끝(`MenuRow`), left: 뒤로 가기(`BackLink`, 래퍼 `-scale-x-100`). */
  direction: "right" | "left";
}

/**
 * Figma `keyboard_arrow_right`(Icon `174:383`/`174:384`, 벡터 `174:375`, fill icon-default) 쉐브론 — 24px, 장식(aria-hidden).
 * `max-w-none`: Tailwind preflight의 `img { max-width: 100% }`가 24px 래퍼 안에서 아이콘을 줄이지 않게 한다.
 */
export function ChevronSlot({ direction }: ChevronSlotProps) {
  return (
    <span
      aria-hidden="true"
      data-chevron={direction}
      className={
        direction === "left"
          ? "flex w-6 shrink-0 -scale-x-100 justify-center px-0.5"
          : "flex w-6 shrink-0 justify-center px-0.5"
      }
    >
      <img src={chevronIcon} alt="" className="size-6 max-w-none" />
    </span>
  );
}
