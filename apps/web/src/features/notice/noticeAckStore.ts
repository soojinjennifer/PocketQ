import type { LegalNotice } from "./legalNotices";

/**
 * 고지 확인 기록(기기 저장소). 같은 기기·같은 계정에서만 유효하다 — 서버 확인 기록은 NOTICE-2(2차).
 * 키: `pocketq.notice.ack.{userId}.{id}@{version}`, 값: 확인 시각(ISO).
 * 저장소를 쓸 수 없으면(사파리 개인 정보 보호 모드 등) 읽기는 "미확인", 쓰기는 실패로 본다.
 */
const KEY_PREFIX = "pocketq.notice.ack";

export type NoticeAckStorage = Pick<Storage, "getItem" | "setItem">;

type NoticeIdentity = Pick<LegalNotice, "id" | "version">;

export function noticeAckKey(userId: string, notice: NoticeIdentity): string {
  return `${KEY_PREFIX}.${userId}.${notice.id}@${notice.version}`;
}

function defaultStorage(): NoticeAckStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function isNoticeAcknowledged(
  userId: string,
  notice: NoticeIdentity,
  storage: NoticeAckStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(noticeAckKey(userId, notice)) !== null;
  } catch {
    return false;
  }
}

/** 확인 기록을 남긴다. 저장하지 못하면 `false`(호출한 화면은 이번 마운트 동안만 닫아 둔다). */
export function acknowledgeNotice(
  userId: string,
  notice: NoticeIdentity,
  acknowledgedAt: Date,
  storage: NoticeAckStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(noticeAckKey(userId, notice), acknowledgedAt.toISOString());
    return true;
  } catch {
    return false;
  }
}
