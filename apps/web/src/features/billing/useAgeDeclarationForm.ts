import { useCallback, useRef, useState } from "react";
import type { AgeDeclaration } from "shared-types";
import { AGE_DECLARATION_SAVE_ERROR } from "./ageDeclarationCopy";
import { billingErrorMessage } from "./billingErrors";

export interface AgeDeclarationForm {
  selected: AgeDeclaration | null;
  submitting: boolean;
  error: string | null;
  select: (declaration: AgeDeclaration) => void;
  submit: () => Promise<void>;
}

/**
 * 연령 자기 신고 폼 상태. 성공하면 `submitting`을 그대로 둔다(호출 측이 단계 전환·이동한다).
 * 실패하면 서버 문구(`billingErrorMessage`)를 보여 주고 다시 시도할 수 있게 한다. 이중 제출은 ref로 막는다.
 */
export function useAgeDeclarationForm(
  onSubmit: (declaration: AgeDeclaration) => Promise<void>,
): AgeDeclarationForm {
  const [selected, setSelected] = useState<AgeDeclaration | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const submit = useCallback(async () => {
    if (!selected || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(selected);
    } catch (submitError) {
      inFlightRef.current = false;
      setError(billingErrorMessage(submitError, AGE_DECLARATION_SAVE_ERROR));
      setSubmitting(false);
    }
  }, [onSubmit, selected]);

  return { selected, submitting, error, select: setSelected, submit };
}
