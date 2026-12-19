import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import express from "express";
import { errorHandler } from "../../middleware/error-handler";
import { FakeLegalNoticeDeliveryRepository, FakeMemberDirectory, FakeNcpMailClient } from "../../test-support/fakeLegalNoticeStore";
import { createLegalNoticeJob } from "./legalNoticeJob";
import { createLegalNoticeRouter } from "./legalNotice.router";

const SECRET = "cron-secret-for-tests";

function app(cronSecret: string, enabled = true) {
  const mailer = new FakeNcpMailClient();
  const job = createLegalNoticeJob({
    enabled,
    mailer,
    webOrigin: "https://pocketq.example.com",
    nodeEnv: "production",
    repository: new FakeLegalNoticeDeliveryRepository(),
    directory: new FakeMemberDirectory([{ userId: "u1", email: "a@example.com", createdAt: new Date("2026-11-01T00:00:00Z") }]),
    clock: () => new Date("2026-12-22T09:00:00.000Z"),
  });
  const server = express();
  server.use(createLegalNoticeRouter({ job, cronSecret }));
  server.use(errorHandler);
  return { server, mailer };
}

describe("/internal/legal-notice/*", () => {
  beforeEach(() => vi.spyOn(console, "info").mockImplementation(() => undefined));
  afterEach(() => vi.restoreAllMocks());

  it("CRON_SECRET이 비면 503, 틀리면 401 — 보내지 않는다", async () => {
    const closed = app("");
    expect((await request(closed.server).post("/internal/legal-notice/tick").set("Authorization", `Bearer ${SECRET}`)).status).toBe(503);
    const wrong = app(SECRET);
    expect((await request(wrong.server).post("/internal/legal-notice/tick").set("Authorization", "Bearer nope")).status).toBe(401);
    expect((await request(wrong.server).get("/internal/legal-notice/preview")).status).toBe(401);
    expect(wrong.mailer.sent).toHaveLength(0);
  });

  it("미리보기는 보내지 않고, tick은 한 통을 보낸다", async () => {
    const { server, mailer } = app(SECRET);
    const preview = await request(server).get("/internal/legal-notice/preview").set("Authorization", `Bearer ${SECRET}`);
    expect(preview.status).toBe(200);
    expect(preview.body.counts).toMatchObject({ targets: 1, notStarted: 1 });
    expect(mailer.sent).toHaveLength(0);
    const tick = await request(server).post("/internal/legal-notice/tick").set("Authorization", `Bearer ${SECRET}`);
    expect(tick.body).toMatchObject({ ran: true, sent: 1 });
    expect(mailer.sent).toHaveLength(1);
  });
});
