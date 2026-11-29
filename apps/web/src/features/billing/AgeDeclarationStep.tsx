import { useId } from "react";
import type { AgeDeclaration } from "shared-types";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { AGE_DECLARATION_DESCRIPTION, AGE_DECLARATION_TITLE } from "./ageDeclarationCopy";
import { AgeDeclarationFields } from "./AgeDeclarationFields";
import { useAgeDeclarationForm } from "./useAgeDeclarationForm";

interface AgeDeclarationStepProps {
  onSubmit: (declaration: AgeDeclaration) => Promise<void>;
}

/** 연령 자기 신고(Figma `517:1209` 연령 확인 카드, L1 §4.5 1단계). 카드 하나 안에 제목·선택·버튼. 미리 선택 없음, 고르기 전 "다음" 비활성. */
export function AgeDeclarationStep({ onSubmit }: AgeDeclarationStepProps) {
  const titleId = useId();
  const form = useAgeDeclarationForm(onSubmit);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle id={titleId} title={AGE_DECLARATION_TITLE} description={AGE_DECLARATION_DESCRIPTION} />
      <AgeDeclarationFields labelledBy={titleId} form={form} />
    </PanelCard>
  );
}
