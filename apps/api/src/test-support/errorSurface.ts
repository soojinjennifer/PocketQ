/**
 * 오류 객체의 메시지·스택·모든 자기 속성(열거·비열거)·cause를 한 문자열로 모은다.
 * 비밀(키·수신 주소·토큰/링크) 무누출 단언용 — 이 문자열 어디에도 비밀이 없어야 한다.
 */
export function errorSurface(error: unknown): string {
  if (!(error instanceof Error)) return JSON.stringify(error) ?? String(error);
  const parts: string[] = [String(error), JSON.stringify(error)];
  for (const key of Object.getOwnPropertyNames(error)) {
    const value: unknown = (error as unknown as Record<string, unknown>)[key];
    parts.push(`${key}=${typeof value === "string" ? value : JSON.stringify(value)}`);
  }
  parts.push(`cause=${String(error.cause)}`);
  return parts.join("\n");
}
