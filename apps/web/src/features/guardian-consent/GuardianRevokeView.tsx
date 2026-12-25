import { useId } from "react";
import type { GuardianRevokeResponse } from "shared-types";
import { formatKstDateTime, formatKstMonthDayTime } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { Modal } from "../../shared/ui/modal/Modal";
import { InfoRows, type InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { CENTERED_PILL, FLOW_CARD } from "../../shared/ui/page-shell/layoutStyles";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { CREDIT_CONSENT_COPY, REVOKE_HERE_BUTTON_LABEL } from "./guardianConsentCopy";
import { GuardianResultView } from "./GuardianResultView";
import type { useGuardianRevoke } from "./useGuardianRevoke";

export type GuardianRevokeFlow = ReturnType<typeof useGuardianRevoke>;

interface GuardianRevokeViewProps {
  flow: GuardianRevokeFlow;
  /** 충전 1건 동의의 철회 — 문구만 다르다(구독·이용 기간 안내 없음). */
  credit?: boolean;
}

interface GuardianRevokedResultProps {
  /**
   * 철회 응답(또는 동의 링크 조회로 연 철회 상태의 `revokedAt`만). 이미 철회(409)면 null — 행 없이 제목·설명만.
   */
  response: Partial<Pick<GuardianRevokeResponse, "scope" | "creditOrderPaid" | "provider" | "usableUntil" | "revokedAt">> | null;
  credit?: boolean;
  /** 철회 동작 뒤 결과로 바뀌었으면 제목으로 초점(조회로 연 철회 상태는 false). */
  focusOnMount?: boolean;
}

function creditRevokedCopy(paid: boolean | undefined): string {
  if (paid === undefined) return CREDIT_CONSENT_COPY.revoked;
  return paid ? CREDIT_CONSENT_COPY.revokedAfterPayment : CREDIT_CONSENT_COPY.revokedBeforePayment;
}

/**
 * 철회 완료 결과(Figma BILL-6D `490:349`) — 철회 링크 화면과 동의 화면(6B 안 철회) 공용. InfoRow 이용 가능 기간
 * "M월 D일 HH:MM까지"(KST 자정이면 "M월 D일 자정까지", 앱 관례 DA7-1 — Figma 6D도 "1월 29일 자정까지", Q-20 반영 2026-12-09)·철회 일시
 * "YYYY년 M월 D일 HH:MM", 서버 값이 문자열일 때만. Apple 결제면 App Store 해지 안내.
 */
export function GuardianRevokedResult({ response, credit = false, focusOnMount = false }: GuardianRevokedResultProps) {
  const isCredit = credit || response?.scope === "credit_packs";
  const usableUntil = typeof response?.usableUntil === "string" ? response.usableUntil : null;
  const revokedAt = typeof response?.revokedAt === "string" ? response.revokedAt : null;
  const rows: InfoRowItem[] = [
    ...(usableUntil ? [{ label: "이용 가능 기간", value: `${formatKstMonthDayTime(usableUntil)}까지` }] : []),
    ...(revokedAt ? [{ label: "철회 일시", value: formatKstDateTime(revokedAt) }] : []),
  ];
  return (
    <GuardianResultView
      result="revoked"
      paragraphs={isCredit ? [creditRevokedCopy(response?.creditOrderPaid)] : undefined}
      focusOnMount={focusOnMount}
      extra={
        <>
          {rows.length > 0 ? <InfoRows rows={rows} /> : null}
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

/** 철회 화면 본문(Figma `490:349`). 철회 전 안내 카드 → (확인 모달) → 철회 완료. */
export function GuardianRevokeView({ flow, credit = false }: GuardianRevokeViewProps) {
  const titleId = useId();
  const { state } = flow;

  if (state.kind === "invalid") return <GuardianResultView result="invalid" focusOnMount />;

  if (state.kind === "revoked") return <GuardianRevokedResult response={state.response} credit={credit} focusOnMount />;

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title="보호자 동의 철회"
        description={
          credit ? CREDIT_CONSENT_COPY.revokeIntro : "철회하면 학생의 구독이 해지 예약으로 바뀌고, 이미 결제한 기간까지는 이용할 수 있어요."
        }
      />
      <InlineAlert message={state.kind === "error" ? state.message : null} />
      <Button
        variant="pill-glass"
        className={CENTERED_PILL}
        disabled={state.kind === "revoking"}
        onClick={flow.askConfirm}
      >
        {REVOKE_HERE_BUTTON_LABEL}
      </Button>
    </PanelCard>
  );
}

/** 철회 확인 모달(D-6: Figma 없음 — 기존 Modal 2버튼, 되돌릴 수 없는 동작이라 초점은 취소). */
export function GuardianRevokeConfirmModal({ flow, credit = false }: GuardianRevokeViewProps) {
  if (flow.state.kind !== "confirming") return null;
  return (
    <Modal
      icon="error"
      title="동의를 철회할까요?"
      description={credit ? CREDIT_CONSENT_COPY.revokeConfirm : "철회하면 다시 동의하기 전까지 학생은 구독을 이어갈 수 없어요."}
      actionLabel="철회하기"
      onAction={() => void flow.revoke()}
      cancelLabel="취소"
      onCancel={flow.cancelConfirm}
      initialFocus="cancel"
    />
  );
}
