import { HEADLINE } from "../../shared/ui/page-shell/layoutStyles";
import type { PlanSummaryTone } from "./deriveSettingsRows";

interface PlanSummaryProps {
  /** 현재 플랜 표기(L1 §4.4, `planLabel`). */
  plan: string;
  /** 서버 안내 문구(날짜 포함). 없으면 생략 — 화면은 날짜를 계산하지 않는다(D-15). */
  message: string | null;
  /** 상자 색(`planSummaryTone`): basic 10C/10D/10E, free 10A, ended 10B. */
  tone: PlanSummaryTone;
}

/** 상자 배경 — 설정 Plan Summary 전용 토큰(2026-12-08 오너 결정, `docs/DESIGN_TOKEN_MAP.md`). */
const TONE_STYLE: Record<PlanSummaryTone, string> = {
  basic: "bg-plan-summary-basic",
  free: "bg-plan-summary-free",
  ended: "bg-plan-summary-ended",
};

/**
 * 설정 화면 구독 카드 첫 줄(Figma `Plan Summary` `507:3381`) — 가운데 정렬 상자(`radius 12`, 위아래 12·좌우 8, 줄 간격 2) 안에
 * 플랜 이름 + 서버 안내 문구. 상태별 배경색(`tone`).
 */
export function PlanSummary({ plan, message, tone }: PlanSummaryProps) {
  return (
    <div
      data-tone={tone}
      className={`flex flex-col items-center gap-0.5 rounded-[12px] px-2 py-3 text-center ${TONE_STYLE[tone]}`}
    >
      <p className={HEADLINE}>{plan}</p>
      {message ? (
        <p className="text-label-secondary text-[15px] leading-[20px] break-keep">{message}</p>
      ) : null}
    </div>
  );
}
