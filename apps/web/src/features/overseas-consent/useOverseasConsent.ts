import { useCallback, useRef, useState } from "react";
import { OVERSEAS_TRANSFER_DOCUMENT_VERSION, OVERSEAS_TRANSFER_BUNDLES, type OverseasTransferBundle } from "validation";
import { recordConsents } from "../../shared/api/consents";
import { OVERSEAS_CONSENT_COPY } from "./overseasConsentCopy";

export type OverseasConsentSelection = Record<OverseasTransferBundle, boolean>;

/** 미리 체크하지 않는다. */
export const EMPTY_OVERSEAS_SELECTION: OverseasConsentSelection = { storage: false, ai_processing: false };

function newIdempotencyKey(): string {
  return `overseas-${crypto.randomUUID()}`;
}

/**
 * 기존 회원 국외 이전 동의 로직. 고른 묶음만 `agree`로 기록한다(고르지 않은 묶음은 기록하지 않는다). 하나도 고르지 않으면 저장하지 않는다.
 * 같은 선택으로 다시 저장(네트워크 오류 뒤)하면 같은 멱등 키를 써서 서버에 한 번만 남는다. 선택을 바꾸면 새 키를 쓴다.
 * 아무것도 막지 않는다 — 동의 여부에 따른 이용 제한은 아직 없다(`OVERSEAS_CONSENT_ENFORCE_FROM` 미설정).
 */
export function useOverseasConsent() {
  const [selection, setSelectionState] = useState<OverseasConsentSelection>(EMPTY_OVERSEAS_SELECTION);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState<readonly OverseasTransferBundle[] | null>(null);
  const keyRef = useRef<string>(newIdempotencyKey());
  const inFlightRef = useRef(false);

  const setSelection = useCallback((next: OverseasConsentSelection) => {
    keyRef.current = newIdempotencyKey();
    setErrorMessage(null);
    setSelectionState(next);
  }, []);

  const chosen = OVERSEAS_TRANSFER_BUNDLES.filter((bundle) => selection[bundle]);

  const submit = useCallback(async () => {
    if (inFlightRef.current) return;
    const bundles = OVERSEAS_TRANSFER_BUNDLES.filter((bundle) => selection[bundle]);
    if (bundles.length === 0) {
      setErrorMessage(OVERSEAS_CONSENT_COPY.noneSelected);
      return;
    }
    inFlightRef.current = true;
    setIsSaving(true);
    setErrorMessage(null);
    try {
      await recordConsents(
        keyRef.current,
        bundles.map((bundle) => ({
          consentType: "overseas_transfer" as const,
          documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
          action: "agree" as const,
          scope: { bundle },
        })),
      );
      setSaved(bundles);
    } catch {
      setErrorMessage(OVERSEAS_CONSENT_COPY.saveFailed);
    } finally {
      inFlightRef.current = false;
      setIsSaving(false);
    }
  }, [selection]);

  return { selection, setSelection, hasSelection: chosen.length > 0, isSaving, errorMessage, saved, submit };
}
