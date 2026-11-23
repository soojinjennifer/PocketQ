import { NoticeBanner, type NoticeBannerTone } from "../../shared/ui/notice-banner/NoticeBanner";
import { SubscribeCta } from "./SubscribeCta";
import { isCheckoutAvailable, type BillingNotice } from "./billingStatusView";
import { useBillingStatus } from "./useBillingStatus";

const TONE_BY_KIND: Record<BillingNotice["kind"], NoticeBannerTone> = {
  open_promo: "info",
  trial: "info",
  expired: "warning",
};

/**
 * 무료 운영·체험·무료 이용 종료 안내 배너(L1_BILLING §4.1, Phase 1 — 오너 결정 O3: 마이페이지에만).
 * 문구는 서버(`GET /api/billing/status`)가 만든 그대로 보여준다. 안내할 것이 없거나 조회에 실패하면 아무것도 그리지 않는다.
 * Phase 2: 무료 이용 종료(expired)이고 결제가 열려 있으면(`checkoutAvailable`) `action` 슬롯에 구독 버튼을 붙인다(Q-O9).
 */
export function BillingNoticeBanner() {
  const view = useBillingStatus();
  const { notice } = view;
  if (!notice) return null;
  const showCta = notice.kind === "expired" && isCheckoutAvailable(view);
  return (
    <NoticeBanner tone={TONE_BY_KIND[notice.kind]} action={showCta ? <SubscribeCta /> : undefined}>
      {notice.message}
    </NoticeBanner>
  );
}
