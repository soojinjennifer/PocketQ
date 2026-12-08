import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TitledPage, type TitledPageWidth } from "./TitledPage";

describe("TitledPage", () => {
  it("h1(Title 1 가운데) → h2 섹션 제목(Title 3) → 콘텐츠 순서, 섹션은 h2 이름의 region", () => {
    render(
      <TitledPage title="구독 결제" sectionTitle="구독 관리" width="checkout">
        <h3>카드</h3>
      </TitledPage>,
    );
    const h1 = screen.getByRole("heading", { level: 1, name: "구독 결제" });
    expect(h1).toHaveClass("text-[28px]", "leading-[34px]", "font-bold");
    expect(h1.parentElement).toHaveClass("text-center");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);

    const h2 = screen.getByRole("heading", { level: 2, name: "구독 관리" });
    expect(h2).toHaveClass("text-label-primary", "text-[20px]", "leading-[25px]", "font-[590]");
    const region = screen.getByRole("region", { name: "구독 관리" });
    expect(region.tagName).toBe("SECTION");
    expect(region.firstElementChild).toBe(h2);
    expect(h2.nextElementSibling).toBe(screen.getByRole("heading", { level: 3, name: "카드" }));
    // 섹션 제목 → 콘텐츠 12px(Q-15), 본문 묶음 gap 24.
    expect(region).toHaveClass("flex", "flex-col", "gap-3");
    expect(region.parentElement).toHaveClass("flex", "w-full", "flex-col", "items-center", "gap-6");
    // DOM 순서: h1 묶음 → 섹션.
    expect(region.previousElementSibling).toBe(h1.parentElement);
  });

  it.each<[TitledPageWidth, readonly string[]]>([
    ["flow", ["w-full", "max-w-[560px]"]],
    ["history", ["w-full", "max-w-[720px]"]],
    ["checkout", ["w-full", "max-w-[600px]", "lg:max-w-[1040px]"]],
    ["wide", ["w-full", "max-w-[1040px]"]],
  ])("width=%s 폭 클래스는 섹션 제목과 콘텐츠가 같이 쓴다", (width, classes) => {
    render(
      <TitledPage title="제목" sectionTitle="섹션" width={width}>
        <p>내용</p>
      </TitledPage>,
    );
    const region = screen.getByRole("region", { name: "섹션" });
    expect(region).toHaveClass(...classes);
    expect(screen.getByText("내용").parentElement).toBe(region);
  });

  it("sectionTitle이 없으면 h2·region 없이 같은 폭 묶음에 콘텐츠만", () => {
    render(
      <TitledPage title="설정" width="wide">
        <p>내용</p>
      </TitledPage>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "설정" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    const wrapper = screen.getByText("내용").parentElement;
    expect(wrapper?.tagName).toBe("DIV");
    expect(wrapper).toHaveClass("w-full", "max-w-[1040px]", "flex", "flex-col", "gap-3");
  });
});
