import type { AgeDeclarationCopy } from "../AgeDeclarationStep";
import { AGE_DECLARATION_DESCRIPTION } from "../ageDeclarationCopy";

/** 크레딧 충전 연령 단계 문구(Figma 없음 — 임시, 결정 필요 D-W4). 설명은 구독과 같다(연령은 한 번만 신고). */
export const CREDIT_AGE_DECLARATION_COPY: AgeDeclarationCopy = {
  title: "충전하기 전에 나이를 확인할게요",
  description: AGE_DECLARATION_DESCRIPTION,
  options: [
    { value: "adult_19_plus", title: "만 19세 이상이에요", description: "바로 충전으로 이동해요" },
    { value: "minor_under_19", title: "만 19세 미만이에요", description: "지금은 결제할 수 없어요" },
  ],
};
