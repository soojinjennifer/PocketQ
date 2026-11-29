import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { SettingsSection } from "../../shared/ui/settings-section/SettingsSection";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { GUARDIAN_STATUS_LABEL } from "./guardianStatusLabel";
import { PlanSummary } from "./PlanSummary";
import { planLabel } from "./planLabel";
import { deriveSettingsSubscription } from "./deriveSettingsSubscription";
import { useCheckoutPreview } from "./useCheckoutPreview";
import { isCheckoutAvailable } from "./billingStatusView";
import { useBillingStatus } from "./useBillingStatus";
import { useBillingSubscription } from "./useBillingSubscription";
import { useGuardianCurrent } from "./useGuardianCurrent";
import { useStartCardChange } from "./useStartCardChange";

/**
 * 설정 화면의 구독·보호자 동의 섹션(Q-O10, Figma `494:491`/`507:2958`/`507:3368` 요약부).
 * - 2단계: 플랜·이용 안내(서버 문구) + 결제가 열려 있고 Basic이 아니면 "구독 신청" 행 + 만 19세 미만이면 보호자 동의 상태.
 * - 3-1(BILL-10C/10D): 토스 구독 중이면 "구독 신청 및 관리"·"결제 내역·청구서"·"결제 카드 변경"(토스 창 바로, DN-4),
 *   해지 예약이면 "구독 관리"·"해지 취소"(→ 구독 관리, DN-4)·"결제 내역·청구서"·"결제 카드 변경". 구독 이력이 있으면 결제 열림과 무관하게 노출.
 * 날짜는 서버 값의 형식만 바꾸고 화면에서 계산하지 않는다. 구독 정보 조회가 실패하면 2단계 표시 그대로 둔다.
 */
export function BillingSettingsSections() {
  const statusView = useBillingStatus();
  const status = statusView.status ?? null;
  const available = isCheckoutAvailable(statusView);
  const { state: previewState } = useCheckoutPreview(available);
  const { state: subscriptionState } = useBillingSubscription();
  const cardChange = useStartCardChange();
  const isMinor =
    available &&
    previewState.kind === "ready" &&
    previewState.preview.available &&
    previewState.preview.ageDeclaration === "minor_under_19";
  const guardian = useGuardianCurrent(isMinor);

  const plan =
    previewState.kind === "ready" && previewState.preview.available
      ? previewState.preview.plan
      : null;
  const managed = deriveSettingsSubscription(
    subscriptionState.kind === "ready" ? subscriptionState.data : null,
  );

  return (
    <>
      {status ? (
        <SettingsSection title="구독·결제">
          <PlanSummary
            plan={managed.summary?.plan ?? planLabel(status)}
            message={managed.summary ? managed.summary.message : (status.notice?.message ?? null)}
          />
          {managed.manageRow ? (
            <MenuRow label={managed.manageRow.label} to="/billing/manage" value={managed.manageRow.value} />
          ) : available && status.entitlement !== "basic_active" ? (
            <MenuRow
              label="구독 신청"
              to="/billing/subscribe"
              value={plan ? `${plan.name} 월 ${formatWon(plan.amount)}원` : undefined}
            />
          ) : null}
          {managed.undoRow ? <MenuRow label="해지 취소" to="/billing/manage" value="구독 계속하기" /> : null}
          {managed.paymentsRow ? <MenuRow label="결제 내역·청구서" to="/billing/payments" /> : null}
          {managed.cardChangeRow ? (
            <MenuRow
              label="결제 카드 변경"
              value={managed.cardChangeRow.value}
              showChevron
              onClick={() => void cardChange.start()}
            />
          ) : null}
          {cardChange.error ? (
            <div className="py-3">
              <InlineAlert message={cardChange.error} />
            </div>
          ) : null}
        </SettingsSection>
      ) : null}
      {isMinor ? (
        <SettingsSection title="보호자 동의 (만 19세 미만)">
          <MenuRow
            label="보호자 동의 상태"
            value={
              guardian
                ? [GUARDIAN_STATUS_LABEL[guardian.status], guardian.guardianNameMasked]
                    .filter(Boolean)
                    .join(" · ")
                : "확인 중"
            }
          />
        </SettingsSection>
      ) : null}
    </>
  );
}
