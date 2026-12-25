/**
 * 오답노트(진단 저장·조회)를 이 사용자에게 켤지 판정한다. 전체 스위치가 켜져 있거나, 먼저 켜 둔 계정 목록에 있으면 true.
 * 목록 비교는 대소문자를 구분하지 않는다(Supabase user id는 소문자 UUID).
 */
export function createDiagnosisPersistGate(enabledForAll: boolean, userIds: readonly string[]) {
  const allowed = new Set(userIds.map((id) => id.toLowerCase()));
  return {
    /** 한 명에게라도 켜져 있는가(테이블 탐지 여부). */
    anyEnabled: enabledForAll || allowed.size > 0,
    isEnabledFor: (userId: string): boolean => enabledForAll || allowed.has(userId.toLowerCase()),
  };
}
