import { Button } from "../../shared/ui/button/Button";
import { Modal } from "../../shared/ui/modal/Modal";
import { FOOTNOTE, HEADLINE, PILL_TOUCH } from "../../shared/ui/page-shell/layoutStyles";
import { PanelDialog } from "../../shared/ui/panel-dialog/PanelDialog";

interface CancelSubscriptionModalProps {
  /** "1월 29일"(서버 `currentPeriodLastDay`). 없으면 날짜 없이 안내한다. */
  untilLabel: string | null;
  /** "해지 예약하기"(자동갱신 해지) — 해지 API(훅이 중복 호출을 막는다). */
  onConfirm: () => void;
  /** "구독 계속하기" — 닫기. */
  onKeep: () => void;
  /**
   * 즉시 해지·환불 선택(정책 2026-12 §2.1, 서버 `actions.cancelImmediate`). 넘기면 두 선택지 화면(`PanelDialog`)을 그린다.
   * 없으면 기존 8C 확인 모달 그대로(플래그 off·구 서버).
   */
  onChooseImmediate?: () => void;
  /** 자동갱신 해지 요청 중(두 선택지 화면만) — 모든 버튼 `disabled` + `aria-busy`, X·Escape 막힘. 8C 확인 모달은 기존 그대로(훅의 ref 가드). */
  busy?: boolean;
}

/**
 * BILL-8C 해지 확인 모달(Popup Type=결제 `510:949`) — warning 아이콘(brand "!"), 두 버튼 모두 brand-deep(`cancelTone="action"`, DN-2).
 * 되돌리기 어려운 동작이라 열릴 때 초점은 "구독 계속하기"(`initialFocus="cancel"`, 오너 확정). 배경 inert는 page의 `AppPageShell`.
 * 설명은 Figma 2문단 그대로 `\n`으로 줄을 고정한다(Modal 설명 `whitespace-pre-line`, 사후 검수 MUST).
 *
 * `onChooseImmediate`가 있으면(정책 2026-12 P1) 내용이 길어 `PanelDialog`(카드 `max-h` dvh + 스크롤)에 두 선택지를 같은 무게(둘 다 `pill-glass`)로
 * 놓는다: 자동갱신 해지(기존 해지 예약) / 즉시 해지·환불(견적 확인으로 이어짐). X·Escape·아래 "구독 계속하기"는 모두 닫기(`onKeep`),
 * 처음 초점은 X(덜 파괴적인 쪽). Figma 프레임 없음(결정 필요). 없으면 기존 8C `Modal` 그대로.
 */
export function CancelSubscriptionModal({ untilLabel, onConfirm, onKeep, onChooseImmediate, busy = false }: CancelSubscriptionModalProps) {
  if (onChooseImmediate) {
    return (
      <PanelDialog title="구독을 어떻게 해지할까요?" onClose={onKeep} closeDisabled={busy}>
        <div className="flex w-full flex-col">
          <CancelChoice
            title="자동갱신 해지"
            lines={[
              untilLabel ? `${untilLabel}까지 Basic을 이용하고, 다음 결제부터 멈춰요.` : "결제한 기간이 끝날 때까지 이용하고, 다음 결제부터 멈춰요.",
              "기간이 끝나기 전에는 해지를 취소할 수 있어요.",
            ]}
            actionLabel="자동갱신 해지하기"
            onSelect={onConfirm}
            busy={busy}
          />
          <CancelChoice
            title="즉시 해지·환불"
            lines={[
              "신청하는 즉시 Basic 이용이 끝나고 다음 결제도 멈춰요.",
              "남은 이용 기간만큼 환불해요. 결제 후 7일 안에 이용하지 않았다면 전액 환불해요.",
            ]}
            actionLabel="환불 금액 확인하기"
            onSelect={onChooseImmediate}
            busy={busy}
          />
        </div>
        <Button variant="primary" disabled={busy} aria-busy={busy || undefined} onClick={onKeep}>
          구독 계속하기
        </Button>
      </PanelDialog>
    );
  }
  return (
    <Modal
      icon="warning"
      title="구독을 해지할까요?"
      description={
        untilLabel
          ? `${untilLabel}까지 이용할 수 있고,\n이후 결제는 진행되지 않아요.`
          : "이후 결제는 진행되지 않아요."
      }
      actionLabel="해지 예약하기"
      onAction={onConfirm}
      cancelLabel="구독 계속하기"
      onCancel={onKeep}
      cancelTone="action"
      initialFocus="cancel"
    />
  );
}

/**
 * 해지 선택지 하나 — 제목·설명 + 같은 무게의 중립 버튼(`pill-glass`). 구분선은 InfoRows와 같은 `border-separator`.
 * (NoticeBox는 모달과 배경색이 같아 상자가 보이지 않으므로 여기서는 구분선으로 나눈다.) 구분선은 선택지 사이에만 — 마지막 선택지는
 * 아래 구분선을 그리지 않는다(`last:border-b-0`, 이중 구분선 방지).
 */
function CancelChoice({
  title,
  lines,
  actionLabel,
  onSelect,
  busy,
}: {
  title: string;
  lines: readonly string[];
  actionLabel: string;
  onSelect: () => void;
  busy: boolean;
}) {
  return (
    <section className="border-separator flex flex-col gap-2 border-b py-3 break-keep last:border-b-0">
      <h3 className={HEADLINE}>{title}</h3>
      {lines.map((line) => (
        <p key={line} className={FOOTNOTE}>
          {line}
        </p>
      ))}
      <Button variant="pill-glass" className={`${PILL_TOUCH} self-start`} disabled={busy} aria-busy={busy || undefined} onClick={onSelect}>
        {actionLabel}
      </Button>
    </section>
  );
}
