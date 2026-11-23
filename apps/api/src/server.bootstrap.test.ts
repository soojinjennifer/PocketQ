/**
 * server.ts 부트스트랩 회귀 테스트(결제 Phase 1 Stage QA MEDIUM-1). 실제로 listen하지 않는다 — http/https 서버를 mock으로 대체한다.
 * `activateBillingDatabase()`가 `createApp()`보다 먼저 불리는지 지킨다. 이 호출이 빠지면 운영에서 billing_settings를 읽지 않아
 * paid_mode를 켜도 반영되지 않는다.
 */
import { describe, expect, it, vi } from "vitest";

const order = vi.hoisted(() => [] as string[]);
const listen = vi.hoisted(() => vi.fn());

vi.mock("node:http", () => ({ createServer: vi.fn(() => ({ listen })) }));
vi.mock("node:https", () => ({ createServer: vi.fn(() => ({ listen })) }));
vi.mock("./app", () => ({
  createApp: vi.fn(() => {
    order.push("createApp");
    return () => undefined;
  }),
}));
vi.mock("./infrastructure/persistence/billingRepository", () => ({
  activateBillingDatabase: vi.fn(() => {
    order.push("activateBillingDatabase");
  }),
}));

vi.mock("./infrastructure/persistence/billingCheckoutRepository", () => ({
  activateBillingCheckoutDatabase: vi.fn(() => {
    order.push("activateBillingCheckoutDatabase");
  }),
}));

describe("server.ts 부트스트랩", () => {
  it("createApp() 전에 activateBillingDatabase()·activateBillingCheckoutDatabase()를 한 번씩 부르고 listen한다", async () => {
    await import("./server");
    expect(order).toEqual(["activateBillingDatabase", "activateBillingCheckoutDatabase", "createApp"]);
    expect(listen).toHaveBeenCalledTimes(1);
  });
});
