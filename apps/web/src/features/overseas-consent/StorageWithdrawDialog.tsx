import { useNavigate } from "react-router";
import type { OverseasStorageWithdrawalRemaining } from "shared-types";
import { formatKstMonthDayTime } from "../../shared/lib/format/billingFormat";
import { Button } from "../../shared/ui/button/Button";
import { InlineAlert } from "../../shared/ui/inline-alert/InlineAlert";
import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import { BUTTON_ROW, PILL_TOUCH, SUBHEADLINE_SEMIBOLD } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";
import { Spinner } from "../../shared/ui/spinner/Spinner";
import {
  STORAGE_BLOCKER_ACTION,
  STORAGE_WITHDRAW_COPY,
  STORAGE_WITHDRAW_REMAINING_COPY,
} from "./overseasConsentManageCopy";
import type { StorageWithdrawalState } from "./useStorageWithdrawal";

/** 결제 관리(토스 해지·환불, 유상 크레딧 환불 신청 위치 — X-5). */
const BILLING_MANAGE_PATH = "/billing/manage";

interface StorageWithdrawDialogProps {
  state: Exclude<StorageWithdrawalState, { kind: "closed" }>;
  onClose: () => void;
  onConfirm: () => void;
}

/** 탈퇴 전 고지 줄(약관 v1.2 제11조 3항). 남은 것이 없으면 빈 배열. */
function remainingLines(remaining: OverseasStorageWithdrawalRemaining): string[] {
  const copy = STORAGE_WITHDRAW_REMAINING_COPY;
  const lines: string[] = [];
  if (remaining.basicPeriodEnd) lines.push(copy.basicPeriodEnd(formatKstMonthDayTime(remaining.basicPeriodEnd)));
  if (remaining.paidCredits > 0) lines.push(copy.paidCredits(remaining.paidCredits));
  if (remaining.bonusCredits > 0) lines.push(copy.bonusCredits(remaining.bonusCredits));
  return lines;
}

/**
 * 해외 서버 저장 동의 철회(= 계정 삭제) 대화상자(BILL-2 `PanelDialog` 560 틀). 단계가 바뀌면 `key`로 다시 마운트해 초점을 새 X로 옮긴다
 * (`SubscriptionRequiredModal` 방식). 첫 초점은 X(덜 파괴적인 쪽) — 삭제 버튼에 초점을 주지 않는다.
 * - checking: Spinner(`role=status`)
 * - check-failed: 안내 + 닫기
 * - blocked: 서버 문구(NoticeBox) + "구독 관리로"(Apple 구독은 닫기만)
 * - confirm: 삭제되는 것·남는 것 + 탈퇴 전 고지(남은 크레딧·Basic 기간) + 취소/삭제(`pill-glass` 같은 무게 — X-4)
 * - deleting: 같은 카드, X 비활성·Escape 무시, 두 버튼 비활성, 삭제 버튼·카드 `aria-busy`
 * 결정 필요: Figma 프레임 없음(X-1), 파괴 동작 버튼 스타일 없음(X-4).
 */
export function StorageWithdrawDialog({ state, onClose, onConfirm }: StorageWithdrawDialogProps) {
  const navigate = useNavigate();
  const copy = STORAGE_WITHDRAW_COPY;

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
    const toManage = STORAGE_BLOCKER_ACTION[state.blocker] === "manage";
    return (
      <PanelDialog key="blocked" title={copy.blockedTitle} onClose={onClose}>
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

  const deleting = state.kind === "deleting";
  const lines = remainingLines(state.remaining);
  return (
    <PanelDialog key="confirm" title={copy.confirmTitle} onClose={onClose} closeDisabled={deleting}>
      <div aria-busy={deleting} className="flex flex-col gap-4">
        <NoticeBox>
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
          <Button variant="pill-glass" className={PILL_TOUCH} disabled={deleting} aria-busy={deleting || undefined} onClick={onConfirm}>
            {copy.confirm}
          </Button>
        </div>
        {deleting ? (
          <div className="flex justify-center">
            <Spinner label={copy.deleting} />
          </div>
        ) : null}
      </div>
    </PanelDialog>
  );
}
