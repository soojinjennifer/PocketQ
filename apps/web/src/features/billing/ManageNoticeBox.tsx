import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import type { ManageGuardianNotice, ManageNotice } from "./deriveManageView";

/** BILL-8D Notice(`491:518`) 3문단 — 웹은 App Store 버튼 대신 iPad 설정 경로만 안내한다(메모 `492:518`). */
const APPLE_NOTICE_LINES = [
  "결제 수단은 App Store에서 바꿀 수 있어요.",
  "환불은 Apple에 요청할 수 있어요.",
  "웹에서는 iPad 설정 > Apple 계정 > 구독에서 관리할 수 있어요.",
] as const;

/** 8D Apple 구독자 안내(`AppleManageNotice`, 3A). */
export function AppleManageNotice() {
  return (
    <NoticeBox>
      {APPLE_NOTICE_LINES.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </NoticeBox>
  );
}

/** past_due·만료·카드 삭제(3-2 W1) 안내(`PastDueNotice`, L1 §4.1 문구 또는 서버·웹 상수 문구 — Figma 프레임 없음, DN-7). */
export function PastDueNotice({ message }: { message: string }) {
  return (
    <NoticeBox>
      <p>{message}</p>
    </NoticeBox>
  );
}

/** 8D 3문단째와 같은 iPad 설정 경로(L1 §4.4 "웹: 같은 문구와 iPad 설정 경로 안내"). */
const APPLE_SETTINGS_PATH_LINE = APPLE_NOTICE_LINES[2];

/** Apple past_due·결제 실패 만료 안내(3A W1, 2026-11-29) — 서버 문구(past_due는 없으면 L1 `:526`) + iPad 설정 경로. 토스 카드 문구는 쓰지 않는다. */
export function ApplePastDueNotice({ message }: { message: string }) {
  return (
    <NoticeBox>
      <p>{message}</p>
      <p>{APPLE_SETTINGS_PATH_LINE}</p>
    </NoticeBox>
  );
}

/** 플랜 카드 안내 상자 분기. guardian(3A W4)은 정적 문구라 `role="alert"`·`aria-live`를 붙이지 않는다. */
export function ManageNoticeBox({ notice }: { notice: ManageNotice | ManageGuardianNotice }) {
  switch (notice.kind) {
    case "apple":
      return <AppleManageNotice />;
    case "applePastDue":
      return <ApplePastDueNotice message={notice.message} />;
    case "pastDue":
    case "ended":
    case "cardDeleted":
    case "guardian":
      return <PastDueNotice message={notice.message} />;
  }
}
