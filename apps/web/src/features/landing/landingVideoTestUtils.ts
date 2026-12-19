import { vi, type MockInstance } from "vitest";

/** 랜딩 영상 테스트 공통: jsdom은 미디어 재생을 구현하지 않으므로 play/pause를 가로채고, 동작 줄이기 설정을 흉내 낸다. */
export function stubReducedMotion(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

export function spyMediaPlayback(playResult: "resolve" | "reject" = "resolve"): {
  play: MockInstance<HTMLMediaElement["play"]>;
  pause: MockInstance<HTMLMediaElement["pause"]>;
} {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play");
  if (playResult === "resolve") {
    play.mockResolvedValue(undefined);
  } else {
    play.mockRejectedValue(new Error("NotAllowedError"));
  }
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  return { play, pause };
}
