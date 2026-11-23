import { useId } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { BUTTON_ROW, FLOW_CARD, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";

export type SubscribeStatusKind = "otherProvider" | "alreadySubscribed" | "unavailable" | "error";

const COPY: Record<SubscribeStatusKind, { title: string; description: string }> = {
  // L1 §4.4 "이미 다른 결제사로 구독 중이면 구독 신청 버튼 대신 안내"(Figma `491:541`).
  otherProvider: {
    title: "App Store에서 결제한 구독이 이용 중이에요",
    description: "구독 관리와 해지는 iPad 설정 > Apple 계정 > 구독에서 할 수 있어요.",
  },
  // 웹 전용 프레임 없음 — iOS 프레임 `491:565` 배치 참고(F-a).
  alreadySubscribed: {
    title: "이미 Basic을 구독하고 있어요",
    description: "지금 바로 문제를 풀 수 있어요.",
  },
  // 결제 닫힘(Q-O1) — 신청 UI를 그리지 않는다.
  unavailable: {
    title: "지금은 구독을 신청할 수 없어요",
    description: "구독 신청이 열리면 마이페이지에서 안내해 드릴게요.",
  },
  error: {
    title: "구독 정보를 불러오지 못했어요",
    description: "인터넷 연결을 확인하고 다시 시도해 주세요.",
  },
};

interface SubscribeStatusNoticeProps {
  kind: SubscribeStatusKind;
  /** error일 때 다시 불러오기. */
  onRetry?: () => void;
}

/** 구독 신청을 진행할 수 없는 상태 안내(다른 결제사·이미 구독·결제 닫힘·조회 실패). */
export function SubscribeStatusNotice({ kind, onRetry }: SubscribeStatusNoticeProps) {
  const titleId = useId();
  const navigate = useNavigate();
  const copy = COPY[kind];
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle id={titleId} title={copy.title} description={copy.description} />
      <div className={BUTTON_ROW}>
        {kind === "error" && onRetry ? (
          <Button variant="pill-glass" className={PILL_TOUCH} onClick={onRetry}>
            다시 불러오기
          </Button>
        ) : (
          <Button
            variant="pill-glass"
            className={PILL_TOUCH}
            onClick={() => void navigate("/mypage")}
          >
            마이페이지로
          </Button>
        )}
      </div>
    </PanelCard>
  );
}
