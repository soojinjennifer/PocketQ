import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CheckoutConsentList } from "./CheckoutConsentList";

describe("CheckoutConsentList — 약관 링크(정책 2026-12 P1b 5번)", () => {
  it("약관 행은 v1.2 표기와 개정 약관 전문(/terms-v1.2.html)을 새 탭으로 연다", () => {
    render(
      <CheckoutConsentList
        value={{ recurring: false, termsRefund: false }}
        onChange={() => undefined}
        hintId="checkout-hint"
      />,
    );
    expect(
      screen.getByRole("checkbox", { name: "(필수) 이용약관·환불정책에 동의합니다 (v1.2)" }),
    ).not.toBeChecked();
    const link = screen.getByRole("link", { name: "이용약관 보기 (새 탭)" });
    expect(link).toHaveAttribute("href", "/terms-v1.2.html");
    expect(link).toHaveAttribute("target", "_blank");
  });
});
