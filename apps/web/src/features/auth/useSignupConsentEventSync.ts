import type { User } from "@supabase/supabase-js";
import { useEffect } from "react";
import { CONSENT_CUTOVER_AT, hasConsentedToVersion, CONSENT_VERSION_FROM_CUTOVER } from "validation";
import { requestSignupConsentSync } from "../../shared/api/consents";

const CUTOVER_MS = Date.parse(CONSENT_CUTOVER_AT);
/** 이 탭에서 이미 요청한 (사용자, 동의 시각). 같은 동의로 화면마다 다시 부르지 않는다. 서버도 멱등이다. */
const requested = new Set<string>();
const defaultNow = () => new Date();

/**
 * 개정본(12/30~) 가입 동의를 서버 동의 이력(`consent_events`)에 남기게 한다(POLICY §5 — `user_metadata`는 캐시일 뿐이다).
 * 가입 폼·동의 게이트 어느 쪽에서 동의했든, 보호 화면에 처음 들어올 때 서버에 알린다. 서버는 이 계정의 메타데이터를 직접 다시 읽고,
 * 시행 시각 전 동의·구버전 동의는 기록하지 않는다. 지금 시각과 동의 시각이 모두 시행 시각 이후일 때만 부른다. 실패는 무시한다(다음 진입 때 다시).
 */
export function useSignupConsentEventSync(user: User | null, enabled: boolean, now: () => Date = defaultNow): void {
  const userId = user?.id ?? null;
  const metadata: unknown = user?.user_metadata;
  const agreedAtValue = typeof metadata === "object" && metadata !== null ? (metadata as Record<string, unknown>)["terms_agreed_at"] : undefined;
  const agreedAt = typeof agreedAtValue === "string" ? agreedAtValue : null;
  const revised = hasConsentedToVersion(metadata, CONSENT_VERSION_FROM_CUTOVER);

  useEffect(() => {
    if (!enabled || !userId || !agreedAt || !revised) return;
    const agreedMs = Date.parse(agreedAt);
    if (!Number.isFinite(agreedMs) || agreedMs < CUTOVER_MS || now().getTime() < CUTOVER_MS) return;
    const key = `${userId}:${agreedAt}`;
    if (requested.has(key)) return;
    requested.add(key);
    requestSignupConsentSync().catch(() => {
      requested.delete(key);
    });
  }, [enabled, userId, agreedAt, revised, now]);
}
