import type { CheckoutPreviewOpen } from "shared-types";
import type { CreditPreviewState } from "./credits/useCreditCheckoutPreview";
import type { CheckoutPreviewState } from "./useCheckoutPreview";

/** Basic 구독을 시작할 수 있을 때의 서버 값. `needsAge`면 시작 버튼이 이동 대신 연령 확인 팝업을 연다. */
export interface BasicOffer {
  plan: CheckoutPreviewOpen["plan"];
  needsAge: boolean;
}

/** 크레딧 충전 카드(12A)에 쓰는 서버 값. */
export interface CreditOffer {
  /** 가장 싼 충전권 금액("{금액}원부터"). */
  minPackAmount: number;
  creditsPerProblem: number;
  wonPerCredit: number;
}

/**
 * 402 결제 유도 팝업의 형태. 한 번 정하면 바꾸지 않는다(늦게 온 미리보기로 카드가 갑자기 바뀌지 않게).
 * - `subscription`: 기존 BILL-2(`501:7694`/닫힘 `519:897`) 그대로.
 * - `plan-choice`: 요금제 선택 BILL-12A(`617:1773`, Basic 닫힘이면 12A-b `617:1795`).
 * - `credits-exhausted`: 크레딧 부족 BILL-12D(`617:1813`, Basic 닫힘이면 12D-b `617:1837`).
 */
export type PaywallView =
  | { kind: "subscription"; basic: BasicOffer | null; minorUnavailable: boolean }
  | { kind: "plan-choice"; basic: BasicOffer | null; credit: CreditOffer }
  | {
      kind: "credits-exhausted";
      basic: BasicOffer | null;
      /** 충전하기 버튼. 크레딧 미리보기가 명시적으로 `available: false`일 때만 false(조회 실패·시간 초과는 12B가 다시 확인). */
      canCharge: boolean;
      /** 남은 크레딧. 미리보기를 모르면 null(행을 그리지 않는다). */
      balance: number | null;
      /** 문제 1개 차감 크레딧. 미리보기를 모르면 null(행을 그리지 않는다). */
      creditsPerProblem: number | null;
    };

export interface PaywallInputs {
  /** 402 `details.reason === "credits_exhausted"`. */
  creditsExhausted: boolean;
  /** 구독 미리보기. 기다리는 시간이 지나도 `loading`이면 모르는 값으로 본다. */
  subscription: CheckoutPreviewState;
  /** 크레딧 미리보기. 기다리는 시간이 지나도 `loading`이면 모르는 값으로 본다. */
  credit: CreditPreviewState;
}

/**
 * 두 미리보기(구독·크레딧) → 팝업 형태(오너 결정 2026-12-22).
 * - 크레딧 부족(credits_exhausted) → 12D. 충전하기는 크레딧 미리보기가 `available: false`로 확정됐을 때만 숨긴다.
 * - 그 밖의 이유(trial_ended·ended·payment_failed 등) + 크레딧 충전 열림(충전권 1개 이상) → 12A. payment_failed도 12A다.
 * - 그 밖에는 BILL-2 그대로.
 * 어느 형태든 Basic 카드·버튼은 Basic 결제가 열려 있을 때만(만 19세 미만 결제 불가 `guardian_verification_unavailable`은 닫힘).
 */
export function derivePaywallView({ creditsExhausted, subscription, credit }: PaywallInputs): PaywallView {
  const subscriptionPreview = subscription.kind === "ready" ? subscription.preview : null;
  const basic: BasicOffer | null =
    subscriptionPreview?.available && subscriptionPreview.blocker !== "guardian_verification_unavailable"
      ? { plan: subscriptionPreview.plan, needsAge: subscriptionPreview.blocker === "age_declaration_required" }
      : null;
  const creditPreview = credit.kind === "ready" ? credit.preview : null;

  if (creditsExhausted) {
    const open = creditPreview?.available ? creditPreview : null;
    return {
      kind: "credits-exhausted",
      basic,
      canCharge: creditPreview?.available !== false,
      balance: open ? open.balance.balance : null,
      creditsPerProblem: open ? open.creditsPerProblem : null,
    };
  }

  if (creditPreview?.available && creditPreview.packs.length > 0) {
    return {
      kind: "plan-choice",
      basic,
      credit: {
        minPackAmount: Math.min(...creditPreview.packs.map((pack) => pack.amount)),
        creditsPerProblem: creditPreview.creditsPerProblem,
        wonPerCredit: creditPreview.wonPerCredit,
      },
    };
  }

  return {
    kind: "subscription",
    basic,
    minorUnavailable:
      subscriptionPreview?.available === true && subscriptionPreview.blocker === "guardian_verification_unavailable",
  };
}
