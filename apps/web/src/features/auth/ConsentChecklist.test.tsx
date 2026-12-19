import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConsentChecklist } from "./ConsentChecklist";
import { CONSENT_INCOMPLETE_HINT_REVISED } from "./consentGateCopy";
import { EMPTY_CONSENT_STATE, type ConsentState } from "./signupConsent";

const AGE_14_PLUS = /^만 14세 이상이에요/;
const AGE_UNDER_14 = /^만 14세 미만이에요/;
const TERMS = "(필수) 이용약관에 동의합니다 (v1.2)";
const PRIVACY = "(필수) 개인정보 수집·이용에 동의합니다";
const STORAGE = "(필수) 계정·학습 기록 저장과 서버 운영(Supabase, Render)을 위한 국외 이전에 동의합니다";
const AI = "(선택) AI 풀이 요청 처리(Mondrian AI(Runyour)를 통해 OpenAI가 처리)를 위한 국외 이전에 동의합니다";
const OFF = { overseasStorage: false, overseasAi: false };
/** 개정본(v1.2·v1.1) 버전 — 이 파일의 기본. 현행본(2026-10-29) 표기는 따로 검증한다. */
const REVISED = "2026-12-30";

function Harness({ onChange }: { onChange?: (next: ConsentState) => void }) {
  const [value, setValue] = useState<ConsentState>(EMPTY_CONSENT_STATE);
  return (
    <ConsentChecklist
      value={value}
      policyVersion={REVISED}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("ConsentChecklist", () => {
  it("fieldset + sr-only legend로 묶고, 체크박스 이름은 보이는 라벨 전체다(aria-label 없음)", () => {
    render(<Harness />);

    const group = screen.getByRole("group", { name: "가입 동의 (필수)" });
    expect(group.tagName).toBe("FIELDSET");
    expect(screen.getByRole("group", { name: "개인정보 국외 이전 동의" }).tagName).toBe("FIELDSET");
    for (const name of [TERMS, PRIVACY, STORAGE, AI]) {
      const checkbox = screen.getByRole("checkbox", { name });
      expect(checkbox).not.toBeChecked();
      expect(checkbox).not.toHaveAttribute("aria-label");
    }
    // 연령 체크박스는 없다(2택 라디오로 바뀜, AUTH-11). 개정본에는 처리방침 전체 동의 행이 없다(방침 v1.1).
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    expect(screen.queryByRole("checkbox", { name: /개인정보처리방침에 동의합니다/ })).toBeNull();
    // 수집·이용 요약과 국외 이전 거부 효과는 체크박스 설명으로 읽힌다.
    expect(screen.getByRole("checkbox", { name: PRIVACY })).toHaveAccessibleDescription(/보유 기간: 회원 탈퇴 시까지/);
    expect(screen.getByRole("checkbox", { name: AI })).toHaveAccessibleDescription(/동의는 나중에 설정에서 바꿀 수 있어요/);
    expect(screen.getByRole("region", { name: "개인정보 국외 이전 내용" })).toBeInTheDocument();
  });

  it("연령은 기본 선택 없는 2택 라디오 그룹이고, 각 선택지는 Figma 부제와 함께 읽힌다", () => {
    render(<Harness />);

    const group = screen.getByRole("radiogroup", { name: "나이를 골라 주세요" });
    expect(group).toBeInTheDocument();
    const plus = screen.getByRole("radio", { name: "만 14세 이상이에요 본인 동의로 시작해요" });
    const under = screen.getByRole("radio", { name: "만 14세 미만이에요 보호자 동의가 필요해요" });
    expect(plus).not.toBeChecked();
    expect(under).not.toBeChecked();
  });

  it("연령을 고르면 ageBand만 바뀐다", () => {
    const handleChange = vi.fn();
    render(<Harness onChange={handleChange} />);

    fireEvent.click(screen.getByRole("radio", { name: AGE_14_PLUS }));
    expect(handleChange).toHaveBeenLastCalledWith({ ageBand: "14_plus", terms: false, privacy: false, ...OFF });
    expect(screen.getByRole("radio", { name: AGE_14_PLUS })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: AGE_UNDER_14 }));
    expect(handleChange).toHaveBeenLastCalledWith({ ageBand: "under_14", terms: false, privacy: false, ...OFF });
  });

  it("라벨 문구를 누르면 해당 항목만 한 번 토글된다", () => {
    const handleChange = vi.fn();
    render(<Harness onChange={handleChange} />);

    fireEvent.click(screen.getByText("이용약관에 동의합니다 (v1.2)"));

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(handleChange).toHaveBeenLastCalledWith({ ageBand: null, terms: true, privacy: false, ...OFF });
    expect(screen.getByRole("checkbox", { name: TERMS })).toBeChecked();

    fireEvent.click(screen.getByText("이용약관에 동의합니다 (v1.2)"));
    expect(screen.getByRole("checkbox", { name: TERMS })).not.toBeChecked();
  });

  it("체크박스를 직접 눌러도 한 번만 토글된다", () => {
    const handleChange = vi.fn();
    render(<Harness onChange={handleChange} />);

    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY }));

    expect(handleChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("checkbox", { name: PRIVACY })).toBeChecked();
  });

  it("약관·개인정보 '보기' 링크는 새 탭으로 열리고 sr-only로 대상과 (새 탭)을 알린다", () => {
    render(<Harness />);

    const terms = screen.getByRole("link", { name: "이용약관 보기 (새 탭)" });
    expect(terms).toHaveAttribute("href", "/terms-v1.2.html");
    expect(terms).toHaveAttribute("target", "_blank");
    expect(terms).toHaveAttribute("rel", "noopener noreferrer");

    const privacy = screen.getByRole("link", { name: "개인정보처리방침 보기 (새 탭)" });
    expect(privacy).toHaveAttribute("href", "/privacy-v1.1.html");
    expect(privacy).toHaveAttribute("target", "_blank");
    expect(privacy).toHaveAttribute("rel", "noopener noreferrer");

    // 처리방침은 전체 동의 행 없이 전문 링크로도 안내한다(D-9). 연령 선택에는 링크가 없다.
    const fullPrivacy = screen.getByRole("link", { name: "개인정보처리방침 전문 보기 (새 탭)" });
    expect(fullPrivacy).toHaveAttribute("href", "/privacy-v1.1.html");
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("국외 이전 두 행을 고르면 overseasStorage·overseasAi만 바뀐다", () => {
    const handleChange = vi.fn();
    render(<Harness onChange={handleChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: STORAGE }));
    expect(handleChange).toHaveBeenLastCalledWith({ ageBand: null, terms: false, privacy: false, overseasStorage: true, overseasAi: false });
    fireEvent.click(screen.getByRole("checkbox", { name: AI }));
    expect(handleChange).toHaveBeenLastCalledWith({ ageBand: null, terms: false, privacy: false, overseasStorage: true, overseasAi: true });
  });

  it("현행본 버전(2026-10-29)이면 버전 표기 없이 현행 약관·방침(/terms.html·/privacy.html)을 가리킨다", () => {
    render(<ConsentChecklist value={EMPTY_CONSENT_STATE} policyVersion="2026-10-29" onChange={() => undefined} />);

    expect(screen.getByRole("checkbox", { name: "(필수) 이용약관에 동의합니다" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "(필수) 개인정보처리방침에 동의합니다" })).toBeInTheDocument();
    expect(screen.queryByText(/\(v1\.[12]\)/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "이용약관 보기 (새 탭)" })).toHaveAttribute("href", "/terms.html");
    expect(screen.getByRole("link", { name: "개인정보처리방침 보기 (새 탭)" })).toHaveAttribute("href", "/privacy.html");
    // 구버전에는 국외 이전 행·표가 없다(기존 DOM 그대로).
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByRole("group", { name: "가입 동의 (모두 필수)" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "개인정보 국외 이전 내용" })).toBeNull();
  });

  it("'보기' 링크를 눌러도 체크 상태가 바뀌지 않는다(링크는 라벨 밖 형제 요소)", () => {
    const handleChange = vi.fn();
    render(<Harness onChange={handleChange} />);

    const link = screen.getByRole("link", { name: "이용약관 보기 (새 탭)" });
    expect(link.closest("label")).toBeNull();
    fireEvent.click(link);

    expect(handleChange).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: TERMS })).not.toBeChecked();
  });

  it("행과 링크는 44pt(min-h-11) 이상의 터치 타깃이다", () => {
    render(<Harness />);

    const label = screen.getByText("이용약관에 동의합니다 (v1.2)").closest("label");
    expect(label?.className).toContain("min-h-11");
    const link = screen.getByRole("link", { name: "이용약관 보기 (새 탭)" });
    expect(link.className).toContain("min-h-11");
    expect(link.className).toContain("min-w-11");
  });

  it("disabled면 연령 라디오와 두 체크박스가 모두 비활성이다", () => {
    render(<ConsentChecklist value={EMPTY_CONSENT_STATE} policyVersion={REVISED} onChange={() => undefined} disabled />);

    for (const name of [TERMS, PRIVACY, STORAGE, AI]) {
      expect(screen.getByRole("checkbox", { name })).toBeDisabled();
    }
    for (const name of [AGE_14_PLUS, AGE_UNDER_14]) {
      expect(screen.getByRole("radio", { name })).toBeDisabled();
    }
    const label = screen.getByText("이용약관에 동의합니다 (v1.2)").closest("label");
    expect(label).toHaveClass("cursor-not-allowed");
    expect(label).not.toHaveClass("cursor-pointer");
  });

  it("활성 상태의 행 라벨은 cursor-pointer다", () => {
    render(<ConsentChecklist value={EMPTY_CONSENT_STATE} policyVersion={REVISED} onChange={() => undefined} />);

    const label = screen.getByText("이용약관에 동의합니다 (v1.2)").closest("label");
    expect(label).toHaveClass("cursor-pointer");
    expect(label).not.toHaveClass("cursor-not-allowed");
  });

  it("hintId를 넘기면 그 id로 sr-only 안내를 렌더한다", () => {
    render(<ConsentChecklist value={EMPTY_CONSENT_STATE} policyVersion={REVISED} onChange={() => undefined} hintId="consent-hint" />);

    const hint = screen.getByText(CONSENT_INCOMPLETE_HINT_REVISED);
    expect(hint).toHaveAttribute("id", "consent-hint");
    expect(hint.className).toContain("sr-only");
  });
});
