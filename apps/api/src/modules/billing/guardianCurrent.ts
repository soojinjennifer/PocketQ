import type { GuardianConsentCurrentResponse } from "shared-types";
import type { GuardianConsentRecord, GuardianConsentRepository } from "../../infrastructure/persistence/guardianConsentRepository";
import { maskName } from "./maskers";

export const GUARDIAN_RESEND_COOLDOWN_MS = 60_000;

export function isExpiredPending(record: GuardianConsentRecord, now: Date): boolean {
  return record.status === "pending" && record.tokenExpiresAt.getTime() <= now.getTime();
}

/** 가장 최근 동의 요청 → 학생 화면 응답(구독·충전 공통). 만료된 pending은 expired로 바꾼다. */
export async function guardianCurrentResponse(
  guardianRepo: Pick<GuardianConsentRepository, "markExpired">,
  latest: GuardianConsentRecord,
  now: Date,
): Promise<GuardianConsentCurrentResponse> {
  let status = latest.status;
  if (isExpiredPending(latest, now)) {
    await guardianRepo.markExpired(latest.id);
    status = "expired";
  }
  return {
    status,
    guardianNameMasked: maskName(latest.guardianName),
    ...(latest.guardianContactMasked ? { contactMasked: latest.guardianContactMasked } : {}),
    relation: latest.guardianRelation,
    requestedAt: (latest.lastSentAt ?? latest.createdAt).toISOString(),
    ...(latest.decidedAt ? { decidedAt: latest.decidedAt.toISOString() } : {}),
    ...(status === "pending" ? { expiresAt: latest.tokenExpiresAt.toISOString() } : {}),
    ...(status === "pending" && latest.lastSentAt
      ? { resendAvailableAt: new Date(latest.lastSentAt.getTime() + GUARDIAN_RESEND_COOLDOWN_MS).toISOString() }
      : {}),
  };
}
