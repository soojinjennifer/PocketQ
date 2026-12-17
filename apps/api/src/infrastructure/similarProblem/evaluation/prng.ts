/**
 * SP-2 결정적 난수 도구. 전역 난수원이나 현재 시각을 쓰지 않고 시드 문자열에서만 값을 만든다.
 * 같은 시드 → 같은 수열 → 같은 초안(바이트 동일).
 */

const encoder = new TextEncoder();

/** FNV-1a 32비트 해시(UTF-8 바이트 기준). 결과는 부호 없는 32비트 정수. */
export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (const byte of encoder.encode(value)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 시드 문자열과 용도 문자열들을 NUL로 이어 붙여 32비트 시드를 만든다. */
export function deriveSeed(seed: string, ...parts: string[]): number {
  return fnv1a32([seed, ...parts].join("\u0000"));
}

/** mulberry32 PRNG. [0, 1) 범위 실수를 돌려주는 함수를 만든다. */
export function mulberry32(seed32: number): () => number {
  let state = seed32 >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates 셔플. 원본 배열은 바꾸지 않고 새 배열을 돌려준다. */
export function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const a = result[i] as T;
    result[i] = result[j] as T;
    result[j] = a;
  }
  return result;
}
