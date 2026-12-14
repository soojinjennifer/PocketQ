import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInView } from "./useInView";

type ObserverCallback = (entries: Array<{ isIntersecting: boolean }>) => void;

function stubIntersectionObserver() {
  const callbacks: ObserverCallback[] = [];
  const disconnect = vi.fn();
  class FakeObserver {
    constructor(callback: ObserverCallback) {
      callbacks.push(callback);
    }
    observe() {}
    disconnect = disconnect;
  }
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  return {
    emit(isIntersecting: boolean) {
      act(() => callbacks.forEach((callback) => callback([{ isIntersecting }])));
    },
    disconnect,
  };
}

function Probe({ once }: { once: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once });
  return <div ref={ref}>{inView ? "in" : "out"}</div>;
}

describe("useInView", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("IntersectionObserver가 없으면 처음부터 true다", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Probe once />);
    expect(screen.getByText("in")).toBeInTheDocument();
  });

  it("once면 한 번 들어온 뒤 관찰을 멈추고 true를 유지한다", () => {
    const observer = stubIntersectionObserver();
    render(<Probe once />);
    expect(screen.getByText("out")).toBeInTheDocument();

    observer.emit(true);
    expect(screen.getByText("in")).toBeInTheDocument();
    expect(observer.disconnect).toHaveBeenCalled();
  });

  it("once가 아니면 화면을 벗어날 때 다시 false가 된다", () => {
    const observer = stubIntersectionObserver();
    render(<Probe once={false} />);

    observer.emit(true);
    expect(screen.getByText("in")).toBeInTheDocument();
    observer.emit(false);
    expect(screen.getByText("out")).toBeInTheDocument();
  });
});
