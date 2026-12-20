import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router";
import type { CheckoutPreviewOpen } from "shared-types";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { AgeDeclarationDialog } from "./AgeDeclarationDialog";
import { useCheckoutPreview } from "./useCheckoutPreview";

/** 결제 미리보기를 기다리는 최대 시간(N-4). 넘으면 CTA 없는 닫힘 형태로 띄운다. */
export const SUBSCRIPTION_PREVIEW_WAIT_MS = 3000;

const SUBTITLE = "Basic으로 학습을 이어가세요.";
const FOOTER_NOTICE =
  "지금까지의 풀이 기록은 계속 볼 수 있어요. 새 AI 풀이와 후속 질문은 구독 후 이용할 수 있어요.";
/** 만 19세 미만 결제 불가(보호자 본인확인 전) 때 하단 안내에 덧붙이는 이유 — 구독 신청 화면 안내(`SubscribeStatusNotice` minorUnavailable)와 같은 뜻. */
const MINOR_UNAVAILABLE_NOTICE = "만 19세 미만은 보호자 본인확인 절차가 준비되면 보호자 동의를 받아 결제할 수 있어요.";

/** 한 번 정해진 형태는 바꾸지 않는다 — 3초 뒤 늦게 도착한 미리보기로 카드가 갑자기 커지지 않게 한다. */
type SettledView =
  | {
      kind: "open";
      plan: CheckoutPreviewOpen["plan"];
      /** 연령 미신고(`blocker === "age_declaration_required"`)면 CTA가 이동 대신 연령 확인 팝업을 연다. */
      needsAge: boolean;
    }
  | { kind: "closed"; minorUnavailable: boolean };

type ModalStep = "paywall" | "age";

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
 *   연령 미신고(`blocker === "age_declaration_required"`)면 이동하지 않고 같은 자리에 연령 확인 팝업(`AgeDeclarationDialog`,
 *   Figma `517:1208`)을 띄운다. 저장 뒤 이동은 그 팝업이 한다. 그 밖의 blocker(보호자·이미 구독 등)는 바로 이동한다.
 * - 결제 닫힘·미리보기 오류·약 3초 안에 응답 없음·만 19세 미만 결제 불가(`guardian_verification_unavailable`):
 *   CTA·InfoRows 없이 X로만 닫는다.
 * - 미리보기를 기다리는 동안(최대 `SUBSCRIPTION_PREVIEW_WAIT_MS`)은 아무것도 그리지 않는다.
 *
 * 접근성은 `PanelDialog`(dialog·aria-modal·제목 연결, 처음 포커스 X, Escape 닫기, 배경 클릭 무시)를 따른다.
 * 단계가 바뀌면 `key`로 다시 마운트해 포커스를 새 팝업의 X로 옮긴다. 연령 단계의 X·Escape도 `onDismiss`(팝업 전체 닫기)다.
 */
export function SubscriptionRequiredModal({ onDismiss }: SubscriptionRequiredModalProps) {
  const navigate = useNavigate();
  const { state } = useCheckoutPreview();
  const [settled, setSettled] = useState<SettledView | null>(null);
  const [step, setStep] = useState<ModalStep>("paywall");
  const subtitleId = useId();

  // 미리보기가 기다리는 시간 안에 도착하면 그 결과로 형태를 정한다(렌더 중 state 조정 패턴).
  if (settled === null && state.kind !== "loading") {
    setSettled(
      // 만 19세 미만 결제 불가(보호자 본인확인 전, 2026-12-20)는 결제 닫힘과 같은 CTA 없는 형태 — 신청 화면으로 보내지 않는다.
      state.kind === "ready" && state.preview.available && state.preview.blocker !== "guardian_verification_unavailable"
        ? {
            kind: "open",
            plan: state.preview.plan,
            needsAge: state.preview.blocker === "age_declaration_required",
          }
        : {
            kind: "closed",
            minorUnavailable: state.kind === "ready" && state.preview.available && state.preview.blocker === "guardian_verification_unavailable",
          },
    );
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettled((prev) => prev ?? { kind: "closed", minorUnavailable: false });
    }, SUBSCRIPTION_PREVIEW_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (settled === null) return null;

  if (step === "age") return <AgeDeclarationDialog key="age" onDismiss={onDismiss} />;

  const handleStart = () => {
    if (settled.kind === "open" && settled.needsAge) setStep("age");
    else void navigate("/billing/subscribe");
  };

  return (
    <PanelDialog key="paywall" title="Basic 구독이 필요해요" describedBy={subtitleId} onClose={onDismiss}>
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
      {settled.kind === "closed" && settled.minorUnavailable ? (
        <p className={`${FOOTNOTE} break-keep`}>{MINOR_UNAVAILABLE_NOTICE}</p>
      ) : null}
      {settled.kind === "open" ? (
        <Button variant="primary" onClick={handleStart}>
          월 {formatWon(settled.plan.amount)}원으로 시작하기
        </Button>
      ) : null}
    </PanelDialog>
  );
}
