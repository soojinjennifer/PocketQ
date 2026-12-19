import { useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { CheckoutResult } from "shared-types";
import { ApiError } from "../../shared/api/ApiError";
import { readCardChangeOutcome, type CardChangeOutcome } from "./cardChangeResult";
import {
  deriveManageView,
  type ManageButtonId,
  type ManageFocusTarget,
  type ManageView,
} from "./deriveManageView";
import { useBillingSubscription } from "./useBillingSubscription";
import { useCancelSubscription, useUndoCancel } from "./useCancelSubscription";
import { useImmediateRefund } from "./useImmediateRefund";
import { useRetryPayment } from "./useRetryPayment";
import { useStartCardChange } from "./useStartCardChange";

export type ManagePageState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "redirect"; to: string }
  | { kind: "ready"; view: Extract<ManageView, { kind: "ready" }> };

/** 서버 상태가 이미 바뀌어 화면을 다시 조회해야 하는 해지·해지 취소 오류. */
const STALE_CODES: ReadonlySet<string> = new Set([
  "cancel_not_scheduled",
  /** 화면이 열린 채 관리자가 환불하며 해지 예약했다(결제 3-3) — 재조회하면 "구독 계속하기"가 사라진다. */
  "cancel_not_undoable",
  "period_ended",
  "not_cancellable",
  "subscription_not_found",
]);

const RETRY_FAILED_MESSAGE = "카드를 확인하고 다시 시도해 주세요.";

/**
 * 구독 관리 화면(`/billing/manage`, BILL-8A/8B/8C/8D/8E/8F) 상태·동작 묶음 — page는 이 훅의 결과로 조립만 한다.
 * - 8C: "구독 해지" → 확인 모달 → "해지 예약하기"(1회 가드) → 성공 시 모달 닫고 재조회(8B), 초점은 "구독 계속하기".
 * - 8B: "구독 계속하기"(1회 가드) → 재조회(8A). 403 보호자 동의·409 기간 종료는 서버 문구 InlineAlert(기간 종료는 재조회).
 * - 8E/8F: router state `cardChange`로 모달을 띄우고, 닫을 때 같은 경로로 state를 비운다(새로고침 시 다시 뜨지 않게).
 *   8F "다시하기"는 카드 변경을 바로 다시 시작한다.
 * - past_due "결제 다시 시도": 2단계 재결제 훅을 그대로 쓴다(동의 재사용 `{}` → 400 consentRequired면 동의 두 개).
 */
export function useManageSubscription() {
  const navigate = useNavigate();
  const location = useLocation();
  const subscription = useBillingSubscription();
  const { reload } = subscription;
  const cancel = useCancelSubscription();
  const undo = useUndoCancel();
  const cardChange = useStartCardChange();

  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [focusTarget, setFocusTarget] = useState<ManageFocusTarget | null>(null);
  /** 해지 성공 시 서버 문구를 한 곳(`role="status"`)에서만 알린다. */
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [retryFailure, setRetryFailure] = useState<string | null>(null);

  const cardChangeOutcome: CardChangeOutcome | null = readCardChangeOutcome(location.state);

  const onRetrySettled = useCallback(
    (result: CheckoutResult) => {
      if (result.outcome === "succeeded") {
        setRetryFailure(null);
        setFocusTarget("changeCard");
        void reload();
      } else {
        setRetryFailure(result.failure?.message ?? RETRY_FAILED_MESSAGE);
      }
    },
    [reload],
  );
  const onRetryStepChanged = useCallback(() => void reload(), [reload]);
  const retry = useRetryPayment(onRetryStepChanged, onRetrySettled);
  const immediate = useImmediateRefund(
    useCallback(() => {
      setFocusTarget("planTitle");
      void reload();
    }, [reload]),
  );

  const pageState: ManagePageState = useMemo(() => {
    const { state } = subscription;
    if (state.kind !== "ready") return state;
    const view = deriveManageView(state.data);
    return view.kind === "redirect" ? view : { kind: "ready", view };
  }, [subscription]);

  const clearCardChangeState = useCallback(() => {
    void navigate(location.pathname, { replace: true, state: null });
  }, [location.pathname, navigate]);

  const startCardChange = useCallback(() => {
    setRetryFailure(null);
    void cardChange.start();
  }, [cardChange]);

  const onButton = useCallback(
    (id: ManageButtonId) => {
      switch (id) {
        case "changeCard":
          startCardChange();
          return;
        case "cancel":
          cancel.clearError();
          setConfirmingCancel(true);
          return;
        case "cancelImmediate":
          // 해지 예약 뒤(8B) 즉시 해지·환불 — 선택지 없이 견적 확인으로 간다.
          cancel.clearError();
          immediate.open();
          return;
        case "undoCancel":
          void (async () => {
            const result = await undo.run();
            if (!result.ok && result.error === undefined) return;
            if (result.ok) {
              setAnnouncement(serverMessage(result.data));
              setFocusTarget("cancel");
              await reload();
            } else if (isStaleManageError(result.error)) {
              // 상태가 이미 바뀐 오류(기간 종료 등)면 화면을 서버 값으로 다시 그린다(오류 문구는 그대로 남는다).
              await reload();
            }
          })();
          return;
        case "retry":
          setRetryFailure(null);
          void retry.retry(retry.consentRequired);
          return;
        case "resubscribe":
        // 미성년 Apple 구독자 보호자 동의 — 구독 신청 화면의 5A/5B 흐름을 그대로 쓴다(서버 blocker가 보호자 단계를 먼저 준다, DA7-5).
        case "requestGuardian":
          void navigate("/billing/subscribe");
          return;
      }
    },
    [cancel, immediate, navigate, reload, retry, startCardChange, undo],
  );

  const confirmCancel = useCallback(async () => {
    const result = await cancel.run();
    // 이미 진행 중이라 무시된 두 번째 누름이면 모달을 그대로 둔다.
    if (!result.ok && result.error === undefined) return;
    setConfirmingCancel(false);
    if (result.ok) {
      setAnnouncement(result.data.message);
      setFocusTarget("undoCancel");
      await reload();
    } else {
      setFocusTarget("cancel");
      if (isStaleManageError(result.error)) await reload();
    }
  }, [cancel, reload]);

  const keepSubscription = useCallback(() => {
    setConfirmingCancel(false);
    setFocusTarget("cancel");
  }, []);

  /** 해지 선택지에서 "즉시 해지·환불" → 선택 모달을 닫고 견적 확인을 연다. */
  const chooseImmediate = useCallback(() => {
    setConfirmingCancel(false);
    immediate.open();
  }, [immediate]);

  /** 견적 확인·결과 모달 닫기. 접수됐으면 훅이 재조회하고, 아니면 해지 버튼으로 초점을 돌린다. */
  const closeImmediate = useCallback(() => {
    if (immediate.state.kind !== "done") setFocusTarget(fallbackCancelFocus(pageStateButtons(subscription)));
    // 견적을 못 불러왔으면(플래그 off·기간 종료 등 서버 상태 변화일 수 있다) 화면을 서버 값으로 다시 그린다.
    if (immediate.state.kind === "loadError") void reload();
    immediate.close();
  }, [immediate, reload, subscription]);

  /** 모달을 닫은 뒤 돌려줄 초점 — "카드 변경" 버튼이 없으면(해지 예약 8B 등) 플랜 카드 제목(DN-19와 같은 원칙: 문서로 떨어지지 않게). */
  const hasChangeCardButton =
    pageState.kind === "ready" && pageState.view.buttons.some((button) => button.id === "changeCard");
  const fallbackFocus: ManageFocusTarget = hasChangeCardButton ? "changeCard" : "planTitle";

  const closeCardChangeResult = useCallback(() => {
    clearCardChangeState();
    setFocusTarget(fallbackFocus);
  }, [clearCardChangeState, fallbackFocus]);

  const retryCardChange = useCallback(() => {
    clearCardChangeState();
    setRetryFailure(null);
    void (async () => {
      // 시작 단계에서 실패하면(InlineAlert) 모달이 닫힌 자리의 초점을 되돌린다.
      if (!(await cardChange.start())) setFocusTarget(fallbackFocus);
    })();
  }, [cardChange, clearCardChangeState, fallbackFocus]);

  const busy: Partial<Record<ManageButtonId, boolean>> = {
    changeCard: cardChange.starting,
    cancel: cancel.busy,
    undoCancel: undo.busy,
    retry: retry.state.kind === "processing",
  };

  return {
    pageState,
    reload,
    onButton,
    busy,
    error: cardChange.error ?? undo.error ?? cancel.error ?? retryFailure ?? retry.error,
    retryConsentRequired: retry.consentRequired,
    focusTarget,
    clearFocusTarget: useCallback(() => setFocusTarget(null), []),
    announcement,
    cancelModal: {
      open: confirmingCancel,
      confirm: () => void confirmCancel(),
      keep: keepSubscription,
      /** 자동갱신 해지(`POST /api/billing/cancel`) 요청 중 — 두 선택지 화면의 버튼·X를 막는다. */
      busy: cancel.busy,
      /** 서버 `actions.cancelImmediate`일 때만 — 없으면 기존 8C 확인 모달. */
      chooseImmediate: pageState.kind === "ready" && pageState.view.immediateRefundAvailable ? chooseImmediate : undefined,
    },
    immediateRefund: {
      state: immediate.state,
      submit: immediate.submit,
      close: closeImmediate,
    },
    cardChangeResult: {
      outcome: cardChangeOutcome,
      close: closeCardChangeResult,
      retry: retryCardChange,
    },
  };
}

/**
 * 해지 취소 응답의 서버 안내 문구. 현재 `UndoCancelResponse` 타입·서버에는 `message`가 없다 — 서버가 주기 시작하면 해지 성공과 같은
 * `role="status"`로 읽는다(DN-17 대칭). 없으면 알림 없이 초점 이동만 한다.
 */
function serverMessage(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const message = (data as { message?: unknown }).message;
  return typeof message === "string" && message.trim() !== "" ? message : null;
}

/** 지금 화면의 버튼 id들(초점 복귀 대상 고르기용). */
function pageStateButtons(subscription: ReturnType<typeof useBillingSubscription>): readonly ManageButtonId[] {
  if (subscription.state.kind !== "ready") return [];
  const view = deriveManageView(subscription.state.data);
  return view.kind === "ready" ? view.buttons.map((button) => button.id) : [];
}

/** 즉시 해지 모달을 접수 없이 닫을 때 돌려줄 초점: 연 버튼(해지·즉시 해지), 없으면 카드 제목. */
function fallbackCancelFocus(ids: readonly ManageButtonId[]): ManageFocusTarget {
  if (ids.includes("cancelImmediate")) return "cancelImmediate";
  if (ids.includes("cancel")) return "cancel";
  return "planTitle";
}

/** 해지·해지 취소 오류가 서버 상태 변화(재조회 필요)인지. */
function isStaleManageError(error: unknown): boolean {
  return error instanceof ApiError && STALE_CODES.has(error.code);
}
