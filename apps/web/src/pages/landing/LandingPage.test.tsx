import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "../../shared/lib/supabase/client";
import { stubIntersectionObserver } from "../../test/youTubeTestUtils";
import { LandingPage } from "./LandingPage";

vi.mock("../../shared/lib/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      signInWithOAuth: vi.fn(),
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
    data: { provider: "kakao", url: "https://example.com/oauth", flowId: "flow-1" },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("LandingPage", () => {
  it("랜드마크와 제목 구조(H1 1개, 섹션 H2 5개)를 갖는다", () => {
    render(<LandingPage />);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "주요 메뉴" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const h2Texts = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(h2Texts).toEqual([
      "학원이나 과외를 계속하는데,“내 풀이 방법이 어디서 막히는지” 알아야 하잖아요.",
      "수학이 어렵기만 한모두를 위한자기주도 수학 공부법",
      "처음부터 다시?아니요, 막힌 곳부터.",
      "오늘 막힌 문제,지금 바로 풀어봐요.",
      "자, 이제 직접 써보세요!",
    ]);
  });

  it("기기 안내 문구를 CTA 근처에 보인다", () => {
    render(<LandingPage />);
    const cta = screen.getByRole("region", { name: /오늘 막힌 문제/ });
    expect(within(cta).getByText("iPad 가로 화면에 최적화되어 있어요")).toBeInTheDocument();
  });

  it("CTA 본문은 동의 기록까지 포함한 수집 항목을 알린다(PRD AUTH-4)", () => {
    render(<LandingPage />);
    const cta = screen.getByRole("region", { name: /오늘 막힌 문제/ });
    expect(within(cta).getByText(/이메일·닉네임·학년과 동의 기록만으로 바로 가입할 수 있습니다!/)).toBeInTheDocument();
    expect(within(cta).getByText(/다운로드 없이 앱처럼 쓸 수 있어요\./)).toBeInTheDocument();
    expect(within(cta).queryByText(/학년만 받아요|학년만으로/)).toBeNull();
  });

  it("GNB는 수풀잉이란? → How it works, 왜 수풀잉? → Why, 사용방법 → How to use로 이동한다", () => {
    const { container } = render(<LandingPage />);
    const nav = screen.getByRole("navigation", { name: "주요 메뉴" });
    const expected = [
      ["수풀잉이란?", "#how", /자기주도 수학 공부법/],
      ["왜 수풀잉?", "#why", /학원이나 과외를 계속하는데/],
      ["사용방법", "#how-to-use", /자, 이제 직접 써보세요!/],
    ] as const;
    for (const [label, href, sectionName] of expected) {
      expect(within(nav).getByRole("link", { name: label })).toHaveAttribute("href", href);
      const target = container.querySelector(href);
      expect(target).toBe(screen.getByRole("region", { name: sectionName }));
    }
    expect(within(nav).getByRole("link", { name: "무료 체험 시작하기" })).toHaveAttribute("href", "#start");
  });

  it("How to use 섹션(CTA 다음·Footer 앞)에 설치 영상 하나를 facade로 그린다", () => {
    render(<LandingPage />);
    const howToUse = screen.getByRole("region", { name: "자, 이제 직접 써보세요!" });
    expect(howToUse).toHaveAttribute("id", "how-to-use");
    expect(within(howToUse).getByText("How to use")).toBeInTheDocument();
    expect(within(howToUse).getAllByRole("button", { name: /영상 재생$/ })).toHaveLength(1);

    const cta = screen.getByRole("region", { name: /오늘 막힌 문제/ });
    const footer = screen.getByRole("contentinfo");
    expect(cta.compareDocumentPosition(howToUse) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(howToUse.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("영상은 maxres 썸네일을 보이고, 포커스 표시는 썸네일 위 장식 span에 그리며, 누르면 nocookie iframe으로 바뀐다", () => {
    const { container } = render(<LandingPage />);
    expect(
      container.querySelector('img[src="https://i.ytimg.com/vi/2RgyXWjlH9I/maxresdefault.jpg"]'),
    ).not.toBeNull();

    const usage = screen.getByRole("button", { name: "수풀잉 설치 영상 재생" });
    expect(usage.lastElementChild).toHaveClass(
      "group-focus-visible:ring-landing-brand-deeper",
      "group-focus-visible:outline-landing-label-on-deep",
    );
    expect(within(usage).getByText("수풀잉 설치 영상")).toHaveClass(
      "bg-landing-brand-deeper/80",
      "text-landing-label-on-deep",
      "rounded-full",
    );

    fireEvent.click(usage);
    expect(screen.getByTitle("수풀잉 설치 영상 (YouTube)")).toHaveAttribute(
      "src",
      expect.stringContaining("youtube-nocookie.com/embed/2RgyXWjlH9I?"),
    );
  });

  it("Footer에 사업자 정보를 한 줄씩 보인다(전자상거래법 표시)", () => {
    render(<LandingPage />);
    const info = within(screen.getByRole("contentinfo")).getByRole("list", { name: "사업자 정보" });
    expect(within(info).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "상호: 주식회사 더그라운드모여",
      "대표자: 안수진",
      "사업자등록번호: 812-88-03709",
      "통신판매업 신고번호: 제2026-서울광진-1298호",
      "주소: 서울특별시 광진구 광나루로 382, 3층 311호(화양동)",
      "전화: 010-8701-8667",
      "이메일: soojin.jennifer@gmail.com",
    ]);
    expect(within(info).getByRole("link", { name: "soojin.jennifer@gmail.com" })).toHaveAttribute(
      "href",
      "mailto:soojin.jennifer@gmail.com",
    );
  });

  it("Footer 법적 고지는 같은 탭 링크(/privacy.html, /terms.html)다", () => {
    render(<LandingPage />);
    const footer = screen.getByRole("contentinfo");
    const privacy = within(footer).getByRole("link", { name: "개인정보처리방침" });
    const terms = within(footer).getByRole("link", { name: "이용약관" });
    expect(privacy).toHaveAttribute("href", "/privacy.html");
    expect(terms).toHaveAttribute("href", "/terms.html");
    expect(privacy).not.toHaveAttribute("target");
    expect(terms).not.toHaveAttribute("target");
    // 토스 포인트 충전 가맹 요건: 로그인 없이 볼 수 있는 크레딧 환불 정책(2026-12-22).
    expect(within(footer).getByRole("link", { name: "크레딧 환불 정책" })).toHaveAttribute("href", "/credit-policy.html");
  });

  it("오너 앱 아이콘(글자 뺀 crop)을 Nav와 Why 카드에 1x/2x로 쓴다", () => {
    const { container } = render(<LandingPage />);
    const icons = Array.from(container.querySelectorAll("img")).filter((img) =>
      (img.getAttribute("src") ?? "").includes("app-icon-40"),
    );
    expect(icons).toHaveLength(2);
    for (const icon of icons) {
      expect(icon.getAttribute("srcset")).toMatch(/app-icon-40\.webp 1x, .*app-icon-80\.webp 2x$/);
    }
    expect(container.querySelector('img[src*="app-icon-120"]')).toBeNull();
  });

  it.each([
    ["카카오로 시작하기", "kakao"],
    ["Google로 시작하기", "google"],
  ] as const)(
    "구버전 기간(12/29 23:59:59 KST): '%s'는 기존 OAuth 흐름을 provider '%s'로 바로 시작한다(복귀 주소 = 서비스 루트)",
    async (label, provider) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-29T23:59:59+09:00"));
      render(<LandingPage />);
      fireEvent.click(screen.getByRole("button", { name: label }));
      await waitFor(() =>
        expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
          provider,
          options: { redirectTo: window.location.origin },
        }),
      );
    },
  );

  it("OAuth 시작이 실패하면 버튼을 다시 풀고 오류를 알린다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T09:00:00+09:00"));
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({
      data: { provider: "google", url: null },
      error: new Error("provider disabled"),
    } as unknown as Awaited<ReturnType<typeof supabase.auth.signInWithOAuth>>);
    render(<LandingPage />);
    const google = screen.getByRole("button", { name: "Google로 시작하기" });
    fireEvent.click(google);
    expect(await screen.findByRole("alert")).toHaveTextContent("provider disabled");
    expect(google).not.toBeDisabled();
  });

  describe("개정본(12/30 00:00 KST~) 사전 동의 단계(A안)", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-30T00:00:00+09:00"));
      window.sessionStorage.clear();
    });

    it("소셜 버튼은 OAuth 대신 사전 동의 대화상자를 연다 — 동의 전에는 계속하기 비활성, X로 닫으면 누른 버튼으로 초점이 돌아온다", async () => {
      render(<LandingPage />);
      const kakao = screen.getByRole("button", { name: "카카오로 시작하기" });
      kakao.focus();
      fireEvent.click(kakao);

      const dialog = await screen.findByRole("dialog", { name: "가입 전에 확인해 주세요" });
      expect(supabase.auth.signInWithOAuth).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "닫기" })).toHaveFocus();
      expect(dialog).toHaveAccessibleDescription("처음 가입하는 경우 아래 내용에 동의해 주세요. 동의 내용은 가입을 마칠 때 기록돼요.");
      const next = screen.getByRole("button", { name: "카카오로 계속하기" });
      expect(next).toBeDisabled();
      expect(screen.getByRole("link", { name: "이미 계정이 있어요" })).toHaveAttribute("href", "/login");

      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(kakao).toHaveFocus();
    });

    it("필수 세 항목 + 나이를 고르면 계속하기 → 사전 동의를 이 탭에 두고 OAuth를 시작한다(AI 처리 선택은 decline 기록)", async () => {
      render(<LandingPage />);
      fireEvent.click(screen.getByRole("button", { name: "Google로 시작하기" }));
      await screen.findByRole("dialog", { name: "가입 전에 확인해 주세요" });

      fireEvent.click(screen.getByRole("radio", { name: /^만 14세 이상이에요/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 이용약관에 동의합니다 (v1.2)" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "(필수) 개인정보 수집·이용에 동의합니다" }));
      fireEvent.click(screen.getByRole("checkbox", { name: /^\(필수\) 계정·학습 기록 저장과 서버 운영/ }));
      const next = screen.getByRole("button", { name: "Google로 계속하기" });
      expect(next).toBeEnabled();
      fireEvent.click(next);

      await waitFor(() =>
        expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
          provider: "google",
          options: { redirectTo: window.location.origin },
        }),
      );
      expect(JSON.parse(window.sessionStorage.getItem("pocketq.pendingSignupConsent") ?? "null")).toEqual({
        policyVersion: "2026-12-30",
        agreedAt: "2026-12-29T15:00:00.000Z",
        overseasAi: "decline",
      });
    });

    it("만 14세 미만을 고르면 준비 중 안내로 바뀌고, 확인하면 연령 선택이 비워진 대화상자로 돌아온다", async () => {
      render(<LandingPage />);
      fireEvent.click(screen.getByRole("button", { name: "카카오로 시작하기" }));
      await screen.findByRole("dialog", { name: "가입 전에 확인해 주세요" });
      fireEvent.click(screen.getByRole("radio", { name: /^만 14세 미만이에요/ }));

      expect(await screen.findByRole("alertdialog", { name: "지금은 만 14세 이상만 가입할 수 있어요" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "확인" }));
      await screen.findByRole("dialog", { name: "가입 전에 확인해 주세요" });
      expect(screen.getByRole("radio", { name: /^만 14세 미만이에요/ })).not.toBeChecked();
      expect(supabase.auth.signInWithOAuth).not.toHaveBeenCalled();
    });
  });

  it("일러스트의 버튼 모양 요소는 실제 버튼이 아니다(탭 순서 제외)", () => {
    render(<LandingPage />);
    expect(screen.queryByRole("button", { name: "봐 주세요" })).toBeNull();
    expect(screen.queryByRole("button", { name: "내 방법으로 계속" })).toBeNull();
    expect(screen.getByRole("img", { name: /진단 예시/ })).toBeInTheDocument();
  });
});

describe("LandingPage 영상 연결(QA M-R2-1)", () => {
  const inSection = (id: string) => (target: Element) => target.closest("section")?.id === id;

  function iframeIn(sectionId: string): HTMLIFrameElement {
    const iframe = document.querySelector(`#${sectionId} iframe`);
    if (!(iframe instanceof HTMLIFrameElement)) throw new Error(`#${sectionId}에 iframe이 없다`);
    return iframe;
  }

  it("How to use(설치) 영상은 autoplayOnView다 — 가운데에 오면 mute=1 iframe을 만든다", () => {
    const io = stubIntersectionObserver();
    render(<LandingPage />);
    io.controlsFor(inSection("how-to-use")).enterCenter();
    expect(iframeIn("how-to-use").getAttribute("src")).toContain("embed/2RgyXWjlH9I?");
    expect(iframeIn("how-to-use").getAttribute("src")).toContain("mute=1");
  });

  it("maxres 썸네일을 못 불러오면 hq 썸네일로 바꾼다", () => {
    const { container } = render(<LandingPage />);
    for (const id of ["2RgyXWjlH9I"]) {
      const maxres = container.querySelector(
        `img[src="https://i.ytimg.com/vi/${id}/maxresdefault.jpg"]`,
      );
      if (!maxres) throw new Error(`${id} maxres 썸네일이 없다`);
      fireEvent.error(maxres);
      expect(
        container.querySelector(`img[src="https://i.ytimg.com/vi/${id}/hqdefault.jpg"]`),
      ).not.toBeNull();
    }
  });
});
