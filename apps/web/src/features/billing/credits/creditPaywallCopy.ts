import type { CheckoutPreviewOpen } from "shared-types";
import { formatWon } from "../../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../../shared/ui/info-row/InfoRows";

/**
 * 402 결제 유도 팝업의 요금제 선택(BILL-12A `617:1773`)·크레딧 부족(BILL-12D `617:1813`) 문구. 문장 틀은 Figma 고정 문구, 숫자(금액·
 * 크레딧)는 모두 서버 미리보기 값이다(오너 결정 2026-12-22). 화면은 곱셈 하나(문제 1개 크레딧 × 크레딧당 원)만 한다.
 */

export const PLAN_CHOICE_TITLE = "계속 풀려면 이용 방법을 골라 주세요";
export const CREDITS_EXHAUSTED_TITLE = "크레딧이 부족해요";
export const CREDITS_EXHAUSTED_NOTICE = "이미 푼 문제와 학습 기록은 계속 볼 수 있어요.";
/** 12D에서 충전이 명시적으로 닫혔을 때(충전하기 없음) 안내 앞에 붙는 문장. 오너 요청 2026-12-22, Figma 미반영(문구 임시). */
export const CREDIT_CHARGE_CLOSED_NOTICE = "지금은 크레딧을 충전할 수 없어요.";
export const BASIC_START_LABEL = "Basic으로 시작하기";
export const CREDIT_CHARGE_LABEL = "충전하기";

export interface PlanChoiceCopy {
  name: string;
  price: string;
  description: string;
}

/** Basic 카드 — 가격은 구독 미리보기 `plan.amount`. */
export function basicPlanCopy(plan: CheckoutPreviewOpen["plan"]): PlanChoiceCopy {
  return {
    name: "Basic 월정액",
    price: `월 ${formatWon(plan.amount)}원`,
    description: "문제 무제한 · 자동결제, 언제든 해지",
  };
}

/** 크레딧 충전 카드 — 가장 싼 충전권 금액, 문제당 크레딧·크레딧당 원은 크레딧 미리보기 값. */
export function creditPlanCopy(offer: { minPackAmount: number; creditsPerProblem: number; wonPerCredit: number }): PlanChoiceCopy {
  return {
    name: "크레딧 충전",
    price: `${formatWon(offer.minPackAmount)}원부터`,
    description: `문제 1개 = ${formatWon(offer.creditsPerProblem)}크레딧(${formatWon(offer.creditsPerProblem * offer.wonPerCredit)}원) · 결제일부터 1년 이용`,
  };
}

/** 12D 정보 행 — 아는 값만 그린다(미리보기 조회 실패면 행 없음). */
export function creditsExhaustedRows({
  balance,
  creditsPerProblem,
}: {
  balance: number | null;
  creditsPerProblem: number | null;
}): InfoRowItem[] {
  const rows: InfoRowItem[] = [];
  if (balance !== null) rows.push({ label: "남은 크레딧", value: `${formatWon(balance)}크레딧` });
  if (creditsPerProblem !== null) rows.push({ label: "문제 1개", value: `${formatWon(creditsPerProblem)}크레딧` });
  return rows;
}
