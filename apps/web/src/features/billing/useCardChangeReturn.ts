import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { CardChangeResult } from "shared-types";
import { confirmCardChange } from "../../shared/api/billingManage";
import type { CardChangeLocationState, CardChangeOutcome } from "./cardChangeResult";
import { pollWhileProcessing } from "./pollCheckoutResult";

export type CardChangeReturnMode = "success" | "fail";

const MANAGE_PATH = "/billing/manage";

function outcomeOf(result: CardChangeResult): CardChangeOutcome {
  return result.outcome === "succeeded" ? "succeeded" : "failed";
}

/**
 * 토스 카드 등록창에서 돌아온 화면(`/billing/card/success|fail?changeId=…`, BILL-8E/8F 흐름 `513:955/957/959`).
 * - success: `changeId`·`authKey`·`customerKey`로 `card/change/confirm`을 **한 번만** 보낸다(ref 가드 — StrictMode 이중 effect에도 1회).
 *   processing이면 같은 값으로 3초 간격 최대 10회 다시 확인한다(결제 복귀와 같은 규칙).
 * - 결과가 정해지면 `/billing/manage`로 `replace` 이동하고 router state로 8E(성공)/8F(실패)를 띄운다. 인증 실패·서버 오류·쿼리 누락·
 *   토스 창 취소(fail)는 모두 8F — Figma 고정 문구를 쓰고 서버 `failure.message`는 화면에 쓰지 않는다(디자인 §3.5, D3-4).
 * - 최대 횟수까지 processing이면 결과를 단정하지 않고 모달 없이 구독 관리로 돌아간다(화면이 서버의 현재 카드를 다시 조회한다).
 * 이 훅은 `ProtectedRoute` 안(로그인 확인 뒤)에서만 렌더된다.
 */
export function useCardChangeReturn(mode: CardChangeReturnMode): void {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const changeId = searchParams.get("changeId");
  const authKey = searchParams.get("authKey");
  const customerKey = searchParams.get("customerKey");
  const startedRef = useRef(false);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    if (!startedRef.current) {
      startedRef.current = true;
      const finish = (outcome: CardChangeOutcome | null) => {
        if (!mountedRef.current) return;
        const state: CardChangeLocationState | null = outcome ? { cardChange: outcome } : null;
        void navigate(MANAGE_PATH, { replace: true, state });
      };
      if (mode === "fail" || !changeId || !authKey || !customerKey) {
        finish("failed");
      } else {
        void (async () => {
          try {
            const polled = await pollWhileProcessing(
              () => confirmCardChange({ changeId, authKey, customerKey }),
              { isCancelled: () => !mountedRef.current },
            );
            if (polled.kind === "cancelled") return;
            finish(polled.kind === "exhausted" ? null : outcomeOf(polled.result));
          } catch {
            finish("failed");
          }
        })();
      }
    }
    return () => {
      mountedRef.current = false;
    };
  }, [mode, navigate, changeId, authKey, customerKey]);
}
