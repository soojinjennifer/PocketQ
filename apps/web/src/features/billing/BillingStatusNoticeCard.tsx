import { useId } from "react";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { BUTTON_ROW, FLOW_CARD, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";

interface BillingStatusNoticeCardProps {
  /** Title 2 `<h1>` — 카드 이름(`aria-labelledby`). */
  title: string;
  /** 제목 아래 설명(Subheadline secondary). `lines`와 함께 쓰지 않는다. */
  description?: string;
  /** 설명 대신 `NoticeBox` 줄(다른 결제사 안내 9A `491:563`). */
  lines?: readonly string[];
  /** 카드 아래 가운데 pill 버튼 하나. */
  actionLabel: string;
  onAction: () => void;
}

/**
 * 결제를 진행할 수 없는 상태 안내 카드 표시부 — `SubscribeStatusNotice`(구독)에서 추출해 크레딧 충전 안내(`CreditStatusNotice`)와 공유한다
 * (design 사전 검토 2026-12-20). 560 흐름 카드 + 제목(+설명 또는 NoticeBox) + 가운데 pill 버튼. 문구·동작은 호출 측이 정한다.
 */
export function BillingStatusNoticeCard({
  title,
  description,
  lines,
  actionLabel,
  onAction,
}: BillingStatusNoticeCardProps) {
  const titleId = useId();
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      {lines ? (
        <>
          <ScreenTitle id={titleId} title={title} />
          <NoticeBox>
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </NoticeBox>
        </>
      ) : (
        <ScreenTitle id={titleId} title={title} description={description} />
      )}
      <div className={BUTTON_ROW}>
        <Button variant="pill-glass" className={PILL_TOUCH} onClick={onAction}>
          {actionLabel}
        </Button>
      </div>
    </PanelCard>
  );
}
