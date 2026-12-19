import { useCallback, useEffect, useRef, useState } from "react";
import { fetchMyConsents } from "../../shared/api/consents";
import { supabase } from "../../shared/lib/supabase/client";
import { deriveOverseasConsentStatus, type OverseasConsentStatus } from "./overseasConsentStatus";

export type OverseasConsentStatusState =
  { kind: "loading" } | { kind: "error" } | { kind: "ready"; status: OverseasConsentStatus };

/**
 * 해외 서버 이용 동의 상태(설정 행·관리 화면). 마운트 시 `GET /api/consents/me`와 이 기기 세션의 가입 메타데이터를 읽는다.
 * `reload`는 철회 뒤 다시 읽는다(앞 요청 결과가 늦게 와도 마지막 요청만 반영한다).
 */
export function useOverseasConsentStatus() {
  const [state, setState] = useState<OverseasConsentStatusState>({ kind: "loading" });
  const requestRef = useRef(0);

  const load = useCallback(async (request: number) => {
    try {
      const [{ items }, { data }] = await Promise.all([
        fetchMyConsents(),
        supabase.auth.getSession(),
      ]);
      if (request === requestRef.current) {
        setState({
          kind: "ready",
          status: deriveOverseasConsentStatus(items, data.session?.user.user_metadata),
        });
      }
    } catch {
      if (request === requestRef.current) setState({ kind: "error" });
    }
  }, []);

  useEffect(() => {
    void load(++requestRef.current);
    return () => {
      // 언마운트 뒤 응답은 버린다.
      requestRef.current += 1;
    };
  }, [load]);

  const reload = useCallback(() => {
    setState({ kind: "loading" });
    void load(++requestRef.current);
  }, [load]);

  /** 화면을 다시 그리지 않고(로딩 없이) 다시 읽는다 — 철회 성공 뒤 버튼 자리가 깜박이지 않게. */
  const refresh = useCallback(() => load(++requestRef.current), [load]);

  return { state, reload, refresh };
}
