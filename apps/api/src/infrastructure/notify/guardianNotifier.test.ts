import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_OUTBOX_FILE, DevOutboxGuardianNotifier, DisabledGuardianNotifier, resolveGuardianNotifier } from "./guardianNotifier";

let dir: string;

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  dir = await mkdtemp(join(tmpdir(), "pq-outbox-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("guardianNotifier (Q-O5)", () => {
  it("dev-outbox: 링크 원문은 파일(0600)에만, 콘솔은 마스킹", async () => {
    const notifier = new DevOutboxGuardianNotifier(dir);
    const link = "https://pocketq.test/guardian-consent/TOKEN_RAW_VALUE_aaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    await notifier.sendConsentRequest({ to: "parent@example.com", studentNickname: "학생", link, expiresAt: new Date("2027-01-17T05:00:00Z") });
    await notifier.sendDecisionReceipt({ to: "parent@example.com", decision: "approved", revokeLink: "https://pocketq.test/guardian-consent/revoke/REVOKE_RAW" });
    const file = join(dir, DEV_OUTBOX_FILE);
    const lines = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ type: "consent_request", to: "parent@example.com", link });
    expect(lines[1]).toMatchObject({ type: "decision_receipt", decision: "approved", revokeLink: "https://pocketq.test/guardian-consent/revoke/REVOKE_RAW" });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const logged = JSON.stringify(vi.mocked(console.info).mock.calls);
    expect(logged).not.toContain("TOKEN_RAW_VALUE");
    expect(logged).not.toContain("REVOKE_RAW");
    expect(logged).not.toContain("parent@example.com");
    expect(logged).toContain("pa****@example.com");
  });

  it("운영 기본은 Disabled(available false), 운영에서 dev-outbox 지정도 Disabled", async () => {
    expect(resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "production", guardianNotifier: "dev-outbox" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "development", guardianNotifier: "" }).available).toBe(false);
    expect(resolveGuardianNotifier({ nodeEnv: "development", guardianNotifier: "dev-outbox" }, dir)).toBeInstanceOf(DevOutboxGuardianNotifier);
    await expect(new DisabledGuardianNotifier().sendConsentRequest()).rejects.toThrow();
  });
});
