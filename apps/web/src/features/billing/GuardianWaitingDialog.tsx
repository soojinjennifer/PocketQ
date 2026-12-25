import { useId, useRef, useState } from "react";
import type { GuardianConsentCurrentResponse, GuardianConsentRequest } from "shared-types";
import { Button } from "../../shared/ui/button/Button";
import { InfoRows } from "../../shared/ui/info-row/InfoRows";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { SCREEN_DESCRIPTION_STYLE } from "../../shared/ui/screen-title/ScreenTitle";
import { BUTTON_ROW } from "../../shared/ui/page-shell/layoutStyles";
import { billingErrorMessage } from "./billingErrors";
import { guardianWaitingRows } from "./guardianWaitingRows";
import { useGuardianWaiting, useResendReady } from "./useGuardianWaiting";

interface GuardianWaitingDialogProps {
  /** 이번 화면에서 보낸 요청(다시 보내기용). 새로고침 뒤에는 없다 — 그때 "다시 보내기"는 정보 입력으로 간다(서버에 재발송 전용 API 없음). */
  lastRequest: GuardianConsentRequest | null;
  onResend: (request: GuardianConsentRequest) => Promise<void>;
  onEdit: () => void;
  /** 보호자가 동의·거절했거나 링크가 만료됐다 → 미리보기 다시 조회. */
  onSettled: () => void;
  /** 설명 문단. 기본은 구독 신청(5B), 충전은 `CREDIT_GUARDIAN_COPY.waiting`. */
  description?: string;
  /** 상태 조회. 기본은 구독 동의 — 충전은 충전 동의 조회(모듈 함수처럼 바뀌지 않는 값). */
  fetchCurrent?: () => Promise<GuardianConsentCurrentResponse>;
}

const SUBSCRIPTION_WAITING_DESCRIPTION =
  "보호자가 이메일의 링크에서 동의하면 바로 구독 신청을 이어갈 수 있어요. 링크는 7일 동안 유효해요.";

/** 두 버튼을 같은 폭으로 한 줄에(Figma `Button/Login` 2개 가운데, 정확한 201px은 옮기지 않는다). */
const DIALOG_ACTION = "flex-1";

/**
 * 보호자 동의 대기 팝업(Figma BILL-5B `507:3128`, L1 §4.5 3단계) — 보호자 정보 입력(5A) 화면 위에 뜬다. X·Escape 없음:
 * 나갈 길은 항상 활성인 "정보 수정"(Q-21). 다시 보내기(60초 쿨다운)·30초 폴링 + 탭 복귀 시 조회는 그대로.
 * "다시 보내기"는 첫 조회 전에는 쿨다운을 모르므로 비활성 — 첫 포커스가 곧 비활성이 될 버튼에 가지 않는다.
 */
export function GuardianWaitingDialog({
  lastRequest,
  onResend,
  onEdit,
  onSettled,
  description = SUBSCRIPTION_WAITING_DESCRIPTION,
  fetchCurrent,
}: GuardianWaitingDialogProps) {
  const descriptionId = useId();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const { current, refresh } = useGuardianWaiting(onSettled, fetchCurrent);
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
      // 보내는 동안 두 버튼이 비활성이라 포커스가 팝업 밖(body)으로 빠졌거나(Chromium)
      // 비활성 버튼에 남았다면(WebKit 일부) "정보 수정"으로 되돌린다.
      const active = document.activeElement;
      if (active === null || active === document.body || (active instanceof HTMLButtonElement && active.disabled)) {
        window.setTimeout(() => editButtonRef.current?.focus(), 0);
      }
    }
  };

  const rows = guardianWaitingRows(current);

  return (
    <PanelDialog title="보호자 동의를 기다리고 있어요" describedBy={descriptionId}>
      <p id={descriptionId} className={`${SCREEN_DESCRIPTION_STYLE} break-keep`}>
        {description}
      </p>
      {rows.length > 0 ? <InfoRows rows={rows} /> : null}
      <InlineAlert message={message} />
      <div className={BUTTON_ROW}>
        <Button
          variant="primary"
          className={DIALOG_ACTION}
          disabled={sending || current === null || !resendReady}
          onClick={() => void handleResend()}
        >
          다시 보내기
        </Button>
        <Button
          ref={editButtonRef}
          variant="primary"
          className={DIALOG_ACTION}
          disabled={sending}
          onClick={onEdit}
        >
          정보 수정
        </Button>
      </div>
    </PanelDialog>
  );
}
