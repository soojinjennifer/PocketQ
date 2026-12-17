import { describe, expect, it } from "vitest";
import { deriveSeed, fnv1a32, mulberry32, seededShuffle } from "./prng";

describe("fnv1a32", () => {
  it("표준 FNV-1a 32비트 골든 값(UTF-8 바이트 기준)", () => {
    expect(fnv1a32("")).toBe(0x811c9dc5);
    expect(fnv1a32("a")).toBe(0xe40c292c);
    expect(fnv1a32("foobar")).toBe(0xbf9cf968);
    expect(fnv1a32("가")).toBe(3452996373);
  });

  it("deriveSeed는 NUL로 이어 붙인 문자열의 해시", () => {
    expect(deriveSeed("s1", "cell", "x")).toBe(fnv1a32("s1\u0000cell\u0000x"));
    expect(deriveSeed("s1", "cell", "x")).toBe(1121326823);
    expect(deriveSeed("s1", "ab")).not.toBe(deriveSeed("s1a", "b"));
  });
});

describe("mulberry32", () => {
  it("골든 수열과 [0,1) 범위", () => {
    const rng = mulberry32(42);
    expect([rng(), rng(), rng()]).toEqual([0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
    const other = mulberry32(7);
    for (let i = 0; i < 1000; i += 1) {
      const value = other();
      expect(value >= 0 && value < 1).toBe(true);
    }
  });
});

describe("seededShuffle", () => {
  it("원본을 바꾸지 않고 순열을 돌려주며 같은 시드면 같은 결과", () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const snapshot = [...input];
    const shuffled = seededShuffle(input, mulberry32(deriveSeed("s1")));
    expect(input).toEqual(snapshot);
    expect(shuffled).toEqual([4, 7, 2, 8, 5, 3, 1, 6]);
    expect([...shuffled].sort((a, b) => a - b)).toEqual(snapshot);
    expect(seededShuffle(input, mulberry32(deriveSeed("s1")))).toEqual(shuffled);
    expect(seededShuffle(input, mulberry32(deriveSeed("s2")))).not.toEqual(shuffled);
    expect(seededShuffle([], mulberry32(1))).toEqual([]);
  });
});
