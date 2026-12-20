import { useEffect, useId, useRef } from "react";
import type { AgeDeclaration } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { ChoiceGroup, type ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { AGE_DECLARATION_HINT, AGE_DECLARATION_OPTIONS } from "./ageDeclarationCopy";
import type { AgeDeclarationForm } from "./useAgeDeclarationForm";

interface AgeDeclarationFieldsProps {
  /** 라디오 그룹 이름 — 보이는 제목 id. */
  labelledBy: string;
  form: AgeDeclarationForm;
  /** 선택지 문구. 기본은 구독용(`AGE_DECLARATION_OPTIONS`, 기존 DOM 그대로) — 크레딧 충전 연령 단계는 충전용 문구를 넘긴다. */
  options?: readonly ChoiceOption<AgeDeclaration>[];
}

/**
 * 연령 선택 카드(Grade Card, `ChoiceGroup card`) + 오류 + "다음" + 선택 전 안내(sr-only).
 * 미리 선택 없음, 고르기 전·저장 중 "다음" 비활성. 부모 카드의 세로 간격(16) 안에 형제로 놓인다.
 * 저장 중에는 "다음"(과 팝업 X)이 비활성이 되어 포커스가 body로 빠지므로, 저장 실패(오류 표시) 뒤에는
 * 다시 활성화된 "다음"으로 포커스를 되돌린다. 성공 경로는 호출 측이 단계 전환·이동하므로 건드리지 않는다.
 */
export function AgeDeclarationFields({
  labelledBy,
  form,
  options = AGE_DECLARATION_OPTIONS,
}: AgeDeclarationFieldsProps) {
  const hintId = useId();
  const { selected, submitting, error, select, submit } = form;
  const nextButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // 실패 시 훅이 `error`와 `submitting=false`를 한 번에 반영하므로, 이 시점에 "다음"은 이미 활성이다.
    if (error !== null && !submitting) nextButtonRef.current?.focus();
  }, [error, submitting]);

  return (
    <>
      <ChoiceGroup
        variant="card"
        labelledBy={labelledBy}
        options={options}
        value={selected}
        onChange={select}
        disabled={submitting}
      />
      <InlineAlert message={error} />
      <Button
        ref={nextButtonRef}
        variant="primary"
        disabled={selected === null || submitting}
        aria-describedby={selected === null ? hintId : undefined}
        onClick={() => void submit()}
      >
        다음
      </Button>
      <p id={hintId} className="sr-only">
        {AGE_DECLARATION_HINT}
      </p>
    </>
  );
}
