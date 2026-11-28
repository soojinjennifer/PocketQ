/**
 * 화면·로그용 마스킹(L1_BILLING §4.4·§4.5·§6.4). 전체 이메일·이름·카드번호·키를 응답이나 로그에 싣지 않는다.
 */

/** "홍길동" → "홍*동", "김철" → "김*", "A" → "*". */
export function maskName(name: string): string {
  const chars = [...name.trim()];
  if (chars.length <= 1) return "*";
  if (chars.length === 2) return `${chars[0]}*`;
  return `${chars[0]}${"*".repeat(chars.length - 2)}${chars[chars.length - 1]}`;
}

/** "parent@example.com" → "pa****@example.com". 로컬 부분 앞 2글자(1글자면 1글자)만 남긴다. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const keep = local.length <= 2 ? 1 : 2;
  return `${local.slice(0, keep)}${"*".repeat(Math.max(local.length - keep, 2))}@${domain}`;
}

/** 토스 카드 번호(이미 일부 마스킹됨, 예 "43301234****123*") → 끝 4자리만 "****123*". */
export function maskCardNumber(number: string | null | undefined): string | null {
  if (typeof number !== "string") return null;
  const compact = number.replace(/[\s-]/g, "");
  if (compact.length < 4) return null;
  return `****${compact.slice(-4)}`;
}

/** 로그용: 임의 식별값의 앞 4자(Apple otid는 6자)만 남긴다(customerKey 불일치 경고 등). */
export function maskForLog(value: string, keep = 4): string {
  if (value.length <= keep) return "****";
  return `${value.slice(0, keep)}****`;
}

/** 보호자 이름 대조용 정규화(Q-O4): NFC, 모든 공백 제거. */
export function normalizeNameForCompare(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, "");
}
