import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ModalScope } from "../../shared/ui/modal-scope/ModalScope";
import { LeaveSolveModal } from "./LeaveSolveModal";
import { SolveHeader } from "./SolveHeader";
import { useLeaveSolve } from "./useLeaveSolve";

/** 풀이 페이지와 같은 조립: 헤더는 배경, 확인 팝업은 overlay. */
function Harness({
  hasWorkInProgress,
  navigateToLanding,
}: {
  hasWorkInProgress: boolean;
  navigateToLanding: (path: string) => void;
}) {
  const { isConfirmOpen, requestLeave, leave, stay } = useLeaveSolve(hasWorkInProgress, navigateToLanding);
  return (
    <ModalScope overlay={isConfirmOpen ? <LeaveSolveModal onLeave={leave} onStay={stay} /> : null}>
      <SolveHeader onLogoClick={requestLeave} />
    </ModalScope>
  );
}

function renderHeader(hasWorkInProgress: boolean) {
  const navigateToLanding = vi.fn<(path: string) => void>();
  render(
    <MemoryRouter>
      <Harness hasWorkInProgress={hasWorkInProgress} navigateToLanding={navigateToLanding} />
    </MemoryRouter>,
  );
  return { navigateToLanding, logoLink: screen.getByRole("link", { name: "수풀잉 홈" }) };
}

describe("SolveHeader 로고 링크", () => {
  it("로고는 '수풀잉 홈' 이름의 /home.html?from=app 링크다", () => {
    const { logoLink } = renderHeader(false);
    expect(logoLink).toHaveAttribute("href", "/home.html?from=app");
  });

  it("작업이 없으면 확인 없이 바로 랜딩으로 이동한다", () => {
    const { navigateToLanding, logoLink } = renderHeader(false);

    fireEvent.click(logoLink);

    expect(navigateToLanding).toHaveBeenCalledWith("/home.html?from=app");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("작업 중이면 확인 모달을 띄우고, 초기 포커스는 '계속 풀기'다", () => {
    const { navigateToLanding, logoLink } = renderHeader(true);

    fireEvent.click(logoLink);

    expect(screen.getByRole("alertdialog", { name: "홈으로 갈까요?" })).toHaveAccessibleDescription(
      "지금 풀던 내용은 저장되지 않아요.",
    );
    expect(screen.getByRole("button", { name: "계속 풀기" })).toHaveFocus();
    expect(navigateToLanding).not.toHaveBeenCalled();
  });

  it("'계속 풀기'를 누르면 모달만 닫고 화면에 머문다", () => {
    const { navigateToLanding, logoLink } = renderHeader(true);
    fireEvent.click(logoLink);

    fireEvent.click(screen.getByRole("button", { name: "계속 풀기" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(navigateToLanding).not.toHaveBeenCalled();
  });

  it("'홈으로'를 누르면 랜딩으로 이동한다", () => {
    const { navigateToLanding, logoLink } = renderHeader(true);
    fireEvent.click(logoLink);

    fireEvent.click(screen.getByRole("button", { name: "홈으로" }));

    expect(navigateToLanding).toHaveBeenCalledWith("/home.html?from=app");
  });

  it("수정 키를 누른 클릭(새 탭 열기)은 브라우저 기본 동작에 맡긴다", () => {
    const { navigateToLanding, logoLink } = renderHeader(true);
    // 컴포넌트가 기본 동작을 막지 않았는지 기록한 뒤, jsdom이 실제 문서 이동을 시도하지 않도록 여기서 막는다.
    let wasDefaultPrevented: boolean | null = null;
    const recordAndStop = (event: Event) => {
      wasDefaultPrevented = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", recordAndStop);
    try {
      fireEvent.click(logoLink, { metaKey: true });
    } finally {
      window.removeEventListener("click", recordAndStop);
    }

    expect(wasDefaultPrevented).toBe(false);
    expect(navigateToLanding).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
