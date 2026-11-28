import { HEADLINE } from "../../shared/ui/page-shell/layoutStyles";

interface PlanSummaryProps {
  /** 현재 플랜 표기(L1 §4.4, `planLabel`). */
  plan: string;
  /** 서버 안내 문구(날짜 포함). 없으면 생략 — 화면은 날짜를 계산하지 않는다(D-15). */
  message: string | null;
}

/** 설정 화면 구독 섹션 첫 줄(Figma `494:491` 요약부) — 플랜 이름 + 서버 안내 문구, 구분선 없음. */
export function PlanSummary({ plan, message }: PlanSummaryProps) {
  return (
    <div className="flex flex-col gap-0.5 py-3">
      <p className={HEADLINE}>{plan}</p>
      {message ? (
        <p className="text-label-secondary text-[15px] leading-[20px] break-keep">{message}</p>
      ) : null}
    </div>
  );
}
