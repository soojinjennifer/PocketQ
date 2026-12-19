import { useCallback, useMemo, useState } from "react";
import { LEGAL_NOTICES, type LegalNotice } from "./legalNotices";
import { acknowledgeNotice, isNoticeAcknowledged, noticeAckKey } from "./noticeAckStore";
import { selectActiveNotice, selectPublishedNotice, type ActiveLegalNotice } from "./selectActiveNotice";

export interface LegalNoticeState {
  /** 고지 팝업을 띄울 고지(로그인·기간 안·미확인). 없으면 `null`. */
  dialog: ActiveLegalNotice | null;
  /** 배너로 보여 줄 고지(로그인·기간 안 — 확인 여부와 무관, 닫기 없음). 없으면 `null`. */
  banner: ActiveLegalNotice | null;
  /** "확인했어요" — 기기 저장소에 기록하고 팝업을 닫는다(저장 실패여도 이번 마운트 동안은 닫힌다). */
  acknowledge: () => void;
}

export interface UseLegalNoticeOptions {
  /**
   * 사용자가 이미 개정 약관·방침 버전(`2026-12-30`)에 동의하고 가입했는지(NOTICE-1 D16). 참이면 팝업을 띄우지 않고 배너만 둔다.
   * page가 `features/auth`의 판정을 받아 넘긴다(feature 간 직접 참조 금지). 기본 `false`(기존 동작).
   */
  hasCurrentConsent?: boolean;
  /** 고지 목록. 기본 `LEGAL_NOTICES`(테스트가 바꿔 넣는다). */
  notices?: readonly LegalNotice[];
}

/**
 * 로그인 사용자의 약관 개정 고지 상태(NOTICE-1). 판정 시각은 마운트할 때 한 번 정한다 — 화면을 옮기면 다시 정한다.
 * `userId`는 page가 `useAuth`에서 받아 넘긴다(feature 간 직접 참조 금지). 비로그인이면 팝업·배너 모두 없음(DN-7).
 */
export function useLegalNotice(
  userId: string | null | undefined,
  { hasCurrentConsent = false, notices = LEGAL_NOTICES }: UseLegalNoticeOptions = {},
): LegalNoticeState {
  const [nowMs] = useState(() => Date.now());
  const active = useMemo(() => selectActiveNotice(notices, nowMs), [notices, nowMs]);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  const key = active && userId ? noticeAckKey(userId, active.notice) : null;
  const acknowledged =
    key !== null && active !== null && userId
      ? dismissedKey === key || isNoticeAcknowledged(userId, active.notice)
      : false;

  const acknowledge = useCallback(() => {
    if (!active || !userId || key === null) return;
    acknowledgeNotice(userId, active.notice, new Date());
    setDismissedKey(key);
  }, [active, userId, key]);

  return {
    dialog: key !== null && !acknowledged && !hasCurrentConsent ? active : null,
    banner: key !== null ? active : null,
    acknowledge,
  };
}

/** 노출을 시작한 고지(설정 메뉴 행용, 로그인 무관). */
export function usePublishedLegalNotice(notices: readonly LegalNotice[] = LEGAL_NOTICES): LegalNotice | null {
  const [nowMs] = useState(() => Date.now());
  return useMemo(() => selectPublishedNotice(notices, nowMs), [notices, nowMs]);
}
