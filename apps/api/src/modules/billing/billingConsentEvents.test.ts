import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeConsentRepository } from "../../test-support/fakeConsentRepository";
import { resetBillingAlerts } from "./opsAlert";
import { createBillingConsentRecorder, guardianPaymentConsentEvent, NOOP_BILLING_CONSENT_RECORDER, paidSubscriptionConsentEvent } from "./billingConsentEvents";

const EVENT = paidSubscriptionConsentEvent({ userId: "u1", subscriptionConsentId: "consent-0001", shownAmount: 27000, interval: "month", provider: "toss" });

afterEach(() => {
  vi.restoreAllMocks();
  resetBillingAlerts();
});

describe("createBillingConsentRecorder", () => {
  it("시행 경계: 12/29 23:59:59.999 KST는 기록 0, 12/30 00:00 KST부터 기록", async () => {
    const repo = new FakeConsentRepository();
    let now = new Date("2026-12-29T14:59:59.999Z");
    const recorder = createBillingConsentRecorder(repo, () => now);
    await recorder.record(EVENT, { userId: "u1", step: "t" });
    expect(repo.events).toHaveLength(0);
    now = new Date("2026-12-29T15:00:00.000Z");
    await recorder.record(EVENT, { userId: "u1", step: "t" });
    expect(repo.events).toHaveLength(1);
    // 같은 키 재시도는 조용히 건너뛴다.
    await recorder.record(EVENT, { userId: "u1", step: "t" });
    expect(repo.events).toHaveLength(1);
  });

  it("저장소 없음 → 아무것도 하지 않는다", () => {
    expect(createBillingConsentRecorder(undefined, () => new Date())).toBe(NOOP_BILLING_CONSENT_RECORDER);
  });

  it("테이블 없음 → console.warn만, 기타 오류 → billing-alert consent_record_failed. 둘 다 던지지 않는다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const repo = new FakeConsentRepository();
    const recorder = createBillingConsentRecorder(repo, () => new Date("2027-01-02T00:00:00Z"));
    repo.missingTable = true;
    await expect(recorder.record(EVENT, { userId: "u1", step: "checkout_start" })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("consent_events 테이블이 없어"));
    expect(error).not.toHaveBeenCalled();
    repo.missingTable = false;
    vi.spyOn(repo, "insertEvents").mockRejectedValueOnce(new Error("boom"));
    await expect(recorder.record(EVENT, { userId: "u1", step: "checkout_start" })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/\[billing-alert\].*consent_record_failed.*"level":"warn"/));
  });
});

describe("이벤트 모양", () => {
  it("paid_subscription: 키 paid:{id}, 5년 보관, scope는 id·금액·주기·결제사뿐", () => {
    expect(EVENT).toMatchObject({
      subjectUserId: "u1",
      actorType: "self",
      consentType: "paid_subscription",
      documentVersion: "terms-v1.2",
      documentRef: "/terms-v1.2.html",
      action: "agree",
      retentionClass: "transaction_5y",
      idempotencyKey: "paid:consent-0001",
      scope: { subscriptionConsentId: "consent-0001", shownAmount: 27000, interval: "month", provider: "toss" },
    });
  });

  it.each([
    ["approve", "agree"],
    ["decline", "decline"],
    ["withdraw", "withdraw"],
  ] as const)("guardian_payment %s → %s, 보호자 참조만", (decision, action) => {
    expect(guardianPaymentConsentEvent({ studentUserId: "stu", guardianConsentId: "g-0001", decision })).toEqual({
      subjectUserId: "stu",
      actorType: "guardian",
      guardianReference: "g-0001",
      consentType: "guardian_payment",
      documentVersion: "terms-v1.2",
      documentRef: "/terms-v1.2.html",
      scope: {},
      action,
      retentionClass: "transaction_5y",
      idempotencyKey: `guardian:g-0001:${decision}`,
    });
  });
});
