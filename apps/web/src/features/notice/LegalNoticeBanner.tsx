import { Button } from "../../shared/ui/button/Button";
import { NoticeBanner } from "../../shared/ui/notice-banner/NoticeBanner";
import { PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import type { ActiveLegalNotice } from "./selectActiveNotice";

interface LegalNoticeBannerProps {
  active: ActiveLegalNotice;
}

/**
 * 마이페이지 약관 개정 고지 배너(NOTICE-1B, Figma `595:1500`). 기존 `NoticeBanner` `info` 그대로(새 variant 없음), 닫기 없음(DN-6),
 * 결제 안내 배너보다 위(DN-9). "자세히 보기"는 Figma `Button/Pill` Glass(`35:31`) — 공용 `Button variant="pill-glass"`를 `action`
 * 슬롯에 둔다(`BillingNoticeBanner`의 구독 CTA와 같은 자리). 공용 `Button`은 `<button>`만 그리므로 눌렀을 때 비교 페이지를
 * 새 탭(`noopener,noreferrer`)으로 연다 — 링크 역할의 pill은 결정 필요.
 */
export function LegalNoticeBanner({ active }: LegalNoticeBannerProps) {
  const { notice, phase } = active;
  const openDetails = () => {
    window.open(notice.detailsHref, "_blank", "noopener,noreferrer");
  };
  return (
    <NoticeBanner
      tone="info"
      action={
        <Button variant="pill-glass" className={PILL_TOUCH} onClick={openDetails}>
          자세히 보기 <span className="sr-only">(새 탭)</span>
        </Button>
      }
    >
      {notice.banner[phase]}
    </NoticeBanner>
  );
}
