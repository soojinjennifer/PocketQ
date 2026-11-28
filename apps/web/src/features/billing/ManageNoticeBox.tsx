import { NoticeBox } from "../../shared/ui/notice-box/NoticeBox";
import type { ManageNotice } from "./deriveManageView";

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

/** past_due·만료 안내(`PastDueNotice`, L1 §4.1 문구 또는 서버 문구 — Figma 프레임 없음, DN-7). */
export function PastDueNotice({ message }: { message: string }) {
  return (
    <NoticeBox>
      <p>{message}</p>
    </NoticeBox>
  );
}

/** 플랜 카드 안내 상자 분기. */
export function ManageNoticeBox({ notice }: { notice: ManageNotice }) {
  return notice.kind === "apple" ? <AppleManageNotice /> : <PastDueNotice message={notice.message} />;
}
