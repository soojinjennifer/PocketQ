import { useId, useState } from "react";
import type { GuardianConsentRequest } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { PanelCard } from "../../shared/ui/card/PanelCard";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { ScreenTitle } from "../../shared/ui/screen-title/ScreenTitle";
import { formatKstDateTime } from "../../shared/lib/format/billingFormat";
import { billingErrorMessage } from "./billingErrors";
import { useGuardianWaiting, useResendReady } from "./useGuardianWaiting";
import { BUTTON_ROW, FLOW_CARD, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";

interface GuardianWaitingCardProps {
  /** 이번 화면에서 보낸 요청(다시 보내기용). 새로고침 뒤에는 없다 — 그때 "다시 보내기"는 정보 입력으로 간다(서버에 재발송 전용 API 없음). */
  lastRequest: GuardianConsentRequest | null;
  onResend: (request: GuardianConsentRequest) => Promise<void>;
  onEdit: () => void;
  /** 보호자가 동의·거절했거나 링크가 만료됐다 → 미리보기 다시 조회. */
  onSettled: () => void;
}

/** 보호자 동의 대기(Figma `489:328`, L1 §4.5 3단계) — 다시 보내기(60초 쿨다운)·정보 수정, 30초 폴링 + 탭 복귀 시 조회. */
export function GuardianWaitingCard({
  lastRequest,
  onResend,
  onEdit,
  onSettled,
}: GuardianWaitingCardProps) {
  const titleId = useId();
  const { current, refresh } = useGuardianWaiting(onSettled);
  const resendReady = useResendReady(current?.resendAvailableAt);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const handleResend = async () => {
    if (!lastRequest) {
      onEdit();
      return;
    }
    setSending(true);
    setMessage(null);
    try {
      await onResend(lastRequest);
      await refresh();
    } catch (error) {
      setMessage(billingErrorMessage(error, "다시 보내지 못했어요."));
    } finally {
      setSending(false);
    }
  };

  const rows = [
    ...(current?.guardianNameMasked
      ? [{ label: "보호자", value: current.guardianNameMasked }]
      : []),
    ...(current?.contactMasked ? [{ label: "보낸 곳", value: current.contactMasked }] : []),
    ...(current?.expiresAt
      ? [{ label: "링크 만료", value: formatKstDateTime(current.expiresAt) }]
      : []),
  ];

  return (
    <PanelCard variant="form" as="section" aria-labelledby={titleId} className={FLOW_CARD}>
      <ScreenTitle
        id={titleId}
        title="보호자 동의를 기다리고 있어요"
        description="보호자가 이메일의 링크에서 동의하면 바로 구독 신청을 이어갈 수 있어요. 링크는 7일 동안 유효해요."
      />
      {rows.length > 0 ? <InfoRows rows={rows} /> : null}
      <InlineAlert message={message} />
      <div className={BUTTON_ROW}>
        <Button
          variant="pill-glass"
          className={PILL_TOUCH}
          disabled={sending || !resendReady}
          onClick={() => void handleResend()}
        >
          다시 보내기
        </Button>
        <Button variant="pill-glass" className={PILL_TOUCH} disabled={sending} onClick={onEdit}>
          정보 수정
        </Button>
      </div>
    </PanelCard>
  );
}
