import type { CheckoutPreviewOpen } from "shared-types";
import { CurrentPlanCard } from "./CurrentPlanCard";
import { SUBSCRIBE_PREVIEW_BUTTONS } from "./deriveManageView";
import { deriveSubscribePlanRows, SUBSCRIBE_PLAN_BUTTONS_HINT } from "./deriveSubscribePlanRows";
import { useBillingStatus } from "./useBillingStatus";
import { useGuardianCurrent } from "./useGuardianCurrent";

interface SubscribePlanCardProps {
  preview: CheckoutPreviewOpen;
}

const NO_BUSY = {};
const noop = () => {};

/**
 * 구독 결제(BILL-3A `504:968` / 3B `504:1562`) 왼쪽 Plan Card(`501:7931`) — 구독 관리 8A `CurrentPlanCard` 재사용.
 * 구독 전 사용자 화면이라 4행은 지금 상태(`deriveSubscribePlanRows`), "카드 변경"·"구독 해지"는 보이되 비활성(Q-8 오너 결정 2026-12-08).
 * 데이터는 이미 쓰는 API만 쓴다 — `GET /api/billing/status`(현재 플랜), 미성년이면 `GET /api/billing/guardian-consents/current`.
 */
export function SubscribePlanCard({ preview }: SubscribePlanCardProps) {
  const { status } = useBillingStatus();
  const isMinor = preview.ageDeclaration === "minor_under_19";
  const guardian = useGuardianCurrent(isMinor);

  return (
    <CurrentPlanCard
      rows={deriveSubscribePlanRows({ status: status ?? null, isMinor, guardian })}
      notice={null}
      buttons={SUBSCRIBE_PREVIEW_BUTTONS}
      busy={NO_BUSY}
      onButton={noop}
      error={null}
      retryConsentRequired={false}
      focusTarget={null}
      onFocused={noop}
      disabledReason={SUBSCRIBE_PLAN_BUTTONS_HINT}
    />
  );
}
