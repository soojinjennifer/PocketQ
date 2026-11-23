import type { GuardianConsentStatus } from "shared-types";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { SettingsSection } from "../../shared/ui/settings-section/SettingsSection";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { PlanSummary } from "./PlanSummary";
import { planLabel } from "./planLabel";
import { useCheckoutPreview } from "./useCheckoutPreview";
import { isCheckoutAvailable } from "./billingStatusView";
import { useBillingStatus } from "./useBillingStatus";
import { useGuardianCurrent } from "./useGuardianCurrent";

const GUARDIAN_STATUS_LABEL: Record<GuardianConsentStatus, string> = {
  none: "요청 전",
  pending: "대기",
  approved: "완료",
  declined: "거절",
  expired: "만료",
  revoked: "철회",
};

/**
 * 설정 화면의 구독·보호자 동의 섹션(Q-O10, Figma `494:491`/`494:556`/`494:621` 요약부). 2단계 범위:
 * 플랜·이용 안내(서버 문구) + 결제가 열려 있고 Basic이 아니면 "구독 신청" 행 + 만 19세 미만이면 보호자 동의 상태.
 * 구독 관리·카드 변경·해지·결제 내역 행은 3단계(F-b). 날짜는 서버 문구(notice)를 그대로 쓰고 화면에서 계산하지 않는다.
 */
export function BillingSettingsSections() {
  const statusView = useBillingStatus();
  const status = statusView.status ?? null;
  const available = isCheckoutAvailable(statusView);
  const { state: previewState } = useCheckoutPreview(available);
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

  return (
    <>
      {status ? (
        <SettingsSection title="구독·결제">
          <PlanSummary plan={planLabel(status)} message={status.notice?.message ?? null} />
          {available && status.entitlement !== "basic_active" ? (
            <MenuRow
              label="구독 신청"
              to="/billing/subscribe"
              value={plan ? `${plan.name} 월 ${formatWon(plan.amount)}원` : undefined}
            />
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
