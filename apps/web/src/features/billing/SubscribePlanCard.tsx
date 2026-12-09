import type { CheckoutPreviewOpen } from "shared-types";
import { CurrentPlanCard } from "./CurrentPlanCard";
import { SUBSCRIBE_PREVIEW_BUTTONS } from "./deriveManageView";
import { deriveSubscribePlanRows, SUBSCRIBE_PLAN_BUTTONS_HINT } from "./deriveSubscribePlanRows";
import { useBillingStatus } from "./useBillingStatus";
import { useGuardianCurrent } from "./useGuardianCurrent";

interface SubscribePlanCardProps {
  preview: CheckoutPreviewOpen;
  /**
   * 재결제(retry) 화면이면 true — 등록 카드·다음 결제일을 오른쪽 `RetryPaymentCard`와 같은 출처(`preview.retry.card`·
   * `preview.nextBillingDate`)로 보인다(오너 결정 2026-12-09). checkout(결제 전)은 false — 두 행 "없음".
   */
  retry?: boolean;
}

const NO_BUSY = {};
const noop = () => {};

/**
 * 구독 결제(BILL-3A `504:968` / 3B `504:1562`) 왼쪽 Plan Card(`501:7931`) — 구독 관리 8A `CurrentPlanCard` 재사용.
 * 구독 전 사용자 화면이라 4행은 지금 상태(`deriveSubscribePlanRows`), "카드 변경"·"구독 해지"는 보이되 비활성(Q-8 오너 결정 2026-12-08).
 * 재결제 화면(`retry`)은 등록 카드·다음 결제일만 실제 값(미리보기 응답 그대로, 비었으면 "없음").
 * 데이터는 이미 쓰는 API만 쓴다 — `GET /api/billing/status`(현재 플랜), 미성년이면 `GET /api/billing/guardian-consents/current`.
 */
export function SubscribePlanCard({ preview, retry = false }: SubscribePlanCardProps) {
  const { status } = useBillingStatus();
  const isMinor = preview.ageDeclaration === "minor_under_19";
  const guardian = useGuardianCurrent(isMinor);

  return (
    <CurrentPlanCard
      rows={deriveSubscribePlanRows({
        status: status ?? null,
        isMinor,
        guardian,
        retry: retry
          ? { card: preview.retry?.card ?? null, nextBillingDate: preview.nextBillingDate }
          : null,
      })}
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
