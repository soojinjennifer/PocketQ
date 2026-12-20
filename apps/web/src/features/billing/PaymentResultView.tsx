import { useId } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../shared/ui/button/Button";
import { Logo } from "../../shared/ui/logo/Logo";
import { Modal } from "../../shared/ui/modal/Modal";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import { formatYmd } from "../../shared/lib/format/billingFormat";

export type PaymentResultViewProps =
  | {
      kind: "processing";
      /** 최대 재확인 횟수를 넘겼다 — 새로고침 안내. */
      exhausted?: boolean;
      /** 비활성 주 버튼 문구 — 누른 버튼 그대로(기본: 카드 등록 복귀 "동의하고 카드 등록·결제하기", 재결제는 "결제 다시 시도"). */
      actionLabel?: string;
    }
  | {
      kind: "success";
      nextBillingDate?: string;
      /**
       * 다른 결제(크레딧 충전 12C — Figma 없음, 7B 틀 임시 사용)의 성공 문구·이동. 넘기지 않으면 Basic 구독 성공 그대로
       * ("Basic 구독이 시작되었어요" → "문제 풀기", 기존 DOM 불변). `description`을 넘기면 `nextBillingDate`는 무시한다.
       */
      title?: string;
      description?: string;
      actionLabel?: string;
      onAction?: () => void;
    }
  | { kind: "failure"; title: string; message: string; actionLabel: string; onAction: () => void };

/**
 * 결제 결과(L1 §4.1 표, Figma `504:2654`(유력, 2026-11-29 재매핑) 처리 중 / `490:384` 성공 / `490:411` 실패).
 * - processing(7A 팝업): 배경 화면 위 X 없는 `PanelDialog`(가운데·로고 76), 설명 영역 한 곳만 `role="status" aria-live="polite"`
 *   (재조회 때 다시 알리지 않는다), 비활성 버튼(D-8). 누를 버튼이 없으므로 포커스는 대화상자 카드에 둔다.
 * - success: 모달 "Basic 구독이 시작되었어요" → "문제 풀기".
 * - failure: 모달 + 서버 실패 문구 → 다시 시도. 아이콘은 기존 error(주황 "!") — Figma는 brand "!"(D-5), 취소 경로 없음(D-9).
 */
export function PaymentResultView(props: PaymentResultViewProps) {
  const navigate = useNavigate();

  if (props.kind === "processing") {
    return <ProcessingDialog exhausted={props.exhausted} actionLabel={props.actionLabel} />;
  }

  if (props.kind === "success") {
    return (
      <Modal
        icon="check"
        title={props.title ?? "Basic 구독이 시작되었어요"}
        description={
          props.description ??
          (props.nextBillingDate
            ? `다음 결제일은 ${formatYmd(props.nextBillingDate)}이에요.`
            : undefined)
        }
        actionLabel={props.actionLabel ?? "문제 풀기"}
        onAction={props.onAction ?? (() => void navigate("/solve/pencilcanvas", { replace: true }))}
      />
    );
  }

  return (
    <Modal
      icon="error"
      title={props.title}
      description={props.message}
      actionLabel={props.actionLabel}
      onAction={props.onAction}
    />
  );
}

/** 결제 처리 중 팝업(Figma BILL-7A `504:2654` `Processing Card`) — 로고 76 → Title 2 → 설명 → 비활성 `Button/Login`. */
function ProcessingDialog({
  exhausted,
  actionLabel = "동의하고 카드 등록·결제하기",
}: {
  exhausted?: boolean;
  actionLabel?: string;
}) {
  const descriptionId = useId();
  return (
    <PanelDialog
      title="결제를 확인하고 있어요"
      describedBy={descriptionId}
      align="center"
      media={<Logo size="large" />}
    >
      <div role="status" aria-live="polite">
        <p id={descriptionId} className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
          {exhausted
            ? "확인이 늦어지고 있어요. 잠시 후 이 화면을 새로고침해 주세요. 결제는 한 번만 진행돼요."
            : "화면을 닫지 말고 잠시만 기다려 주세요."}
        </p>
      </div>
      <Button variant="primary" disabled>
        {actionLabel}
      </Button>
    </PanelDialog>
  );
}
