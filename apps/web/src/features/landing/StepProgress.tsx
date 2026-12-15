import { useRef, type KeyboardEvent } from "react";
import { LANDING_FOCUS_RING } from "./landingStyles";

interface StepProgressProps {
  steps: readonly { tag: string }[];
  active: number;
  onSelect: (index: number) => void;
}

/**
 * How it works 진행 바(Figma `Step Progress` `551:212`: 4칸, 높이 4, 간격 8, 현재 `brand/green`·나머지 `border/edge`).
 * 칸마다 단계로 바로 가는 버튼이다. 보이는 막대는 4px이고 버튼 높이 44px로 터치 영역을 보장하되, 위아래 음수 여백으로
 * 레이아웃 높이는 막대 그대로 둔다. 칸에 포커스가 있을 때 ←/→로 이전·다음 단계로 이동한다(처음↔끝 순환).
 */
export function StepProgress({ steps, active, onSelect }: StepProgressProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const target = (active + delta + steps.length) % steps.length;
    onSelect(target);
    buttonRefs.current[target]?.focus();
  };

  return (
    <div role="group" aria-label="단계 선택" className="-my-5 flex gap-2" onKeyDown={onKeyDown}>
      {steps.map((step, i) => {
        const isActive = i === active;
        return (
          <button
            key={step.tag}
            ref={(element) => {
              buttonRefs.current[i] = element;
            }}
            type="button"
            aria-label={`STEP ${i + 1}: ${step.tag}`}
            aria-current={isActive ? "step" : undefined}
            onClick={() => onSelect(i)}
            className={`flex h-11 flex-1 cursor-pointer items-center ${LANDING_FOCUS_RING}`}
          >
            <span
              aria-hidden="true"
              className={`h-1 w-full rounded-full transition-colors motion-reduce:transition-none ${
                isActive ? "bg-landing-brand-green" : "bg-landing-border-edge"
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}
