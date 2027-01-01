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
const TITLE = "유료 서비스 출시와 약관 개정 안내";
const MEMBER_LINE =
  "기존 회원에게 자동으로 요금이 청구되지는 않습니다. 기존 회원에게는 이용약관의 중요한 변경 사항이 2027년 1월 22일부터 적용됩니다.";
const SUBTITLE_UPCOMING = `크레딧 충전은 2026년 12월 30일에 시작했습니다. 2027년 1월 15일까지는 모든 회원이 지금처럼 무료로 이용할 수 있고, 2027년 1월 16일부터는 무료 체험이 끝난 회원이 AI 풀이를 이용하려면 크레딧이 필요합니다. 만 19세 미만 회원의 충전은 보호자 본인확인 준비가 늦어져, 시작일이 정해지면 따로 알려 드립니다. Basic 월정액은 시작일이 정해지면 따로 알려 드립니다. 일정이 바뀌면 다시 알려 드립니다. ${MEMBER_LINE}`;
const SUBTITLE_EFFECTIVE = `크레딧 충전은 2026년 12월 30일에 시작했습니다. 2027년 1월 15일까지는 모든 회원이 지금처럼 무료로 이용할 수 있고, 2027년 1월 16일부터는 무료 체험이 끝난 회원이 AI 풀이를 이용하려면 크레딧이 필요합니다. 만 19세 미만 회원의 충전은 보호자 본인확인 준비가 늦어져, 시작일이 정해지면 따로 알려 드립니다. Basic 월정액은 시작일이 정해지면 따로 알려 드립니다. 일정이 바뀌면 다시 알려 드립니다. ${MEMBER_LINE}`;
/** 공지문 `docs/legal/NOTICE_2026-12-22.md` §1 주요 내용 1~5의 요약. */
const LINES = [
  "Basic 월 27,000원과 앞으로 제공할 크레딧 충전 상품의 이용·결제 조건을 안내합니다.",
  "Basic 중도해지·미사용 환불과 미사용 유상 크레딧 환불 절차를 마련합니다. 별도 환불 수수료는 없습니다.",
  "미성년자 결제에는 법정대리인 동의 절차를 적용하고, 만 19세 미만 회원의 충전을 시작하는 날부터 보호자 본인확인을 코리아포트원과 KG이니시스에 위탁합니다.",
  "개인정보 처리 목적·보유 기간·위탁·국외 이전 내용을 구체적으로 안내합니다.",
  "2026년 12월 30일부터 '봐 주세요' 진단 결과를 저장해 오답노트로 모아 보여 드립니다.",
  "만 14세 미만 가입은 2027년 1월 15일부터 법정대리인 동의·확인 절차를 거쳐 제공할 예정입니다.",
];
const BANNER_UPCOMING = "무료 이용 1월 15일까지 · 약관 개정은 기존 회원 1월 22일 적용";
const BANNER_EFFECTIVE = "무료 이용 1월 15일까지 · 약관 개정은 기존 회원 1월 22일 적용";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("LegalNoticeDialog (Figma 595:1268)", () => {
  it("제목·부제·안내 상자 번호 목록·Footnote·확인 버튼 하나, X 없음, 확인 버튼에 포커스", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(screen.getByText(SUBTITLE_UPCOMING)).toBeInTheDocument();
    const list = dialog.querySelector("ol");
    expect(list).toHaveClass("list-decimal", "list-outside");
    expect([...(list?.children ?? [])].map((item) => item.textContent)).toEqual(LINES);
    expect(screen.getByText("링크는 새 탭에서 열립니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "닫기" })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    // 길어진 팝업은 화면 밖 버튼 대신 제목에 첫 포커스(정책 개편 P0 사후 검수).
    expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
  });

  it("대화상자 설명은 부제 + 안내 상자(버튼으로 바로 가도 내용을 읽는다)", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(`${SUBTITLE_UPCOMING} ${LINES.join(" ")}`);
  });

  it("크레딧 충전 시작일(12/30)·무료 이용 기한(1/15)·만 19세 미만 시작일 미정·1/22 기존 회원 적용일과 자동 청구 없음을 밝히고, 고지 확인을 '동의'로 부르지 않는다", () => {
    for (const active of [UPCOMING, EFFECTIVE]) {
      const { unmount } = render(<LegalNoticeDialog active={active} onAcknowledge={vi.fn()} />);
      const dialog = screen.getByRole("dialog", { name: TITLE });
      expect(dialog).toHaveTextContent("크레딧 충전은 2026년 12월 30일에 시작했습니다");
      expect(dialog).toHaveTextContent("2027년 1월 15일까지는 모든 회원이 지금처럼 무료로");
      expect(dialog).toHaveTextContent("만 19세 미만 회원의 충전은 보호자 본인확인 준비가 늦어져, 시작일이 정해지면");
      // 시작일이 미정인데 옛 시작일(1/2)이 팝업 어디에도 남지 않는다.
      expect(dialog).not.toHaveTextContent("1월 2일");
      expect(dialog).not.toHaveTextContent("12월 30일부터 Basic");
      expect(dialog).toHaveTextContent("2027년 1월 22일");
      expect(dialog).toHaveTextContent("자동으로 요금이 청구되지는 않습니다");
      // 동의라는 말은 법정대리인 동의 절차 안내에만 나온다(제목·부제·버튼·링크에는 없음).
      expect(screen.getByRole("heading", { name: TITLE })).not.toHaveTextContent("동의");
      expect(screen.getByText(active.notice.subtitle[active.phase])).not.toHaveTextContent("동의");
      for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("link")]) {
        expect(control).not.toHaveTextContent("동의");
      }
      unmount();
    }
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

  it("문서 링크는 MenuRow 4행(비교 2 + 개정 전문 2) — 순서대로, 새 탭 + noopener", () => {
    render(<LegalNoticeDialog active={UPCOMING} onAcknowledge={vi.fn()} />);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => [link.textContent?.replace(/\s+/g, " ").trim(), link.getAttribute("href")])).toEqual([
      ["이용약관 바뀐 내용 비교 보기 (새 탭)", "/terms-v1.2-changes.html"],
      ["개인정보처리방침 바뀐 내용 보기 (새 탭)", "/privacy-v1.1-changes.html"],
      ["개정 이용약관 전문 (새 탭)", "/terms-v1.2.html"],
      ["개정 개인정보처리방침 전문 (새 탭)", "/privacy-v1.1.html"],
    ]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");
    }
  });

  it("12/30 뒤에는 '제공하고 있어요' 부제", () => {
    render(<LegalNoticeDialog active={EFFECTIVE} onAcknowledge={vi.fn()} />);
    expect(screen.getByText(SUBTITLE_EFFECTIVE)).toBeInTheDocument();
  });
});

describe("LegalNoticeBanner (Figma 595:1500)", () => {
  it("닫기 없이 문구 + Glass pill '자세히 보기' — 누르면 비교 페이지를 새 탭(noopener)으로", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<LegalNoticeBanner active={UPCOMING} />);
    expect(screen.getByRole("status")).toHaveTextContent(BANNER_UPCOMING);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "자세히 보기 (새 탭)" }));
    expect(open).toHaveBeenCalledWith("/terms-v1.2-changes.html", "_blank", "noopener,noreferrer");
  });

  it("12/30 뒤에도 같은 문구", () => {
    render(<LegalNoticeBanner active={EFFECTIVE} />);
    expect(screen.getByRole("status")).toHaveTextContent(BANNER_EFFECTIVE);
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

  it("노출 시작 뒤: 라벨·값 '1월 22일 적용'·쉐브론, 비교 페이지 새 탭", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T18:00:00+09:00"));
    renderRow();
    const link = screen.getByRole("link", { name: "약관·개인정보처리방침 개정 안내 (새 탭) 1월 22일 적용" });
    expect(link).toHaveAttribute("href", "/terms-v1.2-changes.html");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.querySelector("img")).not.toBeNull();
  });
});
