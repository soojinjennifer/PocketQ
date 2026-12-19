import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import type { OverseasStorageWithdrawalPreview } from "shared-types";
import { formatKstMonthDayTime } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import {
  BUTTON_ROW,
  PILL_TOUCH,
  SUBHEADLINE_SEMIBOLD,
} from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import {
  STORAGE_WITHDRAW_COPY,
  STORAGE_WITHDRAW_PURPOSE_COPY,
  STORAGE_WITHDRAW_REMAINING_COPY,
  storageBlockerAction,
  type StorageWithdrawPurpose,
} from "./overseasConsentManageCopy";
import type { StorageWithdrawal, StorageWithdrawalState } from "./useStorageWithdrawal";

/** 결제 관리(토스 해지·환불). */
const BILLING_MANAGE_PATH = "/billing/manage";

interface StorageWithdrawDialogProps {
  state: Exclude<StorageWithdrawalState, { kind: "closed" }>;
  onClose: () => void;
  onConfirm: () => void;
  /** 연 곳 — 관리 화면 서버 저장 철회(`consent`, 기본) / 설정 "계정 삭제(탈퇴)"(`account`). 제목·버튼 문구만 다르다. */
  purpose?: StorageWithdrawPurpose;
}

/**
 * 탈퇴 전 고지 줄(약관 v1.2 제11조 3항). 서버 고지(`notices` — 환불 진행 중·유상 크레딧 환불 요청 방법, 문구 그대로) 다음에
 * 남은 이용(Basic 기간 끝·유상·보너스 크레딧 수)을 둔다. 남은 것이 없으면 빈 배열.
 */
function preWithdrawalLines({ notices, remaining }: OverseasStorageWithdrawalPreview): string[] {
  const copy = STORAGE_WITHDRAW_REMAINING_COPY;
  const lines: string[] = notices.map((notice) => notice.message);
  if (remaining.basicPeriodEnd)
    lines.push(copy.basicPeriodEnd(formatKstMonthDayTime(remaining.basicPeriodEnd)));
  if (remaining.paidCredits > 0) lines.push(copy.paidCredits(remaining.paidCredits));
  if (remaining.bonusCredits > 0) lines.push(copy.bonusCredits(remaining.bonusCredits));
  return lines;
}

/**
 * 해외 서버 저장 동의 철회(= 계정 삭제) 대화상자(BILL-2 `PanelDialog` 560 틀). 관리 화면과 설정 "계정 삭제(탈퇴)"가 함께 쓴다.
 * 단계가 바뀌면 `key`로 다시 마운트해 초점을 새 X로 옮긴다(`SubscriptionRequiredModal` 방식). 첫 초점은 X(덜 파괴적인 쪽).
 * - checking: Spinner(`role=status`)
 * - check-failed: 안내 + 닫기
 * - blocked: 서버 문구(NoticeBox) + 토스 결제 기간이면 "구독 관리로", 그 밖은 닫기만
 * - confirm: 삭제되는 것·남는 것 + 탈퇴 전 고지(서버 `notices` + 남은 크레딧·Basic 기간) + 취소/삭제(`pill-glass` 같은 무게 — X-4)
 * - deleting: 같은 카드(재마운트 없음), X 비활성·Escape 무시, 두 버튼 비활성. 버튼이 비활성되며 초점을 잃지 않게 진행 표시(`tabIndex=-1`)로
 *   초점을 옮기고, 실패해 confirm으로 돌아오면 다시 삭제 버튼(재시도)으로 옮긴다(P3-1).
 * 결정 필요: Figma 프레임 없음(X-1), 파괴 동작 버튼 스타일 없음(X-4).
 */
export function StorageWithdrawDialog({
  state,
  onClose,
  onConfirm,
  purpose = "consent",
}: StorageWithdrawDialogProps) {
  const navigate = useNavigate();
  const copy = STORAGE_WITHDRAW_COPY;
  const purposeCopy = STORAGE_WITHDRAW_PURPOSE_COPY[purpose];
  const deleting = state.kind === "deleting";
  const failed = state.kind === "confirm" && state.errorMessage !== null;
  const progressRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (deleting) progressRef.current?.focus();
    else if (failed) confirmRef.current?.focus();
  }, [deleting, failed]);

  if (state.kind === "checking") {
    return (
      <PanelDialog key="checking" title={copy.checkingTitle} onClose={onClose}>
        <div className="flex justify-center">
          <Spinner label={copy.checking} />
        </div>
      </PanelDialog>
    );
  }

  if (state.kind === "check-failed") {
    return (
      <PanelDialog key="check-failed" title={copy.checkFailedTitle} onClose={onClose}>
        <InlineAlert message={copy.checkFailed} />
        <div className={BUTTON_ROW}>
          <Button variant="pill-glass" className={PILL_TOUCH} onClick={onClose}>
            {copy.close}
          </Button>
        </div>
      </PanelDialog>
    );
  }

  if (state.kind === "blocked") {
    const toManage = storageBlockerAction(state.blocker) === "manage";
    return (
      <PanelDialog key="blocked" title={purposeCopy.blockedTitle} onClose={onClose}>
        <NoticeBox>
          <p>{state.message}</p>
        </NoticeBox>
        {toManage ? (
          <Button variant="primary" onClick={() => void navigate(BILLING_MANAGE_PATH)}>
            {copy.toManage}
          </Button>
        ) : (
          <div className={BUTTON_ROW}>
            <Button variant="pill-glass" className={PILL_TOUCH} onClick={onClose}>
              {copy.close}
            </Button>
          </div>
        )}
      </PanelDialog>
    );
  }

  const lines = preWithdrawalLines(state.preview);
  return (
    <PanelDialog
      key="confirm"
      title={purposeCopy.confirmTitle}
      onClose={onClose}
      closeDisabled={deleting}
    >
      <div aria-busy={deleting} className="flex flex-col gap-4">
        <NoticeBox>
          {purposeCopy.lead ? <p>{purposeCopy.lead}</p> : null}
          <p>{copy.deletedNow}</p>
          <p>{copy.keptRecords}</p>
        </NoticeBox>
        {lines.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className={SUBHEADLINE_SEMIBOLD}>{STORAGE_WITHDRAW_REMAINING_COPY.heading}</p>
            <NoticeBox>
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </NoticeBox>
          </div>
        ) : null}
        <InlineAlert message={state.kind === "confirm" ? state.errorMessage : null} />
        <div className={BUTTON_ROW}>
          <Button variant="pill-glass" className={PILL_TOUCH} disabled={deleting} onClick={onClose}>
            {copy.cancel}
          </Button>
          <Button
            ref={confirmRef}
            variant="pill-glass"
            className={PILL_TOUCH}
            disabled={deleting}
            aria-busy={deleting || undefined}
            onClick={onConfirm}
          >
            {purposeCopy.confirm}
          </Button>
        </div>
        {deleting ? (
          <div ref={progressRef} tabIndex={-1} className="flex justify-center outline-none">
            <Spinner label={copy.deleting} />
          </div>
        ) : null}
      </div>
    </PanelDialog>
  );
}

/** 대화상자 자리(`ModalScope` overlay) — 닫혀 있으면 아무것도 그리지 않는다. */
export function StorageWithdrawOverlay({
  withdrawal,
  purpose,
}: {
  withdrawal: StorageWithdrawal;
  purpose?: StorageWithdrawPurpose;
}) {
  if (withdrawal.state.kind === "closed") return null;
  return (
    <StorageWithdrawDialog
      state={withdrawal.state}
      onClose={withdrawal.close}
      onConfirm={() => void withdrawal.confirm()}
      purpose={purpose}
    />
  );
}
