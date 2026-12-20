import { useId } from "react";
import type { AgeDeclaration } from "shared-types";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import type { ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { AGE_DECLARATION_DESCRIPTION, AGE_DECLARATION_TITLE } from "./ageDeclarationCopy";
import { AgeDeclarationFields } from "./AgeDeclarationFields";
import { useAgeDeclarationForm } from "./useAgeDeclarationForm";

/** 연령 단계 문구 묶음. 없으면 구독 신청 문구 그대로(기존 DOM 불변). */
export interface AgeDeclarationCopy {
  title: string;
  description: string;
  options: readonly ChoiceOption<AgeDeclaration>[];
}

interface AgeDeclarationStepProps {
  onSubmit: (declaration: AgeDeclaration) => Promise<void>;
  /** 크레딧 충전(BILL-12B) 연령 단계처럼 다른 흐름에서 쓸 때의 문구. */
  copy?: AgeDeclarationCopy;
}

/** 연령 자기 신고(Figma `517:1209` 연령 확인 카드, L1 §4.5 1단계). 카드 하나 안에 제목·선택·버튼. 미리 선택 없음, 고르기 전 "다음" 비활성. */
export function AgeDeclarationStep({ onSubmit, copy }: AgeDeclarationStepProps) {
  const titleId = useId();
  const form = useAgeDeclarationForm(onSubmit);

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title={copy?.title ?? AGE_DECLARATION_TITLE}
        description={copy?.description ?? AGE_DECLARATION_DESCRIPTION}
      />
      <AgeDeclarationFields labelledBy={titleId} form={form} options={copy?.options} />
    </PanelCard>
  );
}
