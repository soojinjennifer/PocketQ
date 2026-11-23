import { describe, expect, it, vi } from "vitest";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: vi.fn() } })),
}));

const { createApp } = await import("./app");
const { FakeLLMAdapter } = await import("./infrastructure/ai/fake-adapter");

describe("trust proxy (F8)", () => {
  it("기본(TRUST_PROXY_HOPS 없음)은 설정하지 않는다(기존 동작)", () => {
    const app = createApp(new FakeLLMAdapter());
    expect(app.get("trust proxy")).toBe(false);
  });

  it("정수를 주면 그 홉 수로 설정한다", () => {
    const app = createApp(new FakeLLMAdapter(), undefined, { trustProxyHops: 1 });
    expect(app.get("trust proxy")).toBe(1);
  });
});
