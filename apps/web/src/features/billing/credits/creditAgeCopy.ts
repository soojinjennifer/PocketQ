import type { AgeDeclarationCopy } from "../AgeDeclarationStep";
import { AGE_DECLARATION_DESCRIPTION } from "../ageDeclarationCopy";

/**
 * 크레딧 충전 연령 단계 문구. 만 19세 미만 충전이 열려 있으면 Figma L4-1(오너 승인 2026-12-25), 닫혀 있으면 지금 결제할 수 없다고 알린다
 * (연령은 한 번만 신고하므로 "나중에 바꿀 수 없어요"는 둘 다 남긴다).
 */
export function creditAgeDeclarationCopy(minorPurchaseOpen: boolean): AgeDeclarationCopy {
  return {
    title: "충전하기 전에 나이를 확인할게요",
    description: minorPurchaseOpen
      ? "만 19세 미만이면 결제 전에 보호자 동의가 필요해요. 만 19세 미만으로 고르면 나중에 바꿀 수 없어요."
      : AGE_DECLARATION_DESCRIPTION,
    options: [
      { value: "adult_19_plus", title: "만 19세 이상이에요", description: "바로 크레딧을 충전할 수 있어요" },
      {
        value: "minor_under_19",
        title: "만 19세 미만이에요",
        description: minorPurchaseOpen ? "보호자 동의 후 충전할 수 있어요" : "지금은 결제할 수 없어요",
      },
    ],
  };
}
