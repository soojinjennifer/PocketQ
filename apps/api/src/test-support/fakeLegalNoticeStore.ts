import type {
  LegalNoticeDelivery,
  LegalNoticeDeliveryRepository,
  LegalNoticeDeliveryStatus,
  LegalNoticeMember,
  LegalNoticeMemberDirectory,
} from "../infrastructure/persistence/legalNoticeDeliveryRepository";
import { LegalNoticeStoreUnavailableError } from "../infrastructure/persistence/legalNoticeDeliveryRepository";
import type { NcpMail, NcpMailClient, NcpMailSendResult } from "../infrastructure/notify/ncp/ncpMailClient";

/** 테스트 전용: `legal_notice_deliveries`의 의미((notice_id, user_id) 고유, 조건부 갱신)를 옮긴 메모리 저장소. */
export interface FakeDeliveryRow extends LegalNoticeDelivery {
  noticeId: string;
  emailHash: string;
  sentAt: Date | null;
  error: string | null;
  providerRequestId: string | null;
}

export class FakeLegalNoticeDeliveryRepository implements LegalNoticeDeliveryRepository {
  readonly rows: FakeDeliveryRow[] = [];
  missingTable = false;

  private find(noticeId: string, userId: string): FakeDeliveryRow | undefined {
    return this.rows.find((row) => row.noticeId === noticeId && row.userId === userId);
  }

  private guard(): void {
    if (this.missingTable) throw new LegalNoticeStoreUnavailableError();
  }

  list(noticeId: string): Promise<LegalNoticeDelivery[]> {
    this.guard();
    return Promise.resolve(
      this.rows.filter((row) => row.noticeId === noticeId).map(({ userId, status, attempts, attemptedAt }) => ({ userId, status, attempts, attemptedAt })),
    );
  }

  claimNew(noticeId: string, userId: string, emailHash: string, now: Date): Promise<boolean> {
    this.guard();
    if (this.find(noticeId, userId)) return Promise.resolve(false);
    this.rows.push({ noticeId, userId, emailHash, status: "sending", attempts: 1, attemptedAt: now, sentAt: null, error: null, providerRequestId: null });
    return Promise.resolve(true);
  }

  claimRetry(noticeId: string, userId: string, expectedAttempts: number, now: Date): Promise<boolean> {
    this.guard();
    const row = this.find(noticeId, userId);
    if (!row || row.status !== "retry" || row.attempts !== expectedAttempts) return Promise.resolve(false);
    Object.assign(row, { status: "sending" satisfies LegalNoticeDeliveryStatus, attempts: expectedAttempts + 1, attemptedAt: now, error: null });
    return Promise.resolve(true);
  }

  /** `markSent`를 이 횟수만큼 실패시킨다(발송 뒤 기록 실패 재현). */
  markSentFailures = 0;
  markSentCalls = 0;

  markSent(noticeId: string, userId: string, providerRequestId: string, now: Date): Promise<void> {
    this.markSentCalls += 1;
    if (this.markSentFailures > 0) {
      this.markSentFailures -= 1;
      return Promise.reject(new Error("legal_notice_deliveries update 실패(테스트)"));
    }
    const row = this.find(noticeId, userId);
    if (row) Object.assign(row, { status: "sent" satisfies LegalNoticeDeliveryStatus, sentAt: now, providerRequestId, error: null });
    return Promise.resolve();
  }

  markFailed(noticeId: string, userId: string, retryable: boolean, error: string): Promise<void> {
    const row = this.find(noticeId, userId);
    if (row) Object.assign(row, { status: retryable ? "retry" : "failed", error });
    return Promise.resolve();
  }
}

export class FakeMemberDirectory implements LegalNoticeMemberDirectory {
  constructor(public members: LegalNoticeMember[]) {}
  listMembersWithEmail(): Promise<LegalNoticeMember[]> {
    return Promise.resolve([...this.members]);
  }
}

/** 보낸 메일을 기록한다. `failWith`에 오류를 넣으면 그 수신자에게 보낼 때 던진다(한 번 쓰면 지운다: `once`). */
export class FakeNcpMailClient implements NcpMailClient {
  readonly sent: NcpMail[] = [];
  private readonly failures = new Map<string, { error: Error; once: boolean }>();
  private seq = 0;

  failFor(address: string, error: Error, once = true): this {
    this.failures.set(address, { error, once });
    return this;
  }

  send(mail: NcpMail): Promise<NcpMailSendResult> {
    const failure = this.failures.get(mail.to);
    if (failure) {
      if (failure.once) this.failures.delete(mail.to);
      return Promise.reject(failure.error);
    }
    this.sent.push(mail);
    this.seq += 1;
    return Promise.resolve({ requestId: `req-${this.seq}`, count: 1 });
  }
}
