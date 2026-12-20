import { useId } from "react";
import { useNavigate } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { BUTTON_ROW, FLOW_CARD, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { otherProviderCopy } from "./deriveSubscribeView";

export type SubscribeStatusKind =
  | "otherProvider"
  | "alreadySubscribed"
  | "unavailable"
  | "freeAccessActive"
  | "minorUnavailable"
  | "error";

const COPY: Record<Exclude<SubscribeStatusKind, "otherProvider">, { title: string; description: string }> = {
  // 웹 전용 프레임 없음 — iOS 프레임 `491:577`(구 `491:565`) 배치 참고(F-a).
  alreadySubscribed: {
    title: "이미 Basic을 구독하고 있어요",
    description: "지금 바로 문제를 풀 수 있어요.",
  },
  // 결제 닫힘(Q-O1) — 신청 UI를 그리지 않는다.
  unavailable: {
    title: "지금은 구독을 신청할 수 없어요",
    description: "구독 신청이 열리면 마이페이지에서 안내해 드릴게요.",
  },
  // 체험 중 구독(정책 2026-12 §5) — 결제 닫힘과 같은 안내 틀. 문구 확정은 결정 필요(Figma 프레임 없음).
  freeAccessActive: {
    title: "무료 체험이 끝난 뒤 구독할 수 있어요",
    description: "체험 기간에는 카드 등록이나 결제 없이 이용할 수 있어요.",
  },
  // 만 19세 미만 — 보호자 본인확인 절차 전(약관 v1.2 제6조의8 제2항, 2026-12-20). 같은 안내 틀, Figma 프레임 없음(결정 필요).
  minorUnavailable: {
    title: "만 19세 미만은 지금 구독할 수 없어요",
    description: "보호자 본인확인 절차가 준비되면 보호자 동의를 받아 결제할 수 있어요.",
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
  /** otherProvider일 때 서버 미리보기의 다른 결제사 상태(3A W5). */
  otherProvider?: CheckoutPreviewOpen["otherProvider"];
}

/** 구독 신청을 진행할 수 없는 상태 안내(다른 결제사·이미 구독·결제 닫힘·미성년 결제 불가·조회 실패). */
export function SubscribeStatusNotice({ kind, onRetry, otherProvider = null }: SubscribeStatusNoticeProps) {
  const titleId = useId();
  const navigate = useNavigate();
  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      {kind === "otherProvider" ? (
        <OtherProviderBody titleId={titleId} otherProvider={otherProvider} />
      ) : (
        <ScreenTitle id={titleId} title={COPY[kind].title} description={COPY[kind].description} />
      )}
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

/** 9A 본문 — 제목(Title 2) + NoticeBox(`491:563`, bg/canvas). 버튼은 기존 "마이페이지로" 유지(DA7-6). */
function OtherProviderBody({
  titleId,
  otherProvider,
}: {
  titleId: string;
  otherProvider: CheckoutPreviewOpen["otherProvider"];
}) {
  const copy = otherProviderCopy(otherProvider);
  return (
    <>
      <ScreenTitle id={titleId} title={copy.title} />
      <NoticeBox>
        {copy.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </NoticeBox>
    </>
  );
}
