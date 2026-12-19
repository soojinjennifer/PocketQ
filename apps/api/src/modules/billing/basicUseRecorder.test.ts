/**
 * 정책 2026-12 §2.1 회차별 첫 유료 이용 기록 훅: requireEntitlement(basicUse) → creditCharging 표 → 성공 확정 때만 기록.
 */
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { createRequireEntitlement } from "../../middleware/require-entitlement";
import { FakeCreditRepository } from "../../test-support/fakeCreditRepository";
import { createBasicUseRecorder } from "./basicUseRecorder";
import { createCreditCharging, createStreamCharge } from "./credits/creditCharging";
import { getRequestBasicUse, getRequestCreditMode, setRequestBasicUse, setRequestCreditMode } from "./credits/requestCreditMode";
import { DEFAULT_CREDIT_SETTINGS } from "./credits/creditSettings";
import type { AiAccess, EntitlementService } from "./getEntitlement";

const USER = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2027-01-10T03:00:00Z");

function recorder() {
  const recordFirstPaidUse = vi.fn(() => Promise.resolve({ recorded: true, periodEnd: null }));
  return { recordFirstPaidUse, recorder: createBasicUseRecorder({ repo: { recordFirstPaidUse }, clock: () => NOW }) };
}

function basicRequest(): Request {
  const req = {} as Request;
  setRequestBasicUse(req, { userId: USER });
  return req;
}

describe("creditCharging Basic 표", () => {
  it("성공 확정(commit) 때 한 번만 기록, 차감 없음(active false)", async () => {
    const { recordFirstPaidUse, recorder: basicUse } = recorder();
    const charging = createCreditCharging({ repo: new FakeCreditRepository(), clock: () => NOW, basicUse });
    const begun = await charging.begin(basicRequest(), { problemId: "p-1", route: "diagnose" });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.ticket.active).toBe(false);
    await begun.ticket.commit();
    await begun.ticket.commit();
    expect(recordFirstPaidUse).toHaveBeenCalledTimes(1);
    expect(recordFirstPaidUse).toHaveBeenCalledWith(USER, NOW);
  });

  it("실패(release)면 기록하지 않는다", async () => {
    const { recordFirstPaidUse, recorder: basicUse } = recorder();
    const charging = createCreditCharging({ repo: new FakeCreditRepository(), clock: () => NOW, basicUse });
    const begun = await charging.begin(basicRequest(), { problemId: "p-1", route: "chat", chat: true });
    if (!begun.ok) throw new Error("unexpected");
    await begun.ticket.release("error");
    await begun.ticket.commit();
    expect(recordFirstPaidUse).not.toHaveBeenCalled();
  });

  it("크레딧 요청·표시 없는 요청(체험·무료 운영·판정 실패 허용)은 기록하지 않는다", async () => {
    const { recordFirstPaidUse, recorder: basicUse } = recorder();
    const repo = new FakeCreditRepository();
    repo.settings = { ...DEFAULT_CREDIT_SETTINGS, enabled: true };
    await repo.grant({ userId: USER, paid: 100, bonus: 0, idempotencyKey: "g-1", source: "toss" });
    const charging = createCreditCharging({ repo, clock: () => NOW, basicUse });

    const creditReq = {} as Request;
    setRequestCreditMode(creditReq, { kind: "credit", userId: USER, balance: 100, sufficient: true, settings: repo.settings });
    const credit = await charging.begin(creditReq, { problemId: "p-2", route: "solve" });
    if (!credit.ok) throw new Error("unexpected");
    await credit.ticket.commit();

    const plain = await charging.begin({} as Request, { problemId: "p-3", route: "solve" });
    if (!plain.ok) throw new Error("unexpected");
    await plain.ticket.commit();
    expect(recordFirstPaidUse).not.toHaveBeenCalled();
  });

  it("SSE: done 이벤트 뒤에만 기록(finish만 오면 기록 없음)", async () => {
    const { recordFirstPaidUse, recorder: basicUse } = recorder();
    const charging = createCreditCharging({ repo: new FakeCreditRepository(), clock: () => NOW, basicUse });
    const res = { on: vi.fn() } as unknown as Response;

    const failed = await charging.begin(basicRequest(), { problemId: "p-4", route: "solve" });
    if (!failed.ok) throw new Error("unexpected");
    await createStreamCharge(res, failed.ticket).finish();
    expect(recordFirstPaidUse).not.toHaveBeenCalled();

    const ok = await charging.begin(basicRequest(), { problemId: "p-5", route: "resume" });
    if (!ok.ok) throw new Error("unexpected");
    const stream = createStreamCharge(res, ok.ticket);
    await stream.done();
    await stream.finish();
    expect(recordFirstPaidUse).toHaveBeenCalledTimes(1);
  });

  it("기록 실패는 삼킨다(요청에 영향 없음)", async () => {
    const recordFirstPaidUse = vi.fn(() => Promise.reject(new Error("db down")));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const basicUse = createBasicUseRecorder({ repo: { recordFirstPaidUse }, clock: () => NOW });
    expect(() => basicUse.record(USER)).not.toThrow();
    await new Promise((resolve) => setImmediate(resolve));
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("requireEntitlement", () => {
  function service(access: AiAccess): EntitlementService {
    const fake: EntitlementService = {
      getEntitlement: () => Promise.reject(new Error("unused")),
      canUseAi: () => Promise.resolve(access.allowed),
      checkAiAccess: () => Promise.resolve(access),
    };
    return fake;
  }

  it("basicUse가 오면 요청에 Basic 표시를 붙인다(크레딧 모드 없음)", async () => {
    const { setRequestUser } = await import("../../shared/lib/request-user");
    const req = {} as Request;
    setRequestUser(req, { id: USER });
    const next = vi.fn();
    await createRequireEntitlement(service({ allowed: true, basicUse: { userId: USER } }))(req, {} as Response, next);
    expect(next).toHaveBeenCalledWith();
    expect(getRequestBasicUse(req)).toEqual({ userId: USER });
    expect(getRequestCreditMode(req)).toBeUndefined();
  });
});
