/**
 * 결제 3-2 순수 모듈 단위 테스트(계획 §7): 웹훅 서명·전송 시각 해석, 빌링키 지문, 결제 실패 분류, 일 1회 게이트, 알림 level·억제·집계.
 * 변이(조건 반전·상수 변경·분기 제거)를 잡도록 경계값을 직접 본다.
 */
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signTossWebhook } from "../../test-support/tossWebhookSigner";
import { createBillingKeyFingerprinter } from "./billingKeyFingerprint";
import { classifyChargeFailure } from "./chargeFailure";
import { dailyJobDue } from "./dailyJobGate";
import {
  ALERT_AGGREGATE_WINDOW_MS,
  alertKey,
  alertLevel,
  alertStep,
  billingAlert,
  createAlertSuppressor,
  flushBillingAlerts,
  resetBillingAlerts,
  setBillingAlertClock,
  type BillingAlertFields,
  type BillingAlertKind,
} from "./opsAlert";
import { nextResendDelayMs } from "./refundService";
import { parseSignatureHeader, parseTransmissionTime, verifyTossWebhookSignature, WEBHOOK_MAX_SKEW_MS } from "./tossWebhookSignature";

const HEX_SECRET = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const NOW = Date.parse("2027-01-29T03:00:00Z");
const NOW_S = String(Math.floor(NOW / 1000));
const BODY = Buffer.from('{"eventType":"BILLING_DELETED","createdAt":"2027-01-29T12:00:00","data":{"billingKey":"BK_SECRET_1","reason":null}}', "utf8");

function verify(signature: string | undefined, time: string | undefined, extra: { keyFormat?: "utf8" | "hex"; body?: Buffer; secret?: string } = {}) {
  return verifyTossWebhookSignature({
    rawBody: extra.body ?? BODY,
    signatureHeader: signature,
    transmissionTime: time,
    secret: extra.secret ?? HEX_SECRET,
    keyFormat: extra.keyFormat,
    nowMs: NOW,
  });
}

describe("tossWebhookSignature", () => {
  it("utf8 키로 서명한 것은 variant utf8, hex 키로 서명한 것은 variant hex로 통과", () => {
    const utf = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S, variant: "utf8" });
    const hex = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S, variant: "hex" });
    expect(verify(utf.signature, utf.time)).toMatchObject({ ok: true, variant: "utf8" });
    expect(verify(hex.signature, hex.time)).toMatchObject({ ok: true, variant: "hex" });
  });

  it("TOSS_WEBHOOK_KEY_FORMAT을 고정하면 다른 방식 서명은 거부", () => {
    const hex = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S, variant: "hex" });
    expect(verify(hex.signature, hex.time, { keyFormat: "utf8" })).toEqual({ ok: false, reason: "mismatch" });
    expect(verify(hex.signature, hex.time, { keyFormat: "hex" })).toMatchObject({ ok: true, variant: "hex" });
  });

  it("hex가 아닌 키는 hex 해석을 건너뛴다(utf8만)", () => {
    const secret = "not-hex-secret";
    const utf = signTossWebhook(BODY, secret, { time: NOW_S });
    expect(verify(utf.signature, utf.time, { secret })).toMatchObject({ ok: true, variant: "utf8" });
    expect(verify(utf.signature, utf.time, { secret, keyFormat: "hex" })).toEqual({ ok: false, reason: "mismatch" });
  });

  it("v1 서명 여러 개 중 하나만 맞아도 통과, v0·형식 틀린 조각은 무시", () => {
    const signed = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S, decoys: ["AAAA", "!!!"] });
    expect(verify(`v0:zzz,${signed.signature}`, signed.time)).toMatchObject({ ok: true });
    expect(parseSignatureHeader("v1:AAAA, v2:BBBB ,v1:,v1:###")).toHaveLength(1);
  });

  it("본문 1바이트·시각 문자열이 달라도 불일치", () => {
    const signed = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S });
    expect(verify(signed.signature, signed.time, { body: Buffer.concat([BODY, Buffer.from(" ")]) })).toEqual({ ok: false, reason: "mismatch" });
    expect(verify(signed.signature, String(Number(NOW_S) + 1))).toEqual({ ok: false, reason: "mismatch" });
  });

  it("서명 없음·시각 없음·해석 불가·5분 초과는 각각 거부, 5분 경계는 통과", () => {
    const signed = signTossWebhook(BODY, HEX_SECRET, { time: NOW_S });
    expect(verify(undefined, signed.time)).toEqual({ ok: false, reason: "missing_signature" });
    expect(verify("v2:abc", signed.time)).toEqual({ ok: false, reason: "missing_signature" });
    expect(verify(signed.signature, undefined)).toEqual({ ok: false, reason: "missing_time" });
    expect(verify(signed.signature, "yesterday")).toEqual({ ok: false, reason: "invalid_time" });
    const edge = String(Math.floor((NOW - WEBHOOK_MAX_SKEW_MS) / 1000));
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: edge }).signature, edge)).toMatchObject({ ok: true });
    const late = String(Math.floor((NOW - WEBHOOK_MAX_SKEW_MS) / 1000) - 1);
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: late }).signature, late)).toEqual({ ok: false, reason: "time_skew" });
    const future = String(Math.floor((NOW + WEBHOOK_MAX_SKEW_MS) / 1000) + 1);
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: future }).signature, future)).toEqual({ ok: false, reason: "time_skew" });
  });

  it("transmission-time: epoch 초·밀리초·ISO 모두 해석", () => {
    expect(parseTransmissionTime(NOW_S)?.getTime()).toBe(Math.floor(NOW / 1000) * 1000);
    expect(parseTransmissionTime(String(NOW))?.getTime()).toBe(NOW);
    expect(parseTransmissionTime("2027-01-29T12:00:00+09:00")?.getTime()).toBe(NOW);
    expect(parseTransmissionTime("2027-01-29T03:00:00.000Z")?.getTime()).toBe(NOW);
    expect(parseTransmissionTime("")).toBeNull();
    expect(parseTransmissionTime("12ab")).toBeNull();
    expect(parseTransmissionTime("Fri, 29 Jan 2027 03:00:00 GMT")).toBeNull();
    const iso = "2027-01-29T03:00:00Z";
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: iso }).signature, iso)).toMatchObject({ ok: true });
    const ms = String(NOW);
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: ms }).signature, ms)).toMatchObject({ ok: true });
  });

  it("오프셋 없는 ISO는 KST(+09:00)로, 소수점 epoch 초도 받는다 — 프로세스 TZ와 무관(QA MEDIUM-2)", () => {
    const original = process.env["TZ"];
    try {
      for (const tz of ["UTC", "Asia/Seoul", "America/New_York"]) {
        process.env["TZ"] = tz;
        expect(parseTransmissionTime("2027-01-29T12:00:00")?.getTime()).toBe(NOW);
        expect(parseTransmissionTime("2027-01-29T12:00:00.500")?.getTime()).toBe(NOW + 500);
        expect(parseTransmissionTime("2027-01-29T12:00")?.getTime()).toBe(NOW);
        expect(parseTransmissionTime("2027-01-29T03:00:00Z")?.getTime()).toBe(NOW);
        expect(parseTransmissionTime("2027-01-29T12:00:00+0900")?.getTime()).toBe(NOW);
        expect(parseTransmissionTime("2027-01-29T03:00:00z")?.getTime()).toBe(NOW);
        const local = "2027-01-29T12:00:00";
        expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: local }).signature, local)).toMatchObject({ ok: true });
      }
    } finally {
      if (original === undefined) delete process.env["TZ"];
      else process.env["TZ"] = original;
    }
    expect(parseTransmissionTime(`${NOW_S}.123`)?.getTime()).toBe(Number(NOW_S) * 1000 + 123);
    expect(parseTransmissionTime(`${NOW}.4`)?.getTime()).toBe(NOW);
    expect(parseTransmissionTime("1.2.3")).toBeNull();
    expect(parseTransmissionTime("2027-01-29 12:00:00")).toBeNull();
    expect(parseTransmissionTime("2027-01-29T12:00:00+09")).toBeNull();
    const fractional = `${NOW_S}.250`;
    expect(verify(signTossWebhook(BODY, HEX_SECRET, { time: fractional }).signature, fractional)).toMatchObject({ ok: true });
  });

  it("서명 대상은 원문 + ':' + 시각(문서 규칙 그대로)", () => {
    const mac = createHmac("sha256", Buffer.from(HEX_SECRET, "utf8")).update(`${BODY.toString("utf8")}:${NOW_S}`).digest("base64");
    expect(verify(`v1:${mac}`, NOW_S)).toMatchObject({ ok: true, variant: "utf8" });
  });
});

describe("billingKeyFingerprint", () => {
  it("결정적·키마다 다름·빌링키 원문이 결과에 없음·64자 hex", () => {
    const a = createBillingKeyFingerprinter(Buffer.alloc(32, 7));
    const b = createBillingKeyFingerprinter(Buffer.alloc(32, 8));
    expect(a("BK_1")).toBe(a("BK_1"));
    expect(a("BK_1")).not.toBe(a("BK_2"));
    expect(a("BK_1")).not.toBe(b("BK_1"));
    expect(a("BK_1")).toMatch(/^[0-9a-f]{64}$/);
    // HKDF 파생 키를 쓴다(암호화 키로 바로 HMAC하지 않는다).
    expect(a("BK_1")).not.toBe(createHmac("sha256", Buffer.alloc(32, 7)).update("BK_1").digest("hex"));
    expect(() => createBillingKeyFingerprinter(Buffer.alloc(16))).toThrow();
  });
});

describe("classifyChargeFailure(T3-b)", () => {
  it.each([
    ["REJECT_CARD_PAYMENT", "card"],
    ["REJECT_ACCOUNT_PAYMENT", "card"],
    ["REJECT_CARD_COMPANY", "card"],
    ["INVALID_REJECT_CARD", "card"],
    ["INVALID_STOPPED_CARD", "card"],
    ["INVALID_CARD_LOST_OR_STOLEN", "card"],
    ["INVALID_CARD_EXPIRATION", "card"],
    ["INVALID_CARD_NUMBER", "card"],
    ["EXCEED_MAX_AUTH_COUNT", "card"],
    ["KYC_BLOCKED", "card"],
    ["INVALID_BILL_KEY_REQUEST", "billing_key"],
    ["NOT_FOUND_BILLING", "billing_key"],
    ["NOT_MATCHES_CUSTOMER_KEY", "billing_key"],
    ["INVALID_REQUEST", "system"],
    ["BELOW_MINIMUM_AMOUNT", "system"],
    ["UNAUTHORIZED_KEY", "system"],
    ["INCORRECT_BASIC_AUTH_FORMAT", "system"],
    ["NOT_FOUND_PAYMENT", "system"],
    ["SOMETHING_NEW", "system"],
  ])("%s → %s", (code, expected) => {
    expect(classifyChargeFailure(code)).toBe(expected);
  });
});

describe("dailyJobGate", () => {
  const options = { startHourKst: 4, startMinuteKst: 30, intervalMs: 20 * 3600_000, retrySpacingMs: 30 * 60_000 };
  const at = (kst: string) => new Date(`${kst}+09:00`);
  it("KST 04:30 전에는 실행하지 않고 04:30부터 실행", () => {
    expect(dailyJobDue(null, at("2027-01-31T04:29"), options).due).toBe(false);
    expect(dailyJobDue(null, at("2027-01-31T04:30"), options).due).toBe(true);
  });
  it("마지막 성공 20시간 안이면 건너뛰고, 마지막 시도 30분 안이면 건너뛴다", () => {
    const success = { lastFinishedAt: at("2027-01-30T05:00"), lastResult: { succeededAt: at("2027-01-30T05:00").toISOString() } };
    expect(dailyJobDue(success, at("2027-01-31T00:59"), { ...options, startHourKst: 0, startMinuteKst: 0 }).due).toBe(false);
    expect(dailyJobDue(success, at("2027-01-31T01:00"), { ...options, startHourKst: 0, startMinuteKst: 0 }).due).toBe(true);
    const tried = { lastFinishedAt: at("2027-01-31T04:40"), lastResult: { succeededAt: null } };
    expect(dailyJobDue(tried, at("2027-01-31T05:09"), options).due).toBe(false);
    expect(dailyJobDue(tried, at("2027-01-31T05:10"), options).due).toBe(true);
  });
});

describe("opsAlert level·억제·집계(§5)", () => {
  afterEach(() => {
    resetBillingAlerts();
    vi.restoreAllMocks();
  });

  it("level: 정해진 warn 종류만 warn, 나머지는 critical", () => {
    expect(alertLevel("billing_key_deleted")).toBe("warn");
    expect(alertLevel("tick_gap")).toBe("warn");
    expect(alertLevel("renewal_overdue")).toBe("critical");
    expect(alertLevel("refund_replay_stuck")).toBe("critical");
    expect(alertLevel("toss_unknown_order")).toBe("critical");
  });

  it("같은 키는 즉시 → 10분 → 1시간 → 6시간 → 24시간 간격으로만 다시 내고, 억제분은 repeat로 붙는다", () => {
    let now = 0;
    const s = createAlertSuppressor(() => now);
    const f = { orderId: "pq_x" };
    expect(s.decide("amount_mismatch", f)).toEqual({ emit: true, repeat: 0 });
    now = 9 * 60_000;
    expect(s.decide("amount_mismatch", f).emit).toBe(false);
    now = 10 * 60_000;
    expect(s.decide("amount_mismatch", f)).toEqual({ emit: true, repeat: 1 });
    now += 59 * 60_000;
    expect(s.decide("amount_mismatch", f).emit).toBe(false);
    now += 60_000;
    expect(s.decide("amount_mismatch", f)).toEqual({ emit: true, repeat: 1 });
    now += 6 * 3600_000 - 1;
    expect(s.decide("amount_mismatch", f).emit).toBe(false);
    now += 1;
    expect(s.decide("amount_mismatch", f).emit).toBe(true);
    now += 24 * 3600_000 - 1;
    expect(s.decide("amount_mismatch", f).emit).toBe(false);
    now += 1;
    expect(s.decide("amount_mismatch", f).emit).toBe(true);
    // 다른 키(주문·코드)는 따로 센다.
    expect(s.decide("amount_mismatch", { orderId: "pq_y" }).emit).toBe(true);
    expect(s.decide("amount_mismatch", { orderId: "pq_x", code: "C" }).emit).toBe(true);
  });

  it("소음 종류도 같은 키의 반복만 10분 집계: 첫 건 즉시, 창 안 반복은 flush 요약 1줄(repeat, 같은 식별자)", () => {
    let now = 0;
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    setBillingAlertClock(() => now);
    for (let i = 0; i < 5; i += 1) billingAlert("job_failed", { orderId: "o1", detail: `reconcile: 실패 ${i}` });
    expect(lines).toHaveLength(1);
    expect(flushBillingAlerts()).toBe(0);
    now = ALERT_AGGREGATE_WINDOW_MS;
    expect(flushBillingAlerts()).toBe(1);
    expect(lines[1]).toContain('"repeat":4');
    expect(lines[1]).toContain('"orderId":"o1"');
    expect(lines[1]).toContain("(reconcile)");
    expect(lines[1]).toContain('"level":"critical"');
    expect(flushBillingAlerts()).toBe(0);
    billingAlert("webhook_signature_invalid", { code: "mismatch" });
    billingAlert("webhook_signature_invalid", { code: "mismatch" });
    expect(lines.filter((l) => l.includes("webhook_signature_invalid"))).toHaveLength(1);
    expect(lines.at(-1)).toContain('"level":"warn"');
  });

  it("식별자(사용자·otid·주문·구독·code·단계)가 다른 critical 8건은 8줄 모두 즉시 나간다(QA MEDIUM-1)", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    setBillingAlertClock(() => 0);
    const inputs: [BillingAlertKind, BillingAlertFields][] = [
      ["apple_owned_by_other_user", { userId: "aaaa1111-0000-4000-8000-000000000001", otid: "2000000001" }],
      ["apple_owned_by_other_user", { userId: "bbbb2222-0000-4000-8000-000000000002", otid: "2000000001" }],
      ["apple_owned_by_other_user", { userId: "aaaa1111-0000-4000-8000-000000000001", otid: "3000000002" }],
      ["fingerprint_conflict", { userId: "cccc3333-0000-4000-8000-000000000003" }],
      ["fingerprint_conflict", { userId: "dddd4444-0000-4000-8000-000000000004" }],
      ["job_failed", { detail: "reconcile: boom" }],
      ["job_failed", { detail: "renewals: boom" }],
      ["job_failed", { step: "toss_daily", detail: "x" }],
    ];
    for (const [kind, fields] of inputs) billingAlert(kind, fields);
    expect(lines).toHaveLength(8);
    expect(new Set(inputs.map(([k, f]) => alertKey(k, f))).size).toBe(8);
    expect(lines.filter((l) => l.includes('"user":"aaaa****"'))).toHaveLength(2);
    expect(lines.filter((l) => l.includes('"user":"bbbb****"'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('"otid":"300000****"'))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("aaaa1111-0000");
    expect(alertStep({ detail: "renewals: boom" })).toBe("renewals");
    expect(alertStep({ step: "s1", detail: "a: b" })).toBe("s1");
  });

  it("알림 줄에는 kind가 먼저, 사용자 id는 앞 4자만, detail은 200자 제한", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    billingAlert("renewal_overdue", { userId: "abcdef12-0000-4000-8000-000000000001", detail: "x".repeat(300) });
    expect(lines[0]).toMatch(/^\[billing-alert\] \{"kind":"renewal_overdue","level":"critical"/);
    expect(lines[0]).not.toContain("abcdef12-0000");
    expect(lines[0]).not.toContain("x".repeat(201));
  });
});

describe("미확정 환불 재전송 백오프(§1.1)", () => {
  it("10분 → 30분 → 2시간 → 6시간 → 24시간(이후 24시간)", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(nextResendDelayMs)).toEqual([600_000, 1_800_000, 7_200_000, 21_600_000, 86_400_000, 86_400_000, 86_400_000]);
    expect(nextResendDelayMs(0)).toBe(600_000);
  });
});
