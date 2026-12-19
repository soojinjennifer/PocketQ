import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NcpMailError } from "../../infrastructure/notify/ncp/ncpMailClient";
import type { LegalNoticeMember } from "../../infrastructure/persistence/legalNoticeDeliveryRepository";
import { FakeLegalNoticeDeliveryRepository, FakeMemberDirectory, FakeNcpMailClient } from "../../test-support/fakeLegalNoticeStore";
import { createLegalNoticeJob, emailHash, isUsableWebOrigin, LEGAL_NOTICE_2026_12_22, type LegalNoticeJobDeps } from "./legalNoticeJob";

const OPEN = new Date("2026-12-22T09:00:00.000Z"); // 12/22 18:00 KST
const ORIGIN = "https://pocketq.example.com";

function member(n: number, createdAt = "2026-11-01T00:00:00.000Z"): LegalNoticeMember {
  return { userId: `user-${n}`, email: `member${n}@example.com`, createdAt: new Date(createdAt) };
}

function setup(overrides: Partial<LegalNoticeJobDeps> = {}, members: LegalNoticeMember[] = [member(1), member(2), member(3)]) {
  let now = OPEN;
  const repository = new FakeLegalNoticeDeliveryRepository();
  const mailer = new FakeNcpMailClient();
  const job = createLegalNoticeJob({
    enabled: true,
    mailer,
    webOrigin: ORIGIN,
    nodeEnv: "production",
    repository,
    directory: new FakeMemberDirectory(members),
    clock: () => now,
    ...overrides,
  });
  return { job, repository, mailer, setNow: (date: Date) => (now = date) };
}

describe("법정 고지 메일 작업", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("스위치가 꺼져 있으면 보내지도 기록하지도 않는다", async () => {
    const { job, repository, mailer } = setup({ enabled: false });
    expect(await job.tick()).toMatchObject({ ran: false, reason: "disabled" });
    expect(mailer.sent).toHaveLength(0);
    expect(repository.rows).toHaveLength(0);
  });

  it("2026-12-22 18:00 KST 전에는 보내지 않고, 그 시각부터 보낸다", async () => {
    const { job, mailer, setNow } = setup();
    setNow(new Date(OPEN.getTime() - 1));
    expect(await job.tick()).toMatchObject({ ran: false, reason: "before_window" });
    expect(mailer.sent).toHaveLength(0);
    setNow(OPEN);
    expect(await job.tick()).toMatchObject({ ran: true, sent: 3, remaining: 0 });
    expect(mailer.sent.map((mail) => mail.to)).toEqual(["member1@example.com", "member2@example.com", "member3@example.com"]);
  });

  it("1/22 적용 시각부터는 보내지 않는다", async () => {
    const { job, mailer, setNow } = setup();
    setNow(new Date(LEGAL_NOTICE_2026_12_22.sendUntil));
    expect(await job.tick()).toMatchObject({ ran: false, reason: "after_window" });
    expect(mailer.sent).toHaveLength(0);
  });

  it("두 번 tick해도 회원당 한 통이다(동시 tick 포함)", async () => {
    const { job, mailer, repository } = setup();
    await job.tick();
    await job.tick();
    expect(mailer.sent).toHaveLength(3);

    const other = setup();
    await Promise.all([other.job.tick(), other.job.tick()]);
    expect(other.mailer.sent).toHaveLength(3);
    expect(repository.rows.every((row) => row.status === "sent" && row.emailHash === emailHash(`member${row.userId.slice(5)}@example.com`))).toBe(true);
  });

  it("같은 저장소를 쓰는 두 작업 인스턴스(두 서버)가 동시에 돌아도 한 통씩만 보낸다", async () => {
    const repository = new FakeLegalNoticeDeliveryRepository();
    const mailer = new FakeNcpMailClient();
    const deps = { enabled: true, mailer, webOrigin: ORIGIN, nodeEnv: "production", repository, directory: new FakeMemberDirectory([member(1), member(2)]), clock: () => OPEN };
    await Promise.all([createLegalNoticeJob(deps).tick(), createLegalNoticeJob(deps).tick()]);
    expect(mailer.sent).toHaveLength(2);
  });

  it("묶음 크기만큼 보내고 다음 tick이 이어 간다", async () => {
    const { job, mailer } = setup({ batchSize: 2 });
    expect(await job.tick()).toMatchObject({ sent: 2, remaining: 1 });
    expect(await job.tick()).toMatchObject({ sent: 1, remaining: 0 });
    expect(mailer.sent).toHaveLength(3);
  });

  it("일부 실패는 'retry'로 남기고 간격이 지난 뒤 다음 tick에서 다시 보낸다", async () => {
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 60_000 });
    mailer.failFor("member2@example.com", new NcpMailError("server", true, 503, null));
    expect(await job.tick()).toMatchObject({ sent: 2, retryScheduled: 1, failed: 0, remaining: 1 });
    expect(repository.rows.find((row) => row.userId === "user-2")).toMatchObject({ status: "retry", attempts: 1, error: "server 503" });

    // 간격 전에는 다시 보내지 않는다.
    expect(await job.tick()).toMatchObject({ attempted: 0, remaining: 1 });
    setNow(new Date(OPEN.getTime() + 60_000));
    expect(await job.tick()).toMatchObject({ sent: 1, remaining: 0 });
    expect(repository.rows.find((row) => row.userId === "user-2")).toMatchObject({ status: "sent", attempts: 2 });
    expect(mailer.sent.filter((mail) => mail.to === "member2@example.com")).toHaveLength(1);
  });

  it("재시도 불가 오류는 'failed'로 두고 다시 보내지 않는다. 응답 형식 오류(발송 여부 불명)도 같다", async () => {
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 0 });
    mailer.failFor("member1@example.com", new NcpMailError("rejected", false, 400, null), false);
    mailer.failFor("member3@example.com", new NcpMailError("invalid_response", false, 202, null), false);
    expect(await job.tick()).toMatchObject({ sent: 1, failed: 2 });
    setNow(new Date(OPEN.getTime() + 3_600_000));
    expect(await job.tick()).toMatchObject({ attempted: 0 });
    expect(repository.rows.filter((row) => row.status === "failed").map((row) => row.userId)).toEqual(["user-1", "user-3"]);
  });

  it("인증 오류(설정 문제)는 그 회원을 'retry'로 두고 이번 tick을 멈춘다 — 다른 회원은 손대지 않는다", async () => {
    const { job, mailer, repository } = setup();
    mailer.failFor("member1@example.com", new NcpMailError("auth", false, 401, "Unauthorized"));
    expect(await job.tick()).toMatchObject({ attempted: 1, sent: 0, retryScheduled: 1, stoppedEarly: true, remaining: 3 });
    expect(repository.rows).toHaveLength(1);
    expect(repository.rows[0]).toMatchObject({ userId: "user-1", status: "retry" });
  });

  it("발송 성공 뒤 markSent가 한 번 실패해도 그 자리에서 다시 기록하고 메일은 정확히 1통", async () => {
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 0 }, [member(1)]);
    repository.markSentFailures = 1;
    expect(await job.tick()).toMatchObject({ attempted: 1, sent: 1, retryScheduled: 0, failed: 0 });
    expect(repository.rows[0]).toMatchObject({ status: "sent", attempts: 1, providerRequestId: "req-1" });
    expect(repository.markSentCalls).toBe(2);
    setNow(new Date(OPEN.getTime() + 3_600_000));
    expect(await job.tick()).toMatchObject({ attempted: 0 });
    expect(mailer.sent).toHaveLength(1);
  });

  it("markSent가 계속 실패하면 행을 'sending'으로 남기고 오류 로그 — 다음 tick도 다시 보내지 않는다(메일 1통)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 0, markSentAttempts: 3 }, [member(1), member(2)]);
    repository.markSentFailures = 3;
    expect(await job.tick()).toMatchObject({ attempted: 2, sent: 2, retryScheduled: 0, failed: 0 });
    expect(repository.rows.find((row) => row.userId === "user-1")).toMatchObject({ status: "sending", attempts: 1 });
    expect(repository.rows.find((row) => row.userId === "user-2")).toMatchObject({ status: "sent" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain("다시 보내지 않습니다");
    expect(String(errorSpy.mock.calls[0]?.[0])).not.toContain("member1@example.com");
    setNow(new Date(OPEN.getTime() + 3_600_000));
    expect(await job.tick()).toMatchObject({ attempted: 0 });
    expect(mailer.sent.filter((mail) => mail.to === "member1@example.com")).toHaveLength(1);
  });

  it("시간 초과·네트워크 오류는 발송 여부 불명 — 'failed'로 두고 자동으로 다시 보내지 않는다", async () => {
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 0 }, [member(1), member(2), member(3)]);
    mailer.failFor("member1@example.com", new NcpMailError("timeout", true, null, null));
    mailer.failFor("member2@example.com", new NcpMailError("network", true, null, null));
    expect(await job.tick()).toMatchObject({ attempted: 3, sent: 1, retryScheduled: 0, failed: 2 });
    expect(repository.rows.find((row) => row.userId === "user-1")).toMatchObject({ status: "failed", error: "timeout" });
    expect(repository.rows.find((row) => row.userId === "user-2")).toMatchObject({ status: "failed", error: "network" });
    setNow(new Date(OPEN.getTime() + 3_600_000));
    expect(await job.tick()).toMatchObject({ attempted: 0, remaining: 0 });
    // failFor(once)로 두 번째 시도는 성공했을 것이다 — 다시 보내지 않았으므로 두 주소 모두 0통.
    expect(mailer.sent.map((mail) => mail.to)).toEqual(["member3@example.com"]);
  });

  it("최대 시도 횟수를 넘으면 'failed'", async () => {
    const { job, mailer, repository, setNow } = setup({ retrySpacingMs: 0, maxAttempts: 2 }, [member(1)]);
    mailer.failFor("member1@example.com", new NcpMailError("server", true, 503, null), false);
    await job.tick();
    setNow(new Date(OPEN.getTime() + 1));
    await job.tick();
    expect(repository.rows[0]).toMatchObject({ status: "failed", attempts: 2 });
    setNow(new Date(OPEN.getTime() + 2));
    expect(await job.tick()).toMatchObject({ attempted: 0 });
  });

  it("개정본 시행(12/30 00:00 KST) 뒤 가입자는 대상이 아니다", async () => {
    const { job, mailer } = setup({}, [member(1, "2026-12-29T14:59:59.000Z"), member(2, "2026-12-29T15:00:00.000Z")]);
    await job.tick();
    expect(mailer.sent.map((mail) => mail.to)).toEqual(["member1@example.com"]);
  });

  it("발송기·웹 origin·테이블이 없으면 보내지 않는다", async () => {
    expect(await setup({ mailer: null }).job.tick()).toMatchObject({ ran: false, reason: "mailer_unavailable" });
    expect(await setup({ webOrigin: "" }).job.tick()).toMatchObject({ ran: false, reason: "web_origin_invalid" });
    expect(await setup({ webOrigin: "http://pocketq.example.com" }).job.tick()).toMatchObject({ reason: "web_origin_invalid" });
    const missing = setup();
    missing.repository.missingTable = true;
    expect(await missing.job.tick()).toMatchObject({ ran: false, reason: "store_unavailable" });
    expect(missing.mailer.sent).toHaveLength(0);
  });

  it("메일 본문: 제목·운영 고지 문구·동의 화면 링크, 광고 문구 없음, 메일 열람은 동의가 아니라고 밝힌다", async () => {
    const { job, mailer } = setup({}, [member(1)]);
    await job.tick();
    const [mail] = mailer.sent;
    expect(mail?.title).toBe("[수풀잉] 이용약관·개인정보처리방침 개정 및 적용 일정 안내");
    expect(mail?.body).toContain(`href="${ORIGIN}/consent/overseas"`);
    expect(mail?.body).toContain(`href="${ORIGIN}/terms-v1.2.html#refund"`);
    expect(mail?.body).toContain("운영 고지");
    expect(mail?.body).toContain("이 메일을 열거나 링크를 누르는 것만으로는 동의가 아닙니다");
    expect(mail?.body).not.toMatch(/할인|쿠폰|이벤트|특가|광고/);
  });

  it("미리보기는 보내지 않고 대상·상태 수와 렌더한 메일(텍스트·HTML)을 돌려준다. 스위치가 꺼져 있어도 된다", async () => {
    const { job, mailer, repository } = setup({ enabled: false });
    repository.rows.push({ noticeId: LEGAL_NOTICE_2026_12_22.id, userId: "user-2", emailHash: "x", status: "sent", attempts: 1, attemptedAt: OPEN, sentAt: OPEN, error: null, providerRequestId: "r" });
    const preview = await job.preview();
    expect(mailer.sent).toHaveLength(0);
    expect(preview).toMatchObject({ enabled: false, mailerReady: true, webOriginReady: true, counts: { targets: 3, notStarted: 2, sent: 1, sending: 0, retry: 0, failed: 0 } });
    expect(preview.mail?.text).toContain(`${ORIGIN}/consent/overseas`);
    expect(preview.mail?.html).toContain("<ul");
    expect(JSON.stringify(preview)).not.toContain("member1@example.com");
  });

  it("웹 origin 검사", () => {
    expect(isUsableWebOrigin("https://a.example.com", "production")).toBe(true);
    expect(isUsableWebOrigin("https://a.example.com/", "production")).toBe(true);
    expect(isUsableWebOrigin("https://a.example.com/path", "production")).toBe(false);
    expect(isUsableWebOrigin("http://localhost:5173", "development")).toBe(true);
    expect(isUsableWebOrigin("http://localhost:5173", "production")).toBe(false);
  });
});
