import { useCallback, useRef, useState } from "react";
import { OVERSEAS_TRANSFER_DOCUMENT_VERSION } from "validation";
import { recordConsents } from "../../shared/api/consents";
import { OVERSEAS_MANAGE_COPY } from "./overseasConsentManageCopy";

function newIdempotencyKey(): string {
  return `overseas-withdraw-${crypto.randomUUID()}`;
}

interface UseWithdrawAiProcessingOptions {
  /** 기록이 끝나면 부른다(상태를 다시 읽는다). 끝날 때까지 기다린 뒤 초점을 옮긴다. */
  onWithdrawn: () => Promise<void>;
}

/**
 * AI 처리(ai_processing) 국외 이전 동의 철회(`POST /api/consents` withdraw — 새 API 없음, 정책 2026-12 P1b).
 * - `requestWithdraw`: 확인 팝업을 연다. `cancel`: 닫는다.
 * - `confirm`: 팝업을 바로 닫고 기록한다(팝업에는 처리 중 표시가 없다 — 카드의 철회 버튼이 `aria-busy`, BILL-8C와 같은 방식).
 *   같은 틱의 연속 호출은 ref로 막는다. 실패 뒤 다시 누르면 같은 멱등 키를 써서 서버에 한 번만 남는다.
 * - 끝나면(성공·실패) 묶음 제목(`headingRef`)으로 초점을 옮긴다 — 성공하면 철회 버튼이 "동의하러 가기" 링크로 바뀌어 초점을 잃기 때문이다.
 */
export function useWithdrawAiProcessing({ onWithdrawn }: UseWithdrawAiProcessingOptions) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const keyRef = useRef<string>(newIdempotencyKey());
  const inFlightRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const requestWithdraw = useCallback(() => {
    if (inFlightRef.current) return;
    setErrorMessage(null);
    setAnnouncement(null);
    setConfirmOpen(true);
  }, []);

  const cancel = useCallback(() => setConfirmOpen(false), []);

  const confirm = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setConfirmOpen(false);
    setBusy(true);
    setErrorMessage(null);
    try {
      await recordConsents(keyRef.current, [
        {
          consentType: "overseas_transfer",
          documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
          action: "withdraw",
          scope: { bundle: "ai_processing" },
        },
      ]);
      keyRef.current = newIdempotencyKey();
      await onWithdrawn();
      setAnnouncement(OVERSEAS_MANAGE_COPY.aiWithdrawn);
    } catch {
      setErrorMessage(OVERSEAS_MANAGE_COPY.aiWithdrawFailed);
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      headingRef.current?.focus();
    }
  }, [onWithdrawn]);

  return { confirmOpen, busy, errorMessage, announcement, headingRef, requestWithdraw, cancel, confirm };
}
