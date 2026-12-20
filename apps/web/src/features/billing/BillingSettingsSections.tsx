import type { ReactNode } from "react";
import { MenuRow } from "../../shared/ui/menu-row/MenuRow";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { TWO_COLUMN_EQUAL, WIDE_CONTENT } from "../../shared/ui/page-shell/layoutStyles";
import { SettingsSection } from "../../shared/ui/settings-section/SettingsSection";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { GUARDIAN_STATUS_LABEL } from "./guardianStatusLabel";
import { PlanSummary } from "./PlanSummary";
import { planLabel } from "./planLabel";
import { deriveSettingsSubscription } from "./deriveSettingsSubscription";
import { deriveUnsubscribedSettingsRows, planSummaryTone } from "./deriveSettingsRows";
import { useCheckoutPreview } from "./useCheckoutPreview";
import { isCheckoutAvailable } from "./billingStatusView";
import { useBillingStatus } from "./useBillingStatus";
import { useBillingSubscription } from "./useBillingSubscription";
import { useGuardianCurrent } from "./useGuardianCurrent";
import { useStartCardChange } from "./useStartCardChange";
import { CreditSettingsRow } from "./credits/CreditSettingsRow";

interface BillingSettingsSectionsProps {
  /**
   * 계정 섹션(이용약관·개인정보처리방침·로그아웃). 로그아웃은 features/auth라 page가 조립해 슬롯으로 넘긴다(feature 간 직접 참조 금지).
   * 구독·결제 카드 아래 2열 행의 왼쪽 칸에 놓인다.
   */
  accountSection: ReactNode;
}

/**
 * 설정 화면 본문(Q-O10, Figma BILL-10A `494:491` / 10B `507:2958` / 10C `507:3368` / 10D `494:698` / 10E `507:3667`).
 * - 배치: 구독·결제 카드 전체 폭 → 아래 2열 행 [계정(왼쪽), 보호자 동의(오른쪽, 만 19세 미만만)]. `lg`(1024) 미만은 1열 — DOM 순서가 읽기 순서.
 * - 플랜 요약: 가운데 정렬 상자 + 상태별 색(`planSummaryTone`).
 * - 10A/10B(구독 관리 대상 아님): "구독 신청 및 관리"/"구독 신청" + 결제 내역·결제 카드 변경 "없음" 정적 행(`deriveUnsubscribedSettingsRows`).
 * - 3-1(BILL-10C/10D): 토스 구독 중이면 "구독 신청 및 관리"·"결제 내역·청구서"(값 "다음 결제일 YYYY.MM.DD", 오너 2026-12-09)·"결제 카드 변경"(토스 창 바로, DN-4),
 *   해지 예약이면 "구독 관리"·"해지 취소"(→ 구독 관리, DN-4)·"결제 내역·청구서"·"결제 카드 변경". 구독 이력이 있으면 결제 열림과 무관하게 노출.
 * 날짜는 서버 값의 형식만 바꾸고 화면에서 계산하지 않는다. 구독 정보 조회가 실패하면 "없음" 행 없이 2단계 표시 그대로 둔다.
 */
export function BillingSettingsSections({ accountSection }: BillingSettingsSectionsProps) {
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
  const subscription = subscriptionState.kind === "ready" ? subscriptionState.data : null;
  const managed = deriveSettingsSubscription(subscription);
  const unsubscribed = status
    ? deriveUnsubscribedSettingsRows({
        status,
        managed,
        subscription,
        checkoutAvailable: available,
        planOffer: plan ? `${plan.name} 월 ${formatWon(plan.amount)}원` : undefined,
      })
    : null;

  return (
    <div className={`${WIDE_CONTENT} flex flex-col gap-6`}>
      {status ? (
        <SettingsSection title="구독·결제">
          <PlanSummary
            plan={managed.summary?.plan ?? planLabel(status)}
            message={managed.summary ? managed.summary.message : (status.notice?.message ?? null)}
            tone={planSummaryTone(status, managed)}
          />
          {managed.manageRow ? (
            <MenuRow label={managed.manageRow.label} to="/billing/manage" value={managed.manageRow.value} />
          ) : unsubscribed?.entryRow ? (
            unsubscribed.entryRow.to ? (
              <MenuRow
                label={unsubscribed.entryRow.label}
                to={unsubscribed.entryRow.to}
                value={unsubscribed.entryRow.value}
              />
            ) : (
              <MenuRow label={unsubscribed.entryRow.label} value={unsubscribed.entryRow.value} />
            )
          ) : null}
          {managed.undoRow ? <MenuRow label="해지 취소" to="/billing/manage" value="구독 계속하기" /> : null}
          {managed.paymentsRow ? (
            <MenuRow label="결제 내역·청구서" to="/billing/payments" value={managed.paymentsValue ?? undefined} />
          ) : unsubscribed?.paymentsNone ? (
            <MenuRow label="결제 내역·청구서" value="없음" />
          ) : null}
          {managed.cardChangeRow ? (
            <MenuRow
              label="결제 카드 변경"
              value={managed.cardChangeRow.value}
              showChevron
              onClick={() => void cardChange.start()}
            />
          ) : unsubscribed?.cardChangeNone ? (
            <MenuRow label="결제 카드 변경" value="없음" />
          ) : null}
          {/* 크레딧 충전(D-W9): 충전이 열려 있을 때만 — 닫혀 있으면 null이라 기존 DOM 그대로. */}
          <CreditSettingsRow />
          {cardChange.error ? (
            <div className="py-3">
              <InlineAlert message={cardChange.error} />
            </div>
          ) : null}
        </SettingsSection>
      ) : null}
      <div className={TWO_COLUMN_EQUAL}>
        {accountSection}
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
      </div>
    </div>
  );
}
