import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

// 토큰 검증(getUser)만 mock으로 대체한다. 동의 저장소는 메모리 fake를 주입한다.
const { getUserMock } = vi.hoisted(() => ({ getUserMock: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { getUser: getUserMock } })),
}));

const { createApp } = await import("../../app");
const { FakeLLMAdapter } = await import("../../infrastructure/ai/fake-adapter");
const { FakeConsentRepository } = await import("../../test-support/fakeConsentRepository");
const { createConsentService } = await import("./consentService");
const { OVERSEAS_TRANSFER_DOCUMENT_VERSION, TERMS_V1_2_DOCUMENT_VERSION } = await import("validation");

const AUTH = { Authorization: "Bearer valid-token" };
const BEFORE_CUTOVER = new Date("2026-12-22T10:00:00.000Z");
const AFTER_CUTOVER = new Date("2026-12-30T01:00:00.000Z");

function setup(now: Date = BEFORE_CUTOVER, metadata: unknown = {}) {
  const repository = new FakeConsentRepository(() => now);
  const app = createApp(new FakeLLMAdapter(), undefined, {
    consent: { service: createConsentService(repository, () => now), loadUserMetadata: () => Promise.resolve(metadata) },
  });
  return { app, repository };
}

const overseas = (bundle: "storage" | "ai_processing", action: "agree" | "decline" = "agree") => ({
  consentType: "overseas_transfer",
  documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
  action,
  scope: { bundle },
});

describe("동의 이력 API", () => {
  beforeEach(() => {
    getUserMock.mockReset();
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1", user_metadata: {} } }, error: null });
  });

  it("인증이 없으면 401이고 아무것도 기록하지 않는다", async () => {
    const { app, repository } = setup();
    const res = await request(app).post("/api/consents").send({ idempotencyKey: "key-12345678", events: [overseas("storage")] });
    expect(res.status).toBe(401);
    expect(repository.events).toHaveLength(0);
  });

  it("국외 이전 두 묶음을 따로 기록하고, 문서 정보·보관 등급은 서버 목록에서 채운다", async () => {
    const { app, repository } = setup();
    const res = await request(app)
      .post("/api/consents")
      .set(AUTH)
      .send({ idempotencyKey: "key-12345678", events: [overseas("storage"), overseas("ai_processing", "decline")] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ recorded: 2, duplicate: false });
    expect(repository.events.map((event) => [event.subjectUserId, event.actorType, event.scope, event.action, event.retentionClass, event.documentRef])).toEqual([
      ["user-1", "self", { bundle: "storage" }, "agree", "membership", "/privacy-v1.1.html"],
      ["user-1", "self", { bundle: "ai_processing" }, "decline", "membership", "/privacy-v1.1.html"],
    ]);
  });

  it("같은 멱등 키로 다시 보내면 한 번만 남는다", async () => {
    const { app, repository } = setup();
    const body = { idempotencyKey: "retry-key-0001", events: [overseas("storage")] };
    await request(app).post("/api/consents").set(AUTH).send(body);
    const second = await request(app).post("/api/consents").set(AUTH).send(body);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ recorded: 0, duplicate: true });
    expect(repository.events).toHaveLength(1);
  });

  it("다른 사용자의 같은 멱등 키는 부딪히지 않는다", async () => {
    const { app, repository } = setup();
    const body = { idempotencyKey: "same-key-0001", events: [overseas("storage")] };
    await request(app).post("/api/consents").set(AUTH).send(body);
    getUserMock.mockResolvedValue({ data: { user: { id: "user-2", user_metadata: {} } }, error: null });
    await request(app).post("/api/consents").set(AUTH).send(body);
    expect(repository.events.map((event) => event.subjectUserId)).toEqual(["user-1", "user-2"]);
  });

  it.each([
    ["목록에 없는 문서 버전", { idempotencyKey: "key-12345678", events: [{ ...overseas("storage"), documentVersion: "overseas-2099" }] }],
    ["본인이 기록할 수 없는 유형(결제 동의)", { idempotencyKey: "key-12345678", events: [{ consentType: "paid_subscription", documentVersion: TERMS_V1_2_DOCUMENT_VERSION, action: "agree" }] }],
    ["국외 이전인데 묶음 없음", { idempotencyKey: "key-12345678", events: [{ consentType: "overseas_transfer", documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION, action: "agree" }] }],
    ["같은 묶음 두 번", { idempotencyKey: "key-12345678", events: [overseas("storage"), overseas("storage")] }],
    ["멱등 키 없음", { events: [overseas("storage")] }],
    ["12/30 전 약관 v1.2 동의", { idempotencyKey: "key-12345678", events: [{ consentType: "terms", documentVersion: TERMS_V1_2_DOCUMENT_VERSION, action: "agree" }] }],
  ])("%s → 400, 기록 없음", async (_name, body) => {
    const { app, repository } = setup();
    const res = await request(app).post("/api/consents").set(AUTH).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
    expect(repository.events).toHaveLength(0);
  });

  it("GET /api/consents/me는 유형·묶음별 마지막 기록을 돌려준다", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const repository = new FakeConsentRepository(() => now);
    const app = createApp(new FakeLLMAdapter(), undefined, {
      consent: { service: createConsentService(repository, () => now), loadUserMetadata: () => Promise.resolve({}) },
    });
    await request(app).post("/api/consents").set(AUTH).send({ idempotencyKey: "first-0001", events: [overseas("storage"), overseas("ai_processing", "decline")] });
    now = new Date("2026-12-23T10:00:00.000Z");
    await request(app).post("/api/consents").set(AUTH).send({ idempotencyKey: "second-0001", events: [overseas("ai_processing")] });

    const res = await request(app).get("/api/consents/me").set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual(
      expect.arrayContaining([
        { consentType: "overseas_transfer", bundle: "storage", action: "agree", documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION, occurredAt: "2026-12-22T10:00:00.000Z" },
        { consentType: "overseas_transfer", bundle: "ai_processing", action: "agree", documentVersion: OVERSEAS_TRANSFER_DOCUMENT_VERSION, occurredAt: "2026-12-23T10:00:00.000Z" },
      ]),
    );
    expect(res.body.items).toHaveLength(2);
  });

  it("테이블이 없으면 503", async () => {
    const { app, repository } = setup();
    repository.missingTable = true;
    const res = await request(app).post("/api/consents").set(AUTH).send({ idempotencyKey: "key-12345678", events: [overseas("storage")] });
    expect(res.status).toBe(503);
    expect((await request(app).get("/api/consents/me").set(AUTH)).status).toBe(503);
  });

  describe("POST /api/consents/signup-sync", () => {
    const revised = (agreedAt: string) => ({
      age14_confirmed_at: agreedAt,
      terms_agreed_at: agreedAt,
      privacy_agreed_at: agreedAt,
      consent_policy_version: "2026-12-30",
    });

    it("12/30 뒤 개정본 동의를 terms·privacy_collection으로 한 번만 기록한다", async () => {
      const { app, repository } = setup(AFTER_CUTOVER, revised("2026-12-30T00:30:00.000Z"));
      const first = await request(app).post("/api/consents/signup-sync").set(AUTH);
      const second = await request(app).post("/api/consents/signup-sync").set(AUTH);
      expect(first.body).toEqual({ recorded: 2, reason: "recorded" });
      expect(second.body).toEqual({ recorded: 0, reason: "duplicate" });
      expect(repository.events.map((event) => [event.consentType, event.documentVersion, event.scope["clientAgreedAt"]])).toEqual([
        ["terms", "terms-v1.2", "2026-12-30T00:30:00.000Z"],
        ["privacy_collection", "privacy-v1.1", "2026-12-30T00:30:00.000Z"],
      ]);
    });

    it("메타데이터(terms_agreed_at)를 바꿔 여러 번 불러도 (회원, 유형, 버전)당 한 행 — 키·scope에 원문을 넣지 않는다", async () => {
      let metadata: unknown = revised("2026-12-30T00:30:00.000Z");
      const repository = new FakeConsentRepository(() => AFTER_CUTOVER);
      const app = createApp(new FakeLLMAdapter(), undefined, {
        consent: { service: createConsentService(repository, () => AFTER_CUTOVER), loadUserMetadata: () => Promise.resolve(metadata) },
      });
      expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 2, reason: "recorded" });
      for (const agreedAt of ["2026-12-30T00:31:00.000Z", "2026-12-30T09:31:00+09:00", "2026-12-31T00:00:00Z"]) {
        metadata = revised(agreedAt);
        const res = await request(app).post("/api/consents/signup-sync").set(AUTH);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ recorded: 0, reason: "duplicate" });
      }
      expect(repository.events).toHaveLength(2);
      expect(repository.events.map((event) => event.idempotencyKey)).toEqual([
        "signup-sync:user-1:terms:terms-v1.2",
        "signup-sync:user-1:privacy_collection:privacy-v1.1",
      ]);
      expect(repository.events.every((event) => event.scope["clientAgreedAt"] === "2026-12-30T00:30:00.000Z")).toBe(true);
    });

    it("scope의 참고 시각은 서버가 다시 만든 ISO(원문 문자열이 아니다)", async () => {
      const { app, repository } = setup(AFTER_CUTOVER, revised("2026-12-30T09:30:00+09:00"));
      expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 2, reason: "recorded" });
      expect(repository.events.map((event) => event.scope)).toEqual([
        { source: "signup_metadata", clientAgreedAt: "2026-12-30T00:30:00.000Z" },
        { source: "signup_metadata", clientAgreedAt: "2026-12-30T00:30:00.000Z" },
      ]);
    });

    it("300자가 넘는 terms_agreed_at도 500이 아니다 — 길이 상한을 넘으면 개정본 동의로 보지 않는다", async () => {
      const long = `2026-12-30T00:30:00.000Z${" ".repeat(400)}`;
      const { app, repository } = setup(AFTER_CUTOVER, revised(long));
      const res = await request(app).post("/api/consents/signup-sync").set(AUTH);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ recorded: 0, reason: "no_revised_consent" });
      expect(repository.events).toHaveLength(0);
    });

    it("12/30 전에는 기록하지 않는다", async () => {
      const { app, repository } = setup(BEFORE_CUTOVER, revised("2026-12-22T09:00:00.000Z"));
      const res = await request(app).post("/api/consents/signup-sync").set(AUTH);
      expect(res.body).toEqual({ recorded: 0, reason: "before_cutover" });
      expect(repository.events).toHaveLength(0);
    });

    it("구버전 동의·전환 전 시각의 개정 버전 표기는 개정본 동의로 기록하지 않는다", async () => {
      for (const metadata of [
        { ...revised("2026-12-30T01:00:00.000Z"), consent_policy_version: "2026-10-29" },
        revised("2026-12-20T00:00:00.000Z"),
        {},
      ]) {
        const { app, repository } = setup(AFTER_CUTOVER, metadata);
        const res = await request(app).post("/api/consents/signup-sync").set(AUTH);
        expect(res.body.reason).toBe("no_revised_consent");
        expect(repository.events).toHaveLength(0);
      }
    });

    describe("가입 국외 이전 동의(S02, 정책 2026-12 P1b)", () => {
      // 요청 제한(rateLimiter)은 사용자별 전역 카운터라 테스트마다 다른 회원으로 부른다.
      let uid = "s02-user-0";
      let seq = 0;
      beforeEach(() => {
        seq += 1;
        uid = `s02-user-${seq}`;
        getUserMock.mockResolvedValue({ data: { user: { id: uid, user_metadata: {} } }, error: null });
      });
      const s02 = (agreedAt: string, ai?: "agree" | "decline") => ({
        overseas_storage_agreed_at: agreedAt,
        overseas_document_version: OVERSEAS_TRANSFER_DOCUMENT_VERSION,
        ...(ai ? { overseas_ai_processing: ai } : {}),
      });

      it("약관 + S02(storage agree·ai decline)를 기록하고 키는 묶음별로 고정", async () => {
        const at = "2026-12-30T00:30:00.000Z";
        const { app, repository } = setup(AFTER_CUTOVER, { ...revised(at), ...s02(at, "decline") });
        const first = await request(app).post("/api/consents/signup-sync").set(AUTH);
        expect(first.body).toEqual({ recorded: 4, reason: "recorded" });
        expect(repository.events.map((e) => [e.consentType, e.scope["bundle"] ?? null, e.action, e.retentionClass, e.idempotencyKey])).toEqual([
          ["terms", null, "agree", "membership", `signup-sync:${uid}:terms:terms-v1.2`],
          ["privacy_collection", null, "agree", "membership", `signup-sync:${uid}:privacy_collection:privacy-v1.1`],
          ["overseas_transfer", "storage", "agree", "membership", `signup-sync:${uid}:overseas_transfer:storage:${OVERSEAS_TRANSFER_DOCUMENT_VERSION}`],
          ["overseas_transfer", "ai_processing", "decline", "membership", `signup-sync:${uid}:overseas_transfer:ai_processing:${OVERSEAS_TRANSFER_DOCUMENT_VERSION}`],
        ]);
        expect(repository.events[2]?.scope).toEqual({ bundle: "storage", source: "signup_metadata", clientAgreedAt: at });
        expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 0, reason: "duplicate" });
        expect(repository.events).toHaveLength(4);
      });

      it("약관 묶음과 분리 insert — 약관이 이미 기록된 회원의 S02가 버려지지 않는다", async () => {
        const at = "2026-12-30T00:30:00.000Z";
        let metadata: unknown = revised(at);
        const repository = new FakeConsentRepository(() => AFTER_CUTOVER);
        const insertSpy = vi.spyOn(repository, "insertEvents");
        const app = createApp(new FakeLLMAdapter(), undefined, {
          consent: { service: createConsentService(repository, () => AFTER_CUTOVER), loadUserMetadata: () => Promise.resolve(metadata) },
        });
        expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 2, reason: "recorded" });
        metadata = { ...revised(at), ...s02(at, "agree") };
        expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 2, reason: "recorded" });
        expect(repository.events.map((e) => [e.consentType, e.scope["bundle"] ?? null, e.action])).toEqual([
          ["terms", null, "agree"],
          ["privacy_collection", null, "agree"],
          ["overseas_transfer", "storage", "agree"],
          ["overseas_transfer", "ai_processing", "agree"],
        ]);
        // 두 번째 호출: 약관 묶음 insert(duplicate) 1번 + S02 묶음 insert 1번 — 한 묶음에 섞이지 않는다.
        const batches = insertSpy.mock.calls.map(([events]) => events.map((e) => e.consentType));
        expect(batches).toEqual([
          ["terms", "privacy_collection"],
          ["terms", "privacy_collection"],
          ["overseas_transfer", "overseas_transfer"],
        ]);
      });

      it("ai 선택값이 없으면 storage만, storage 일시가 없으면 아무것도 남기지 않는다", async () => {
        const at = "2026-12-30T00:30:00.000Z";
        const onlyStorage = setup(AFTER_CUTOVER, s02(at));
        expect((await request(onlyStorage.app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 1, reason: "recorded" });
        expect(onlyStorage.repository.events.map((e) => e.scope["bundle"])).toEqual(["storage"]);

        const noStorage = setup(AFTER_CUTOVER, { overseas_ai_processing: "decline", overseas_document_version: OVERSEAS_TRANSFER_DOCUMENT_VERSION });
        expect((await request(noStorage.app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 0, reason: "no_revised_consent" });
        expect(noStorage.repository.events).toHaveLength(0);
      });

      it("모르는 문서 버전·시행 전 시각·너무 긴 값은 기록하지 않는다", async () => {
        for (const metadata of [
          { ...s02("2026-12-30T00:30:00.000Z", "agree"), overseas_document_version: "overseas-transfer-1999" },
          s02("2026-12-29T14:59:59.999Z", "agree"),
          s02(`2026-12-30T00:30:00.000Z${" ".repeat(80)}`, "agree"),
        ]) {
          const { app, repository } = setup(AFTER_CUTOVER, metadata);
          expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 0, reason: "no_revised_consent" });
          expect(repository.events).toHaveLength(0);
        }
      });

      it("시행 경계: 12/29 23:59:59 KST 호출은 before_cutover, 12/30 00:00 KST 동의는 기록", async () => {
        const at = "2026-12-29T15:00:00.000Z";
        const before = setup(new Date("2026-12-29T14:59:59.000Z"), s02(at, "agree"));
        expect((await request(before.app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 0, reason: "before_cutover" });
        const after = setup(new Date(at), s02(at, "agree"));
        expect((await request(after.app).post("/api/consents/signup-sync").set(AUTH)).body).toEqual({ recorded: 2, reason: "recorded" });
      });

      it("S02 테이블 없음 → 503", async () => {
        const { app, repository } = setup(AFTER_CUTOVER, s02("2026-12-30T00:30:00.000Z", "agree"));
        repository.missingTable = true;
        expect((await request(app).post("/api/consents/signup-sync").set(AUTH)).status).toBe(503);
      });
    });
  });
});
