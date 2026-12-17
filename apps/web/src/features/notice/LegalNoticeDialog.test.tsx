import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LegalNoticeBanner } from "./LegalNoticeBanner";
import { LegalNoticeDialog } from "./LegalNoticeDialog";
import { LegalNoticeSettingsRow } from "./LegalNoticeSettingsRow";
import { TERMS_V1_2_NOTICE } from "./legalNotices";

// 설정 메뉴 행은 실제 고지 목록을 쓴다 — 테스트 setup이 비운 목록을 되돌린다.
vi.unmock("./legalNotices");

const UPCOMING = { notice: TERMS_V1_2_NOTICE, phase: "upcoming" as const };
const EFFECTIVE = { notice: TERMS_V1_2_NOTICE, phase: "effective" as const };
const TITLE = "이용약관·개인정보처리방침이 바뀌어요";
const SUBTITLE_UPCOMING = "2026년 12월 30일부터 새 이용약관(v1.2)과 개인정보처리방침(v1.1)이 시행돼요.";
const SUBTITLE_EFFECTIVE = "2026년 12월 30일부터 새 이용약관(v1.2)과 개인정보처리방침(v1.1)이 시행되고 있어요.";
const LINE_1 = "· 월정액 Basic과 선불 충전의 요금, 환불 기준을 정했어요.";
const LINE_2 = "· 결제 정보와 보호자 정보를 처리하는 내용을 더했어요.";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("LegalNoticeDialog (Figma 595:1268)", () => {
  it("제목·부제·안내 상자 두 줄·Footnote·확인 버튼 하나, X 없음, 확인 버튼에 포커스", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(screen.getByText(SUBTITLE_UPCOMING)).toBeInTheDocument();
    expect(screen.getByText(LINE_1)).toBeInTheDocument();
    expect(screen.getByText(LINE_2)).toBeInTheDocument();
    expect(screen.getByText("링크는 새 탭에서 열려요.")).toBeInTheDocument();
    expect(dialog.querySelector("ul, li")).toBeNull();
    expect(screen.queryByRole("button", { name: "닫기" })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "확인했어요" })).toHaveFocus();
  });

  it("대화상자 설명은 부제 + 안내 상자(버튼으로 바로 가도 내용을 읽는다)", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(`${SUBTITLE_UPCOMING} ${LINE_1} ${LINE_2}`);
  });

  it("Escape로 닫히지 않고, 확인했어요를 누르면 onAcknowledge", () => {
    const onAcknowledge = vi.fn();
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={onAcknowledge} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onAcknowledge).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "확인했어요" }));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
  });

  it("문서 링크는 MenuRow 3행 — 순서대로, 새 탭 + noopener", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => [link.textContent?.replace(/\s+/g, " ").trim(), link.getAttribute("href")])).toEqual([
      ["바뀐 내용 비교 보기 (새 탭)", "/terms-v1.2-changes.html"],
      ["이용약관 전문 (새 탭)", "/terms-v1.2.html"],
      ["개인정보처리방침 전문 (새 탭)", "/privacy-v1.1.html"],
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
    }
  });

  it("시행일 뒤에는 '시행되고 있어요' 부제", () => {
    render(<LegalNoticeDialog active={EFFECTIVE} onAcknowledge={vi.fn()} />);
    expect(screen.getByText(SUBTITLE_EFFECTIVE)).toBeInTheDocument();
  });
});

describe("LegalNoticeBanner (Figma 595:1500)", () => {
  it("닫기 없이 문구 + Glass pill '자세히 보기' — 누르면 비교 페이지를 새 탭(noopener)으로", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<LegalNoticeBanner active={UPCOMING} />);
    expect(screen.getByRole("status")).toHaveTextContent("이용약관·개인정보처리방침 개정 안내 · 12월 30일 시행");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "자세히 보기 (새 탭)" }));
    expect(open).toHaveBeenCalledWith("/terms-v1.2-changes.html", "_blank", "noopener,noreferrer");
  });

  it("시행 뒤에는 '12월 30일부터 시행 중'", () => {
    render(<LegalNoticeBanner active={EFFECTIVE} />);
    expect(screen.getByRole("status")).toHaveTextContent("이용약관·개인정보처리방침 개정 안내 · 12월 30일부터 시행 중");
  });
});

describe("LegalNoticeSettingsRow (Figma 595:1571)", () => {
  function renderRow() {
    return render(
      <MemoryRouter>
        <LegalNoticeSettingsRow />
      </MemoryRouter>,
    );
  }

  it("노출 시작 1초 전에는 렌더링 없음", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T17:59:59+09:00"));
    expect(renderRow().container).toBeEmptyDOMElement();
  });

  it("노출 시작 뒤: 라벨·값 '12월 30일 시행'·쉐브론, 비교 페이지 새 탭", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T18:00:00+09:00"));
    renderRow();
    const link = screen.getByRole("link", { name: "약관·개인정보처리방침 개정 안내 (새 탭) 12월 30일 시행" });
    expect(link).toHaveAttribute("href", "/terms-v1.2-changes.html");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.querySelector("img")).not.toBeNull();
  });
});
