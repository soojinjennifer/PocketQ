import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { FOCUS_RING } from "../../shared/ui/focus/focusRing";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { FLOW_CARD, FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { useCheckoutPreview } from "./useCheckoutPreview";

/** 결제 미리보기를 기다리는 최대 시간(N-4). 넘으면 CTA 없는 닫힘 형태로 띄운다. */
export const SUBSCRIPTION_PREVIEW_WAIT_MS = 3000;

const SUBTITLE = "Basic으로 학습을 이어가세요.";
const FOOTER_NOTICE =
  "지금까지의 풀이 기록은 계속 볼 수 있어요. 새 AI 풀이와 후속 질문은 구독 후 이용할 수 있어요.";

/** 한 번 정해진 형태는 바꾸지 않는다 — 3초 뒤 늦게 도착한 미리보기로 카드가 갑자기 커지지 않게 한다. */
type SettledView = { kind: "open"; plan: CheckoutPreviewOpen["plan"] } | { kind: "closed" };

interface SubscriptionRequiredModalProps {
  /** X(닫기)·Escape. 호출 측이 해당 요청의 오류 상태를 정리한다. */
  onDismiss: () => void;
}

/**
 * 풀이 화면 AI 요청이 402(`subscription_required`)로 막혔을 때의 결제 유도 팝업(Figma BILL-2 `501:7693` 카드 `501:7694`,
 * 결제 닫힘 `519:897`). 부제는 Figma 고정 문구다(서버 message 미사용).
 *
 * - 결제 열림(`GET /api/billing/checkout-preview`가 `available: true`): InfoRows 3행 + "월 {금액}원으로 시작하기" →
 *   `/billing/subscribe`(오류 상태를 지우지 않고 이동한다 — 지우면 `/solve/landscape` 가드가 먼저 `/camera`로 보낸다).
 * - 결제 닫힘·미리보기 오류·약 3초 안에 응답 없음: CTA·InfoRows 없이 X로만 닫는다.
 * - 미리보기를 기다리는 동안(최대 `SUBSCRIPTION_PREVIEW_WAIT_MS`)은 아무것도 그리지 않는다.
 *
 * 접근성: `role="dialog"` + `aria-modal` + 제목 `aria-labelledby`, 처음 포커스는 X(덜 파괴적인 쪽), Escape로 닫는다.
 * 배경 클릭으로는 닫지 않는다. 배경 `inert`는 별도 과제(N-5).
 */
export function SubscriptionRequiredModal({ onDismiss }: SubscriptionRequiredModalProps) {
  const navigate = useNavigate();
  const { state } = useCheckoutPreview();
  const [settled, setSettled] = useState<SettledView | null>(null);
  const titleId = useId();
  const subtitleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // 미리보기가 기다리는 시간 안에 도착하면 그 결과로 형태를 정한다(렌더 중 state 조정 패턴).
  if (settled === null && state.kind !== "loading") {
    setSettled(
      state.kind === "ready" && state.preview.available
        ? { kind: "open", plan: state.preview.plan }
        : { kind: "closed" },
    );
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettled((prev) => prev ?? { kind: "closed" });
    }, SUBSCRIPTION_PREVIEW_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const isVisible = settled !== null;

  useEffect(() => {
    if (isVisible) closeButtonRef.current?.focus();
  }, [isVisible]);

  useEffect(() => {
    if (!isVisible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isVisible, onDismiss]);

  if (settled === null) return null;

  return (
    // 화면 전체 오버레이는 `inset-0` 대신 `h-dvh`(frontend.md §3-6) — `Modal`과 같은 오버레이 패턴.
    <div className="fixed inset-x-0 top-0 z-50 flex h-dvh items-center justify-center bg-black/40 px-4">
      <PanelCard
        variant="form"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitleId}
        className={`${FLOW_CARD} max-h-[calc(100dvh-2rem)] overflow-y-auto`}
      >
        <div className="flex items-center gap-2">
          <h2 id={titleId} className="text-label-primary flex-1 text-[22px] leading-[28px] font-bold break-keep">
            Basic 구독이 필요해요
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="닫기"
            onClick={onDismiss}
            className={`text-icon-default flex size-11 shrink-0 items-center justify-center ${FOCUS_RING}`}
          >
            <span aria-hidden="true" className="text-[15px] leading-[20px] font-[590]">
              ✕
            </span>
          </button>
        </div>
        <p id={subtitleId} className="text-label-secondary text-[17px] leading-[22px] break-keep">
          {SUBTITLE}
        </p>
        {/* Figma 501:7694 순서: 부제 → InfoRows → 하단 안내 → CTA(맨 아래). 닫힘(519:898)은 부제 → 하단 안내. */}
        {settled.kind === "open" ? (
          <InfoRows
            rows={[
              { label: "플랜", value: settled.plan.name },
              { label: "요금", value: `월 ${formatWon(settled.plan.amount)}원` },
              { label: "결제 방식", value: "매월 자동결제" },
            ]}
          />
        ) : null}
        <p className={`${FOOTNOTE} break-keep`}>{FOOTER_NOTICE}</p>
        {settled.kind === "open" ? (
          <Button variant="primary" onClick={() => void navigate("/billing/subscribe")}>
            월 {formatWon(settled.plan.amount)}원으로 시작하기
          </Button>
        ) : null}
      </PanelCard>
    </div>
  );
}
