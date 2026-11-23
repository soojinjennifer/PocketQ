import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { SettingsButton } from "./SettingsButton";

describe("SettingsButton", () => {
  it("접근 가능한 이름은 보이는 글자 '설정', /settings로 간다, 아이콘 자리는 장식", () => {
    const { container } = render(
      <MemoryRouter>
        <SettingsButton />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "설정" });
    expect(link).toHaveAttribute("href", "/settings");
    expect(link).not.toHaveAttribute("aria-label");
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });
});
