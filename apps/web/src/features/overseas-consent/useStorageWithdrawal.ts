import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type {
  OverseasStorageWithdrawalBlocker,
  OverseasStorageWithdrawalPreview,
} from "shared-types";
import {
  fetchStorageWithdrawalPreview,
  toWithdrawalBlocker,
  withdrawOverseasStorage,
} from "../../shared/api/accountWithdrawal";
import { ApiError } from "../../shared/api/ApiError";
import {
  ACCOUNT_DELETED_LOGIN_STATE,
  markLoginNotice,
} from "../../shared/lib/navigation/loginNotice";
import { supabase } from "../../shared/lib/supabase/client";
import { STORAGE_WITHDRAW_COPY } from "./overseasConsentManageCopy";

/** 서버 저장 철회(= 계정 삭제) 대화상자 단계. */
export type StorageWithdrawalState =
  | { kind: "closed" }
  | { kind: "checking" }
  | { kind: "check-failed" }
  | { kind: "blocked"; blocker: OverseasStorageWithdrawalBlocker; message: string }
  | { kind: "confirm"; preview: OverseasStorageWithdrawalPreview; errorMessage: string | null }
  | { kind: "deleting"; preview: OverseasStorageWithdrawalPreview };

function newIdempotencyKey(): string {
  return `storage-withdraw-${crypto.randomUUID()}`;
}

/**
 * 해외 서버 저장(storage) 동의 철회 = 계정 삭제(정책 2026-12 P1b). 설정 "계정 삭제(탈퇴)"도 같은 API·같은 흐름이다(삭제 = 저장 동의 철회).
 * 약관 v1.2 제11조 3항(2026-12-20 오너 결정): 환불 진행 중·유상 크레딧 남음은 막지 않는다 — 확인 단계의 탈퇴 전 고지로 알린다.
 * - `open`: 미리보기(`GET …/preview`)로 막힘을 확인한다 → 막힘이면 `blocked`(구독 관리로 안내), 아니면 `confirm`(탈퇴 전 고지 포함).
 * - `confirm`: `POST …` → 204면 이 기기 세션만 정리(`signOut({scope:"local"})` — 계정은 이미 지워졌다)하고 `/login`으로 replace
 *   (state `ACCOUNT_DELETED_LOGIN_STATE` — 로그인 화면 삭제 완료 안내).
 *   409 `withdrawal_blocked`(미리보기 뒤 상황이 바뀜)면 `blocked`. 그 밖의 실패는 같은 단계에 오류를 보이고, 다시 누르면 같은 멱등 키로 보낸다.
 * - `close`: 삭제 중에는 무시한다.
 * feature 간 참조 금지라 `features/auth`의 로그아웃 대신 Supabase 클라이언트를 직접 쓴다(`useSignupConsent.deleteAndLeave`와 같은 방식).
 */
export function useStorageWithdrawal() {
  const navigate = useNavigate();
  const [state, setState] = useState<StorageWithdrawalState>({ kind: "closed" });
  const keyRef = useRef<string>(newIdempotencyKey());
  const inFlightRef = useRef(false);
  const openRequestRef = useRef(0);

  const open = useCallback(async () => {
    const request = ++openRequestRef.current;
    setState({ kind: "checking" });
    try {
      const preview = await fetchStorageWithdrawalPreview();
      if (request !== openRequestRef.current) return;
      setState(
        preview.allowed || preview.blocker === null
          ? { kind: "confirm", preview, errorMessage: null }
          : { kind: "blocked", blocker: preview.blocker, message: preview.message },
      );
    } catch {
      if (request !== openRequestRef.current) return;
      setState({ kind: "check-failed" });
    }
  }, []);

  const close = useCallback(() => {
    if (inFlightRef.current) return;
    openRequestRef.current += 1;
    setState({ kind: "closed" });
  }, []);

  const confirm = useCallback(async () => {
    if (inFlightRef.current || state.kind !== "confirm") return;
    const { preview } = state;
    inFlightRef.current = true;
    setState({ kind: "deleting", preview });
    try {
      await withdrawOverseasStorage(keyRef.current);
    } catch (error) {
      inFlightRef.current = false;
      const blocker =
        error instanceof ApiError && error.code === "withdrawal_blocked"
          ? toWithdrawalBlocker(error.details?.["reason"])
          : null;
      if (blocker && error instanceof ApiError) {
        keyRef.current = newIdempotencyKey();
        setState({ kind: "blocked", blocker, message: error.message });
        return;
      }
      setState({ kind: "confirm", preview, errorMessage: STORAGE_WITHDRAW_COPY.deleteFailed });
      return;
    }
    // 계정은 이미 지워졌다. supabase-js는 삭제된 계정의 토큰이라 서버가 거부해도 이 기기의 세션은 지운다(auth-js `_signOut`).
    markLoginNotice("account-deleted");
    await supabase.auth.signOut({ scope: "local" });
    // 로그인 화면이 "계정이 삭제됐어요"를 한 번 보인다(P2-2).
    void navigate("/login", { replace: true, state: ACCOUNT_DELETED_LOGIN_STATE });
  }, [navigate, state]);

  return { state, open, close, confirm };
}

export type StorageWithdrawal = ReturnType<typeof useStorageWithdrawal>;
