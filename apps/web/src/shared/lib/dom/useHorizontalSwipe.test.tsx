import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useHorizontalSwipe, type SwipeDirection } from "./useHorizontalSwipe";

function Harness({ onSwipe, onClick }: { onSwipe: (direction: SwipeDirection) => void; onClick?: () => void }) {
  const handlers = useHorizontalSwipe({ onSwipe });
  return (
    <div data-testid="area" {...handlers}>
      <button type="button" onClick={onClick}>
        inner
      </button>
    </div>
  );
}

function drag(
  target: HTMLElement,
  from: { x: number; y: number },
  to: { x: number; y: number },
  init: { pointerId?: number; pointerType?: string; button?: number } = {},
) {
  const base = { pointerId: 1, pointerType: "touch", button: 0, ...init };
  fireEvent.pointerDown(target, { ...base, clientX: from.x, clientY: from.y });
  fireEvent.pointerUp(target, { ...base, clientX: to.x, clientY: to.y });
}

describe("useHorizontalSwipe", () => {
  it("왼쪽으로 60px 밀면 next, 오른쪽으로 60px 밀면 prev", () => {
    const onSwipe = vi.fn();
    render(<Harness onSwipe={onSwipe} />);
    const area = screen.getByTestId("area");

    drag(area, { x: 200, y: 100 }, { x: 140, y: 100 });
    expect(onSwipe).toHaveBeenLastCalledWith("next");
    drag(area, { x: 100, y: 100 }, { x: 160, y: 110 });
    expect(onSwipe).toHaveBeenLastCalledWith("prev");
    expect(onSwipe).toHaveBeenCalledTimes(2);
  });

  it("짧은 이동(30px)이나 세로가 더 긴 이동은 무시한다", () => {
    const onSwipe = vi.fn();
    render(<Harness onSwipe={onSwipe} />);
    const area = screen.getByTestId("area");

    drag(area, { x: 200, y: 100 }, { x: 170, y: 100 });
    drag(area, { x: 200, y: 100 }, { x: 140, y: 200 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("pointercancel 뒤의 pointerup은 무시한다", () => {
    const onSwipe = vi.fn();
    render(<Harness onSwipe={onSwipe} />);
    const area = screen.getByTestId("area");

    fireEvent.pointerDown(area, { pointerId: 1, pointerType: "touch", clientX: 200, clientY: 100 });
    fireEvent.pointerCancel(area, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(area, { pointerId: 1, pointerType: "touch", clientX: 100, clientY: 100 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("마우스 보조 버튼(오른쪽 등)으로 끈 것은 무시한다", () => {
    const onSwipe = vi.fn();
    render(<Harness onSwipe={onSwipe} />);
    drag(screen.getByTestId("area"), { x: 200, y: 100 }, { x: 100, y: 100 }, { pointerType: "mouse", button: 2 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it("넘김 직후의 클릭 한 번은 삼키고, 그다음 클릭은 통과시킨다", () => {
    const onSwipe = vi.fn();
    const onClick = vi.fn();
    render(<Harness onSwipe={onSwipe} onClick={onClick} />);
    const button = screen.getByRole("button", { name: "inner" });

    drag(button, { x: 200, y: 100 }, { x: 100, y: 100 }, { pointerType: "mouse" });
    expect(onSwipe).toHaveBeenCalledWith("next");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
