import { ApiError } from "../../shared/api/ApiError";

/**
 * 본인확인 시작·완료 오류 → 화면이 할 일.
 * verified: 이미 확인됨 / stale: 링크 상태가 바뀜(다시 조회) / notAdult·unavailable·failed: 안내(Figma ID-4·ID-5·ID-3).
 */
export type IdentityFailure = "verified" | "stale" | "notAdult" | "unavailable" | "limited" | "failed";

export function identityFailureOf(error: unknown): IdentityFailure {
  if (!(error instanceof ApiError)) return "unavailable";
  if (error.details?.["reason"] === "identity_already_verified") return "verified";
  switch (error.code) {
    case "guardian_not_adult":
      return "notAdult";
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
