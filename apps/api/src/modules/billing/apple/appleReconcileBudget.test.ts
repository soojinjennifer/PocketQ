import { describe, expect, it } from "vitest";
import type { AppleConfigResult } from "../../../infrastructure/payments/apple/appleConfig";
import { createAppleReconcileService, type AppleReconcileDeps } from "./appleReconcileService";

/** 결제 3-2a: tick이 남겨 준 시간(budgetMs)이 Apple 예산(120초)보다 작으면 그만큼만 쓴다. 저장소·서비스는 가짜. */
function setup() {
  let elapsed = 0;
  const deps = {
    config: { ok: true, config: {} } as unknown as AppleConfigResult,
    clientsFactory: {},
    appleRepo: {
      listNotificationsToProcess: () => Promise.resolve([{ id: "n1" }, { id: "n2" }, { id: "n3" }]),
      getLease: () => Promise.resolve(null),
    },
    ops: {},
    notifications: {
      processById: () => {
        elapsed += 10_000;
        return Promise.resolve("processed");
      },
    },
    sync: {},
    // KST 03:00 — 일일 대사 시작 전이라 알림 재처리만 돈다.
    clock: () => new Date("2027-02-15T03:00:00+09:00"),
    holder: () => "h",
    nowMs: () => elapsed,
  } as unknown as AppleReconcileDeps;
  return createAppleReconcileService(deps);
}

describe("Apple 단계 시간 예산", () => {
  it("budgetMs 15초면 2건만 처리하고 멈춘다, 없으면 120초 예산으로 전부", async () => {
    expect((await setup().run({ budgetMs: 15_000 }))?.notifications.processed).toBe(2);
    expect((await setup().run())?.notifications.processed).toBe(3);
  });
});
