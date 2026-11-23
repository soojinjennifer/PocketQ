import type { ReactNode } from "react";

export type NoticeBannerTone = "info" | "warning";

interface NoticeBannerProps {
  /** `info`: 안내(브랜드 옅은 배경), `warning`: 주의(흰 카드 + 주황 테두리). */
  tone: NoticeBannerTone;
  children: ReactNode;
  /** 오른쪽 버튼 등 동작 슬롯(선택). Phase 2 구독 CTA는 `Button variant="pill-primary"`를 넘긴다. */
  action?: ReactNode;
}

/**
 * Figma `487:18` Billing/Notice Banner 초안(`488:4` 배치). `docs/COMPONENT_MAP.md` NoticeBanner 참고.
 * 아이콘(20px 원, 글자 "i"/"!") + 본문 15/20 Semibold, 14px 모서리, 16/12 여백(자연 높이 12+20+12 = 44px), 간격 10px.
 * 사용처는 tone/children/action만 넘긴다.
 */
const TONE_STYLES: Record<NoticeBannerTone, string> = {
  info: "bg-fill-tint-brand",
  warning: "bg-bg-elevated border border-accent-orange",
};

const ICON_STYLES: Record<NoticeBannerTone, string> = {
  info: "bg-brand text-bg-elevated",
  warning: "bg-accent-orange text-label-primary",
};

export function NoticeBanner({ tone, children, action }: NoticeBannerProps) {
  return (
    <div
      role="status"
      className={`${TONE_STYLES[tone]} flex flex-wrap items-center gap-2.5 rounded-[14px] px-4 py-3`}
    >
      <span
        aria-hidden="true"
        className={`${ICON_STYLES[tone]} flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] leading-[16px] font-[590]`}
      >
        {tone === "warning" ? "!" : "i"}
      </span>
      <p className="text-label-primary min-w-0 flex-1 text-[15px] leading-[20px] font-[590] break-keep">{children}</p>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
