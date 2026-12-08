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

describe("InfoRows wrap 행(Q-12, 긴 서버 문장)", () => {
  it("wrap 행은 sm 이상에서도 값 줄바꿈(nowrap 없음), 다른 행은 기존 클래스 그대로", () => {
    render(
      <InfoRows
        rows={[
          { label: "플랜", value: "Basic" },
          { label: "해지 방법", value: "마이페이지 > 설정에서 언제든 해지할 수 있어요.", wrap: true },
        ]}
      />,
    );
    const plain = screen.getByText("Basic");
    expect(plain).toHaveClass("sm:whitespace-nowrap", "sm:shrink-0");
    expect(plain).not.toHaveClass("wrap-anywhere");
    expect(screen.getByText("플랜")).toHaveClass("sm:flex-1");

    const long = screen.getByText("마이페이지 > 설정에서 언제든 해지할 수 있어요.");
    expect(long).toHaveClass("min-w-0", "flex-1", "text-right", "break-keep", "wrap-anywhere");
    expect(long).not.toHaveClass("sm:whitespace-nowrap", "sm:shrink-0", "sm:flex-none");
    const label = screen.getByText("해지 방법");
    expect(label).toHaveClass("shrink-0");
    expect(label).not.toHaveClass("sm:flex-1");
  });
});
