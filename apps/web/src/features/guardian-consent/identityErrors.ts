import { ApiError } from "../../shared/api/ApiError";

/**
 * 본인확인 시작·완료 오류 → 화면이 할 일.
 * nameMismatch: 본인확인한 이름이 학생이 적은 보호자 이름과 다름(Figma 없음, 임시 문구).
 * verified: 이미 확인됨 / stale: 링크 상태가 바뀜(다시 조회) / notAdult·unavailable·failed: 안내(Figma ID-4·ID-5·ID-3).
 */
export type IdentityFailure = "verified" | "stale" | "notAdult" | "nameMismatch" | "unavailable" | "limited" | "failed";

export function identityFailureOf(error: unknown): IdentityFailure {
  if (!(error instanceof ApiError)) return "unavailable";
  if (error.details?.["reason"] === "identity_already_verified") return "verified";
  switch (error.code) {
    case "guardian_not_adult":
      return "notAdult";
    case "guardian_name_mismatch":
      return "nameMismatch";
    case "rate_limited":
      return "limited";
    case "identity_not_verified":
    case "identity_verification_expired":
      return "failed";
    case "guardian_token_invalid":
    case "guardian_token_expired":
    case "conflict":
      return "stale";
    default:
      return "unavailable";
  }
}
