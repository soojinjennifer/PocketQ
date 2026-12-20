/**
 * 크레딧 충전(12B)에서 돌아갈 화면(`?returnTo=`). 허용 목록의 앱 안 경로만 받는다(열린 리디렉트 방지). 토스 결제창은 다른 페이지로
 * 이동하므로, 결제창을 열기 직전 `{orderId → returnTo}`를 sessionStorage에 30분 동안 남겨 결과 화면(12C)이 꺼내 쓴다(계획 §3, R-1:
 * 다른 탭에서 돌아오면 기본 `/settings`).
 */

export const CREDIT_RETURN_DEFAULT = "/settings";

/** 허용 경로 → 헤더 뒤로 가기 라벨·안내 카드 버튼 문구. */
const RETURN_TARGETS: Readonly<Record<string, { backLabel: string; buttonLabel: string }>> = {
  "/settings": { backLabel: "설정", buttonLabel: "설정으로" },
  "/mypage": { backLabel: "마이페이지", buttonLabel: "마이페이지로" },
  "/solve/pencilcanvas": { backLabel: "문제 풀기", buttonLabel: "문제 풀기로" },
};

export const CREDIT_RETURN_STORAGE_KEY = "pocketq.creditChargeReturn";
export const CREDIT_RETURN_TTL_MS = 30 * 60 * 1000;

/** 허용 목록에 있는 정확한 경로만(쿼리·해시 없음). 아니면 null. */
export function sanitizeCreditReturnTo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return targetOf(value) ? value : null;
}

/** 쿼리 값 → 돌아갈 경로(허용 목록 밖이면 기본 `/settings`). */
export function resolveCreditReturnTo(value: unknown): string {
  return sanitizeCreditReturnTo(value) ?? CREDIT_RETURN_DEFAULT;
}

/** 허용 목록의 자기 속성만(`"constructor"` 같은 프로토타입 이름은 기본값으로). */
function targetOf(returnTo: string): { backLabel: string; buttonLabel: string } | null {
  return Object.prototype.hasOwnProperty.call(RETURN_TARGETS, returnTo) ? (RETURN_TARGETS[returnTo] ?? null) : null;
}

export function creditReturnBack(returnTo: string): { to: string; label: string } {
  const target = targetOf(returnTo);
  return target ? { to: returnTo, label: target.backLabel } : { to: CREDIT_RETURN_DEFAULT, label: "설정" };
}

export function creditReturnButtonLabel(returnTo: string): string {
  return targetOf(returnTo)?.buttonLabel ?? "설정으로";
}

/** 12B 주소(설정 행·다시 시도). returnTo는 허용 목록 경로만 붙는다(`/`는 쿼리에서 그대로 쓸 수 있는 글자). */
export function creditChargePath(returnTo: string): string {
  return `/billing/credits?returnTo=${resolveCreditReturnTo(returnTo)}`;
}

interface StoredEntry {
  returnTo: string;
  savedAt: number;
}

type Store = Record<string, StoredEntry>;

function readStore(storage: Storage): Store {
  try {
    const raw = storage.getItem(CREDIT_RETURN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const store: Store = {};
    for (const [orderId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof entry !== "object" || entry === null) continue;
      const { returnTo, savedAt } = entry as Record<string, unknown>;
      if (typeof returnTo === "string" && typeof savedAt === "number") store[orderId] = { returnTo, savedAt };
    }
    return store;
  } catch {
    return {};
  }
}

function writeStore(storage: Storage, store: Store): void {
  try {
    if (Object.keys(store).length === 0) storage.removeItem(CREDIT_RETURN_STORAGE_KEY);
    else storage.setItem(CREDIT_RETURN_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // 저장 공간이 막혀 있으면(사파리 개인 정보 보호 모드 등) 기본 경로로 돌아간다.
  }
}

function pruned(store: Store, now: number): Store {
  const next: Store = {};
  for (const [orderId, entry] of Object.entries(store)) {
    if (now - entry.savedAt <= CREDIT_RETURN_TTL_MS) next[orderId] = entry;
  }
  return next;
}

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** 결제창을 열기 직전에 남긴다. 만료된 항목은 이때 정리한다. */
export function rememberCreditReturn(orderId: string, returnTo: string, now = Date.now(), storage = sessionStore()): void {
  if (!storage) return;
  const safe = sanitizeCreditReturnTo(returnTo);
  if (!safe) return;
  const store = pruned(readStore(storage), now);
  store[orderId] = { returnTo: safe, savedAt: now };
  writeStore(storage, store);
}

/** 결과 화면에서 꺼낸다(지우지 않음 — 새로고침에도 같은 곳으로). 없거나 만료면 기본 `/settings`. */
export function recallCreditReturn(orderId: string | null, now = Date.now(), storage = sessionStore()): string {
  if (!storage || !orderId) return CREDIT_RETURN_DEFAULT;
  const entry = pruned(readStore(storage), now)[orderId];
  return entry ? resolveCreditReturnTo(entry.returnTo) : CREDIT_RETURN_DEFAULT;
}

/** 결과를 보고 화면을 떠날 때 지운다. */
export function forgetCreditReturn(orderId: string | null, storage = sessionStore()): void {
  if (!storage || !orderId) return;
  const store = readStore(storage);
  if (!(orderId in store)) return;
  delete store[orderId];
  writeStore(storage, store);
}
