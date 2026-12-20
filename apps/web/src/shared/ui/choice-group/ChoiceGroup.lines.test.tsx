import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChoiceGroup } from "./ChoiceGroup";

/** 크레딧 충전권(BILL-12B `602:3112`) 두 줄 설명 — 추가형. 문자열 설명 DOM은 그대로다. */
describe("ChoiceGroup card — 배열 설명", () => {
  function renderCard() {
    render(
      <>
        <h1 id="t">충전권</h1>
        <ChoiceGroup
          variant="card"
          labelledBy="t"
          value={null}
          onChange={() => {}}
          options={[
            { value: "a", title: "10문제", description: "10,000원 · 100크레딧" },
            { value: "b", title: "32문제", description: ["30,000원 ·", "300크레딧 + 보너스 20크레딧"] },
            { value: "c", title: "빈 줄", description: [] },
          ]}
        />
      </>,
    );
  }

  it("줄마다 block span(가운데), 접근 가능한 이름은 띄어 읽힌다, 카드 높이 84 그대로", () => {
    renderCard();
    const radio = screen.getByRole("radio", { name: "32문제 30,000원 · 300크레딧 + 보너스 20크레딧" });
    const option = radio.nextElementSibling;
    expect(option).toHaveClass("h-[84px]");
    const [, description] = Array.from(option?.children ?? []);
    expect(description).toHaveClass("text-label-secondary", "text-[13px]", "leading-[18px]", "text-center");
    const lines = Array.from(description?.children ?? []);
    expect(lines.map((line) => line.textContent)).toEqual(["30,000원 ·", "300크레딧 + 보너스 20크레딧"]);
    for (const line of lines) expect(line).toHaveClass("block", "whitespace-nowrap");
  });

  it("문자열 설명은 기존 DOM(span 하나, 줄 span 없음), 빈 배열은 설명 없음", () => {
    renderCard();
    const option = screen.getByRole("radio", { name: "10문제 10,000원 · 100크레딧" }).nextElementSibling;
    expect(option?.innerHTML).toBe(
      '<span class="text-label-primary text-[20px] leading-[28px] font-bold whitespace-nowrap">10문제</span> ' +
        '<span class="text-label-secondary text-[13px] leading-[18px] whitespace-nowrap">10,000원 · 100크레딧</span>',
    );
    const empty = screen.getByRole("radio", { name: "빈 줄" }).nextElementSibling;
    expect(empty?.children).toHaveLength(1);
  });
});
