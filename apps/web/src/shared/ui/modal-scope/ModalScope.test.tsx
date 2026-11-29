import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useRef, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModalScope } from "./ModalScope";
import { useModalPresence } from "./modalPresence";

function FakeModal({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useModalPresence(ref);
  return (
    <div ref={ref} role="dialog" aria-label={label}>
      <button type="button">{`${label} 버튼`}</button>
    </div>
  );
}

type Shown = "none" | "a" | "b" | "both";

function Harness({ initial = "none", wrap }: { initial?: Shown; wrap?: (node: ReactNode) => ReactNode }) {
  const [shown, setShown] = useState<Shown>(initial);
  const overlay = (
    <>
      {shown === "a" || shown === "both" ? <FakeModal label="A" /> : null}
      {shown === "b" || shown === "both" ? <FakeModal label="B" /> : null}
    </>
  );
  const scope = (
    <ModalScope overlay={overlay}>
      <button type="button" onClick={() => setShown("a")}>
        열기
      </button>
      <button type="button" onClick={() => setShown("both")}>
        둘 다
      </button>
    </ModalScope>
  );
  return (
    <>
      {wrap ? wrap(scope) : scope}
      <button type="button" onClick={() => setShown("none")}>
        모두 닫기
      </button>
      <button type="button" onClick={() => setShown("b")}>
        B로 교체
      </button>
      <button type="button" onClick={() => setShown("a")}>
        A만
      </button>
    </>
  );
}

function background() {
  return screen.getByRole("button", { name: "열기", hidden: true }).parentElement as HTMLElement;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ModalScope", () => {
  it("모달이 없으면 배경 래퍼에 inert가 없고 클래스도 없다", () => {
    render(<Harness />);
    expect(background()).not.toHaveAttribute("inert");
    expect(background()).not.toHaveAttribute("class");
  });

  it("모달 등록 시 배경 inert, overlay는 inert 밖, 해제 시 inert 해제 + opener로 포커스 복귀", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "열기" });
    opener.focus();
    fireEvent.click(opener);

    expect(background()).toHaveAttribute("inert");
    const dialog = screen.getByRole("dialog", { name: "A" });
    expect(dialog.closest("[inert]")).toBeNull();
    expect(background().contains(dialog)).toBe(false);

    screen.getByRole("button", { name: "A 버튼" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "모두 닫기" }));
    expect(background()).not.toHaveAttribute("inert");
    expect(opener).toHaveFocus();
  });

  it("opener가 body면 포커스를 옮기지 않는다", () => {
    render(<Harness />);
    (document.activeElement as HTMLElement | null)?.blur();
    // 클릭 이벤트는 포커스를 옮기지 않으므로 activeElement는 body 그대로다.
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    const closeAll = screen.getByRole("button", { name: "모두 닫기" });
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(closeAll);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("opener가 문서에서 빠졌으면 포커스를 옮기지 않는다", () => {
    function Removable() {
      const [open, setOpen] = useState(false);
      const [showOpener, setShowOpener] = useState(true);
      return (
        <>
          <ModalScope overlay={open ? <FakeModal label="A" /> : null}>
            {showOpener ? (
              <button type="button" onClick={() => setOpen(true)}>
                열기
              </button>
            ) : null}
          </ModalScope>
          <button type="button" onClick={() => setShowOpener(false)}>
            opener 제거
          </button>
          <button type="button" onClick={() => setOpen(false)}>
            닫기
          </button>
        </>
      );
    }
    render(<Removable />);
    const opener = screen.getByRole("button", { name: "열기" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "opener 제거" }));
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("opener가 여전히 다른 inert 안이면 포커스를 옮기지 않는다", () => {
    function OuterInert() {
      const [open, setOpen] = useState(false);
      const [outerInert, setOuterInert] = useState(false);
      return (
        <>
          <div inert={outerInert}>
            <ModalScope overlay={open ? <FakeModal label="A" /> : null}>
              <button type="button" onClick={() => setOpen(true)}>
                열기
              </button>
            </ModalScope>
          </div>
          <button
            type="button"
            onClick={() => {
              setOuterInert(true);
              setOpen(false);
            }}
          >
            밖 막고 닫기
          </button>
        </>
      );
    }
    render(<OuterInert />);
    const opener = screen.getByRole("button", { name: "열기" });
    opener.focus();
    fireEvent.click(opener);
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(screen.getByRole("button", { name: "밖 막고 닫기" }));
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it("같은 커밋에서 모달이 교체되면 inert가 유지되고 포커스 복귀가 없다", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "열기" });
    opener.focus();
    fireEvent.click(opener);
    const inertAttrChanges: (string | null)[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) inertAttrChanges.push((record.target as HTMLElement).getAttribute("inert"));
    });
    observer.observe(background(), { attributes: true, attributeFilter: ["inert"] });
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");

    fireEvent.click(screen.getByRole("button", { name: "B로 교체" }));

    expect(screen.getByRole("dialog", { name: "B" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "A" })).toBeNull();
    expect(background()).toHaveAttribute("inert");
    expect(focusSpy).not.toHaveBeenCalled();
    observer.disconnect();
    expect(inertAttrChanges).toEqual([]);

    // 교체 뒤에 모두 닫히면 처음 opener로 돌아간다.
    fireEvent.click(screen.getByRole("button", { name: "모두 닫기" }));
    expect(opener).toHaveFocus();
  });

  it("동시에 2개가 열리면 하나가 닫혀도 inert가 유지되고, 둘 다 닫혀야 해제된다", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "둘 다" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getAllByRole("dialog")).toHaveLength(2);
    expect(background()).toHaveAttribute("inert");

    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(screen.getByRole("button", { name: "A만" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(background()).toHaveAttribute("inert");
    expect(focusSpy).not.toHaveBeenCalled();
    focusSpy.mockRestore();

    fireEvent.click(screen.getByRole("button", { name: "모두 닫기" }));
    expect(background()).not.toHaveAttribute("inert");
    expect(opener).toHaveFocus();
  });

  it("StrictMode에서도 열림·닫힘·포커스 복귀가 같다", () => {
    render(<Harness wrap={(node) => <StrictMode>{node}</StrictMode>} />);
    const opener = screen.getByRole("button", { name: "열기" });
    opener.focus();
    fireEvent.click(opener);
    expect(background()).toHaveAttribute("inert");

    fireEvent.click(screen.getByRole("button", { name: "모두 닫기" }));
    expect(background()).not.toHaveAttribute("inert");
    expect(opener).toHaveFocus();
  });

  it("StrictMode에서 처음부터 열려 있어도 inert가 걸린다", () => {
    render(
      <StrictMode>
        <ModalScope overlay={<FakeModal label="A" />}>
          <button type="button">배경</button>
        </ModalScope>
      </StrictMode>,
    );
    expect(screen.getByRole("button", { name: "배경", hidden: true }).parentElement).toHaveAttribute("inert");
  });

  it("개발 모드에서 배경 안에서 등록된 모달은 console.error로 알린다", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ModalScope overlay={null}>
        <FakeModal label="잘못" />
      </ModalScope>,
    );
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("ModalScope"));
  });

  it("나중에 배경 안에서 열린 모달도 console.error로 알린다", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    function LateInside() {
      const [open, setOpen] = useState(false);
      return (
        <ModalScope overlay={null}>
          <button type="button" onClick={() => setOpen(true)}>
            열기
          </button>
          {open ? <FakeModal label="잘못" /> : null}
        </ModalScope>
      );
    }
    render(<LateInside />);
    expect(errorSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("ModalScope"));
  });

  it("overlay에서 등록된 모달은 경고하지 않는다", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ModalScope overlay={<FakeModal label="A" />}>
        <span>배경</span>
      </ModalScope>,
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("Provider 밖에서는 no-op — 오류 없이 렌더되고 inert가 생기지 않는다", () => {
    const { container } = render(
      <div>
        <button type="button">배경</button>
        <FakeModal label="A" />
      </div>,
    );
    expect(container.querySelector("[inert]")).toBeNull();
    act(() => {
      screen.getByRole("button", { name: "A 버튼" }).focus();
    });
    expect(screen.getByRole("button", { name: "A 버튼" })).toHaveFocus();
  });
});
