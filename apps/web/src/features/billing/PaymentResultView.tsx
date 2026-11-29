import { useNavigate } from "react-router";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { LoadingMark } from "../../shared/ui/loading-mark/LoadingMark";
import { Modal } from "../../shared/ui/modal/Modal";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { formatYmd } from "../../shared/lib/format/billingFormat";
import { FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";

export type PaymentResultViewProps =
  | {
      kind: "processing";
      /** 최대 재확인 횟수를 넘겼다 — 새로고침 안내. */
      exhausted?: boolean;
    }
  | { kind: "success"; nextBillingDate?: string }
  | { kind: "failure"; title: string; message: string; actionLabel: string; onAction: () => void };

/**
 * 결제 결과(L1 §4.1 표, Figma `504:2654`(유력, 2026-11-29 재매핑) 처리 중 / `490:384` 성공 / `490:411` 실패).
 * - processing: 카드 루트 한 곳만 `role="status" aria-live="polite"`(재조회 때 다시 알리지 않는다), 비활성 버튼(D-8).
 * - success: 모달 "Basic 구독이 시작되었어요" → "문제 풀기".
 * - failure: 모달 + 서버 실패 문구 → 다시 시도. 아이콘은 기존 error(주황 "!") — Figma는 brand "!"(D-5), 취소 경로 없음(D-9).
 */
export function PaymentResultView(props: PaymentResultViewProps) {
  const navigate = useNavigate();

  if (props.kind === "processing") {
    return (
      <PanelCard
        variant="form"
        className={`${FLOW_CARD} items-center text-center`}
        role="status"
        aria-live="polite"
      >
        <LoadingMark size={115} announce={false} />
        <ScreenTitle
          align="center"
          title="결제를 확인하고 있어요"
          description={
            props.exhausted
              ? "확인이 늦어지고 있어요. 잠시 후 이 화면을 새로고침해 주세요. 결제는 한 번만 진행돼요."
              : "화면을 닫지 말고 잠시만 기다려 주세요."
          }
        />
        <Button variant="primary" disabled>
          동의하고 카드 등록·결제하기
        </Button>
      </PanelCard>
    );
  }

  if (props.kind === "success") {
    return (
      <Modal
        icon="check"
        title="Basic 구독이 시작되었어요"
        description={
          props.nextBillingDate
            ? `다음 결제일은 ${formatYmd(props.nextBillingDate)}이에요.`
            : undefined
        }
        actionLabel="문제 풀기"
        onAction={() => void navigate("/solve/pencilcanvas", { replace: true })}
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
