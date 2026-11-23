import { useId, useState } from "react";
import type { AgeDeclaration } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ChoiceGroup, type ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { billingErrorMessage } from "./billingErrors";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";

const OPTIONS: readonly ChoiceOption<AgeDeclaration>[] = [
  {
    value: "adult_19_plus",
    title: "만 19세 이상이에요",
    description: "바로 구독 신청으로 이동해요",
  },
  {
    value: "minor_under_19",
    title: "만 19세 미만이에요",
    description: "보호자 동의 후 결제할 수 있어요",
  },
];

interface AgeDeclarationStepProps {
  onSubmit: (declaration: AgeDeclaration) => Promise<void>;
}

/** 연령 자기 신고(Figma `489:265` BILL-4, L1 §4.5 1단계). 카드 하나 안에 제목·선택·버튼. 미리 선택 없음, 고르기 전 "다음" 비활성. */
export function AgeDeclarationStep({ onSubmit }: AgeDeclarationStepProps) {
  const titleId = useId();
  const hintId = useId();
  const [selected, setSelected] = useState<AgeDeclaration | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(selected);
    } catch (submitError) {
      setError(billingErrorMessage(submitError, "연령 정보를 저장하지 못했어요."));
      setSubmitting(false);
    }
  };

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title="구독을 시작하기 전에 나이를 확인할게요"
        description="만 19세 미만이면 결제 전에 보호자 동의가 필요해요."
      />
      <ChoiceGroup
        variant="card"
        labelledBy={titleId}
        options={OPTIONS}
        value={selected}
        onChange={setSelected}
        disabled={submitting}
      />
      <InlineAlert message={error} />
      <Button
        variant="primary"
        disabled={selected === null || submitting}
        aria-describedby={selected === null ? hintId : undefined}
        onClick={() => void handleSubmit()}
      >
        다음
      </Button>
      <p id={hintId} className="sr-only">
        하나를 고르면 다음으로 갈 수 있어요
      </p>
    </PanelCard>
  );
}
