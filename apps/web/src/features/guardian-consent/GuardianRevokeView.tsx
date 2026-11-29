import { useId } from "react";
import { formatKstDateTime } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { Modal } from "../../shared/ui/modal/Modal";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { CENTERED_PILL, FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { GuardianResultView } from "./GuardianResultView";
import type { useGuardianRevoke } from "./useGuardianRevoke";

type RevokeFlow = ReturnType<typeof useGuardianRevoke>;

interface GuardianRevokeViewProps {
  flow: RevokeFlow;
}

/** 철회 화면 본문(Figma `490:349`). 철회 전 안내 카드 → (확인 모달) → 철회 완료. */
export function GuardianRevokeView({ flow }: GuardianRevokeViewProps) {
  const titleId = useId();
  const { state } = flow;

  if (state.kind === "invalid") return <GuardianResultView result="invalid" />;

  if (state.kind === "revoked") {
    const response = state.response;
    return (
      <GuardianResultView
        result="revoked"
        extra={
          <>
            {response?.usableUntil ? (
              <InfoRows
                rows={[
                  {
                    label: "이용 가능 기간",
                    value: `${formatKstDateTime(response.usableUntil)}까지`,
                  },
                ]}
              />
            ) : null}
            {response?.provider === "apple" ? (
              <NoticeBox>
                <p>App Store로 결제한 구독이라면 App Store에서 직접 해지해야 다음 결제가 멈춰요.</p>
                <p>iPad 설정 &gt; Apple 계정 &gt; 구독</p>
              </NoticeBox>
            ) : null}
          </>
        }
      />
    );
  }

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title="보호자 동의 철회"
        description="철회하면 학생의 구독이 해지 예약으로 바뀌고, 이미 결제한 기간까지는 이용할 수 있어요."
      />
      <InlineAlert message={state.kind === "error" ? state.message : null} />
      <Button
        variant="pill-glass"
        className={CENTERED_PILL}
        disabled={state.kind === "revoking"}
        onClick={flow.askConfirm}
      >
        동의 철회하기
      </Button>
    </PanelCard>
  );
}

/** 철회 확인 모달(D-6: Figma 없음 — 기존 Modal 2버튼, 되돌릴 수 없는 동작이라 초점은 취소). */
export function GuardianRevokeConfirmModal({ flow }: GuardianRevokeViewProps) {
  if (flow.state.kind !== "confirming") return null;
  return (
    <Modal
      icon="error"
      title="동의를 철회할까요?"
      description="철회하면 다시 동의하기 전까지 학생은 구독을 이어갈 수 없어요."
      actionLabel="철회하기"
      onAction={() => void flow.revoke()}
      cancelLabel="취소"
      onCancel={flow.cancelConfirm}
      initialFocus="cancel"
    />
  );
}
