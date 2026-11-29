import type { AgeDeclaration } from "shared-types";
import type { ChoiceOption } from "../../shared/ui/choice-group/ChoiceGroup";

/** 연령 확인 문구 — 구독 신청 화면 연령 단계와 풀이 화면 연령 확인 팝업(Figma `517:1209`)이 공유한다. */
export const AGE_DECLARATION_TITLE = "구독을 시작하기 전에 나이를 확인할게요";
export const AGE_DECLARATION_DESCRIPTION = "만 19세 미만이면 결제 전에 보호자 동의가 필요해요.";
export const AGE_DECLARATION_HINT = "하나를 고르면 다음으로 갈 수 있어요";
export const AGE_DECLARATION_SAVE_ERROR = "연령 정보를 저장하지 못했어요.";

export const AGE_DECLARATION_OPTIONS: readonly ChoiceOption<AgeDeclaration>[] = [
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
