import { afterEach, describe, expect, it } from "vitest";
import { loadScript, resetLoadScriptCacheForTest } from "./loadScript";

const SRC = "https://example.test/sdk.js";

afterEach(() => {
  resetLoadScriptCacheForTest();
  document.head.querySelectorAll("script").forEach((node) => node.remove());
});

describe("loadScript", () => {
  it("같은 src는 script를 한 번만 넣고 같은 Promise를 돌려준다", async () => {
    const first = loadScript(SRC);
    const second = loadScript(SRC);
    expect(second).toBe(first);
    const scripts = document.head.querySelectorAll(`script[src="${SRC}"]`);
    expect(scripts).toHaveLength(1);
    scripts[0]!.dispatchEvent(new Event("load"));
    await expect(first).resolves.toBeUndefined();
  });

  it("실패하면 reject하고, 다시 부르면 새로 시도한다", async () => {
    const first = loadScript(SRC);
    document.head.querySelector("script")!.dispatchEvent(new Event("error"));
    await expect(first).rejects.toThrow();
    expect(document.head.querySelectorAll("script")).toHaveLength(0);
    const second = loadScript(SRC);
    expect(second).not.toBe(first);
    expect(document.head.querySelectorAll("script")).toHaveLength(1);
  });
});
