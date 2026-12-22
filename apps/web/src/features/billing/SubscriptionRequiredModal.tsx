import { useEffect, useId, useState } from "react";
import { useNavigate } from "react-router";
import { formatWon } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { FOOTNOTE } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { AgeDeclarationDialog } from "./AgeDeclarationDialog";
import { CreditsExhaustedDialog } from "./CreditsExhaustedDialog";
import { PlanChoiceDialog } from "./PlanChoiceDialog";
import { creditChargePath } from "./credits/creditChargeReturn";
import { useCreditCheckoutPreview } from "./credits/useCreditCheckoutPreview";
import { derivePaywallView, type PaywallView } from "./derivePaywallView";
import { useCheckoutPreview } from "./useCheckoutPreview";

/** 결제·크레딧 미리보기를 기다리는 최대 시간(N-4). 넘으면 그때까지 모르는 쪽은 닫힘·모름으로 보고 띄운다. */
export const SUBSCRIPTION_PREVIEW_WAIT_MS = 3000;

const SUBTITLE = "Basic으로 학습을 이어가세요.";
const FOOTER_NOTICE =
  "지금까지의 풀이 기록은 계속 볼 수 있어요. 새 AI 풀이와 후속 질문은 구독 후 이용할 수 있어요.";
/** 만 19세 미만 결제 불가(보호자 본인확인 전) 때 하단 안내에 덧붙이는 이유 — 구독 신청 화면 안내(`SubscribeStatusNotice` minorUnavailable)와 같은 뜻. */
const MINOR_UNAVAILABLE_NOTICE = "만 19세 미만은 보호자 본인확인 절차가 준비되면 보호자 동의를 받아 결제할 수 있어요.";

type ModalStep = "paywall" | "age";

interface SubscriptionRequiredModalProps {
  /** X(닫기)·Escape. 호출 측이 해당 요청의 오류 상태를 정리한다. */
  onDismiss: () => void;
  /** 402 `details.reason === "credits_exhausted"`(크레딧 부족) — 크레딧 부족 팝업(BILL-12D)으로 띄운다. 기본 false. */
  creditsExhausted?: boolean;
}

/** 크레딧 충전(12B)에서 돌아올 곳. 가로 풀이 화면에서 와도 새 문제 입력(`/solve/pencilcanvas`)으로 돌아온다. */
const CREDIT_CHARGE_PATH = creditChargePath("/solve/pencilcanvas");

/**
 * 풀이 화면 AI 요청이 402(`subscription_required`)로 막혔을 때의 결제 유도 팝업 컨테이너. 구독 미리보기
 * (`GET /api/billing/checkout-preview`)와 크레딧 미리보기(`GET /api/billing/credits/checkout-preview`)를 함께 불러
 * `derivePaywallView`로 형태를 한 번만 정한다(최대 `SUBSCRIPTION_PREVIEW_WAIT_MS` 기다림, 그 뒤 늦게 온 응답으로 바꾸지 않는다).
 *
 * - 크레딧 부족(`creditsExhausted`) → `CreditsExhaustedDialog`(BILL-12D `617:1813`/12D-b `617:1837`).
 * - 그 밖의 이유 + 크레딧 충전 열림 → `PlanChoiceDialog`(BILL-12A `617:1773`/12A-b `617:1795`).
 * - 그 밖 → 기존 BILL-2(`501:7693` 카드 `501:7694`, 결제 닫힘 `519:897`) DOM 그대로. 부제는 Figma 고정 문구(서버 message 미사용).
 *   결제 열림: InfoRows 3행 + "월 {금액}원으로 시작하기". 결제 닫힘·미리보기 오류·시간 초과·만 19세 미만 결제 불가
 *   (`guardian_verification_unavailable`): CTA·InfoRows 없이 X로만 닫는다.
 *
 * Basic 시작은 어느 형태든 같다 — `/billing/subscribe`로 이동(오류 상태를 지우지 않는다 — 지우면 `/solve/landscape` 가드가 먼저
 * `/camera`로 보낸다). 연령 미신고(`blocker === "age_declaration_required"`)면 이동하지 않고 같은 자리에 연령 확인 팝업
 * (`AgeDeclarationDialog`, Figma `517:1208`)을 띄운다. 충전하기는 `/billing/credits?returnTo=/solve/pencilcanvas`로 이동한다 —
 * 풀이 화면을 떠나면 문제 입력 Provider가 언마운트돼 돌아왔을 때 새 입력이다(D-C4).
 * 미리보기를 기다리는 동안은 아무것도 그리지 않는다.
 *
 * 접근성은 `PanelDialog`(dialog·aria-modal·제목 연결, 처음 포커스 X, Escape 닫기, 배경 클릭 무시)를 따른다.
 * 단계가 바뀌면 `key`로 다시 마운트해 포커스를 새 팝업의 X로 옮긴다. 연령 단계의 X·Escape도 `onDismiss`(팝업 전체 닫기)다.
 */
export function SubscriptionRequiredModal({ onDismiss, creditsExhausted = false }: SubscriptionRequiredModalProps) {
  const navigate = useNavigate();
  const { state: subscription } = useCheckoutPreview();
  const { state: credit } = useCreditCheckoutPreview();
  const [settled, setSettled] = useState<PaywallView | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [step, setStep] = useState<ModalStep>("paywall");
  const subtitleId = useId();

  // 두 미리보기가 모두 도착하거나 기다리는 시간이 지나면 그때의 값으로 형태를 정한다(렌더 중 state 조정 패턴).
  // 시간이 지나도 `loading`인 쪽은 모르는 값으로 본다.
  if (settled === null && (timedOut || (subscription.kind !== "loading" && credit.kind !== "loading"))) {
    setSettled(derivePaywallView({ creditsExhausted, subscription, credit }));
  }

  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), SUBSCRIPTION_PREVIEW_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);

  if (settled === null) return null;

  if (step === "age") return <AgeDeclarationDialog key="age" onDismiss={onDismiss} />;

  const handleStart = () => {
    if (settled.basic?.needsAge) setStep("age");
    else void navigate("/billing/subscribe");
  };
  const handleCharge = () => {
    void navigate(CREDIT_CHARGE_PATH);
  };

  if (settled.kind === "plan-choice") {
    return (
      <PlanChoiceDialog
        key="paywall"
        basic={settled.basic}
        credit={settled.credit}
        onStartBasic={handleStart}
        onCharge={handleCharge}
        onDismiss={onDismiss}
      />
    );
  }

  if (settled.kind === "credits-exhausted") {
    return (
      <CreditsExhaustedDialog
        key="paywall"
        balance={settled.balance}
        creditsPerProblem={settled.creditsPerProblem}
        canCharge={settled.canCharge}
        showBasic={settled.basic !== null}
        onCharge={handleCharge}
        onStartBasic={handleStart}
        onDismiss={onDismiss}
      />
    );
  }

  const basic = settled.basic;
  return (
    <PanelDialog key="paywall" title="Basic 구독이 필요해요" describedBy={subtitleId} onClose={onDismiss}>
      <p id={subtitleId} className="text-label-secondary text-[17px] leading-[22px] break-keep">
        {SUBTITLE}
      </p>
      {/* Figma 501:7694 순서: 부제 → InfoRows → 하단 안내 → CTA(맨 아래). 닫힘(519:898)은 부제 → 하단 안내. */}
      {basic ? (
        <InfoRows
          rows={[
            { label: "플랜", value: basic.plan.name },
            { label: "요금", value: `월 ${formatWon(basic.plan.amount)}원` },
            { label: "결제 방식", value: "매월 자동결제" },
          ]}
        />
      ) : null}
      <p className={`${FOOTNOTE} break-keep`}>{FOOTER_NOTICE}</p>
      {settled.minorUnavailable ? (
        <p className={`${FOOTNOTE} break-keep`}>{MINOR_UNAVAILABLE_NOTICE}</p>
      ) : null}
      {basic ? (
        <Button variant="primary" onClick={handleStart}>
          월 {formatWon(basic.plan.amount)}원으로 시작하기
        </Button>
      ) : null}
    </PanelDialog>
  );
}
