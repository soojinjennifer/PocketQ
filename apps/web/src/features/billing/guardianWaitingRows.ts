import type { GuardianConsentCurrentResponse } from "shared-types";
import { formatKstMonthDayTime } from "../../shared/lib/format/billingFormat";
import type { InfoRowItem } from "../../shared/ui/info-row/InfoRows";
import { relationShortLabel } from "./guardianStatusLabel";

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * 정보 행 4개(보호자 "김*희 (모)" · 보낸 곳 · 요청 일시 · 링크 만료, Figma 5B `507:3128`). 서버 값은 런타임 검사 없이 오므로
 * 문자열일 때만 쓰고, 없거나 형식이 다르면 그 행(관계는 괄호 부분)만 뺀다. 날짜는 KST "M월 D일 HH:MM".
 */
export function guardianWaitingRows(
  current: GuardianConsentCurrentResponse | null,
): InfoRowItem[] {
  if (!current) return [];
  const name = nonEmptyString(current.guardianNameMasked);
  const relation = relationShortLabel(current.relation);
  const contact = nonEmptyString(current.contactMasked);
  const requestedAt = nonEmptyString(current.requestedAt);
  const expiresAt = nonEmptyString(current.expiresAt);
  return [
    ...(name ? [{ label: "보호자", value: relation ? `${name} (${relation})` : name }] : []),
    ...(contact ? [{ label: "보낸 곳", value: contact }] : []),
    ...(requestedAt ? [{ label: "요청 일시", value: formatKstMonthDayTime(requestedAt) }] : []),
    ...(expiresAt ? [{ label: "링크 만료", value: formatKstMonthDayTime(expiresAt) }] : []),
  ];
}
