import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { InfoRows } from "./InfoRows";

const originalWidth = window.innerWidth;

afterEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalWidth,
  });
});

describe("InfoRows", () => {
  it("375px 폭(휴대폰): 이름은 줄지 않고 값이 남은 폭에서 줄바꿈, sm 이상에서만 값 한 줄", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 375 });
    render(<InfoRows rows={[{ label: "학생", value: "새싹 · st****@example.com" }]} />);

    const dt = screen.getByText("학생");
    const dd = screen.getByText("새싹 · st****@example.com");
    expect(dt.tagName).toBe("DT");
    expect(dd.tagName).toBe("DD");
    // 기본(375px): dt shrink-0, dd min-w-0 flex-1 → 값이 줄어들며 줄바꿈된다(whitespace-nowrap은 sm에서만).
    expect(dt).toHaveClass("shrink-0", "sm:min-w-0", "sm:flex-1");
    expect(dd).toHaveClass(
      "min-w-0",
      "flex-1",
      "text-right",
      "break-keep",
      "sm:flex-none",
      "sm:shrink-0",
      "sm:whitespace-nowrap",
    );
    expect(dd).not.toHaveClass("whitespace-nowrap", "shrink-0");
  });
});
