const pending = new Map<string, Promise<void>>();

/**
 * 외부 스크립트를 `<script>`로 한 번만 불러온다(같은 src는 같은 Promise). 실패하면 reject하고 캐시에서 지워 다시 시도할 수 있게 한다.
 * npm 의존성 없이 결제사 SDK(토스페이먼츠 v2)를 필요한 화면에서만 동적으로 불러오는 데 쓴다(결제 Phase 2).
 */
export function loadScript(src: string): Promise<void> {
  const existing = pending.get(src);
  if (existing) return existing;

  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        pending.delete(src);
        script.remove();
        reject(new Error(`스크립트를 불러오지 못했습니다: ${src}`));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
  pending.set(src, promise);
  return promise;
}

/** 테스트 전용: 캐시를 비운다. */
export function resetLoadScriptCacheForTest(): void {
  pending.clear();
}
