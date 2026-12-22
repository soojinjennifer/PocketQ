import { describe, expect, it } from "vitest";
import { deriveDiagnosisStatus } from "./deriveDiagnosisStatus";

describe("deriveDiagnosisStatus", () => {
  it.each([
    [2, false, true, "recheck"],
    [null, true, true, "recheck"],
    [null, false, true, "recheck"],
    [null, true, false, "answer_with_notes"],
    [2, true, false, "answer_with_notes"],
    [2, false, false, "stalled"],
    [null, false, false, "no_stall"],
  ] as const)("stallLine=%s, reached=%s, low=%s → %s", (stallLine, reachedAnswerWithNotes, isLowConfidence, expected) => {
    expect(deriveDiagnosisStatus({ stallLine, reachedAnswerWithNotes, isLowConfidence })).toBe(expected);
  });
});
