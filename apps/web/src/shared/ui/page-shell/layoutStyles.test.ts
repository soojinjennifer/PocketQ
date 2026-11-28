import { describe, expect, it } from "vitest";
import { FOOTNOTE, TITLE3, TWO_COLUMN_EQUAL, WIDE_CONTENT } from "./layoutStyles";

describe("layoutStyles (결제 Phase 3)", () => {
  it("TWO_COLUMN_EQUAL은 보호자 동의 화면의 기존 리터럴과 같은 클래스 조합이다", () => {
    expect(TWO_COLUMN_EQUAL).toBe("grid w-full max-w-[1040px] grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start");
    expect(TWO_COLUMN_EQUAL).toContain(WIDE_CONTENT);
  });

  it("TITLE3 20/25 590 primary, FOOTNOTE 13/18 secondary", () => {
    expect(TITLE3).toBe("text-label-primary text-[20px] leading-[25px] font-[590]");
    expect(FOOTNOTE).toBe("text-label-secondary text-[13px] leading-[18px]");
  });
});
