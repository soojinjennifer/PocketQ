import { NoticeBanner, type NoticeBannerTone } from "../../shared/ui/notice-banner/NoticeBanner";
import { useBillingStatus, type BillingNotice } from "./useBillingStatus";

const TONE_BY_KIND: Record<BillingNotice["kind"], NoticeBannerTone> = {
  open_promo: "info",
  trial: "info",
  expired: "warning",
};

/**
 * 무료 운영·체험·무료 이용 종료 안내 배너(L1_BILLING §4.1, Phase 1 — 오너 결정 O3: 마이페이지에만).
 * 문구는 서버(`GET /api/billing/status`)가 만든 그대로 보여준다. 안내할 것이 없거나 조회에 실패하면 아무것도 그리지 않는다.
 * 구독 버튼(체험 종료 → "월 27,000원으로 시작하기")은 Phase 2에서 `action` 슬롯으로 붙인다.
 */
export function BillingNoticeBanner() {
  const { notice } = useBillingStatus();
  if (!notice) return null;
  return <NoticeBanner tone={TONE_BY_KIND[notice.kind]}>{notice.message}</NoticeBanner>;
}
