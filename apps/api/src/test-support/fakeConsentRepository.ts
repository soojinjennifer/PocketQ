import type {
  ConsentEventRecord,
  ConsentInsertResult,
  ConsentRepository,
  NewConsentEvent,
} from "../infrastructure/persistence/consentRepository";
import { ConsentStoreUnavailableError } from "../infrastructure/persistence/consentRepository";

/**
 * 테스트 전용: `consent_events`의 의미를 옮긴 메모리 저장소.
 * - 멱등 키 고유: 한 묶음 중 하나라도 이미 있으면 전체를 넣지 않는다(한 문장 insert의 unique 위반 = 롤백).
 * - 기록 시각은 저장소 시계(DB now())로 정한다.
 * - 추가만 한다(수정·삭제 메서드 없음).
 */
export interface StoredConsentEvent extends NewConsentEvent {
  occurredAt: Date;
}

export class FakeConsentRepository implements ConsentRepository {
  readonly events: StoredConsentEvent[] = [];
  /** true면 테이블이 없는 것처럼 동작한다(마이그레이션 적용 전). */
  missingTable = false;
  constructor(private readonly clock: () => Date = () => new Date()) {}

  insertEvents(events: readonly NewConsentEvent[]): Promise<ConsentInsertResult> {
    if (this.missingTable) return Promise.reject(new ConsentStoreUnavailableError());
    // DB check(`length(idempotency_key) between 8 and 300`) 위반은 저장소 오류(→ 500)다.
    if (events.some((event) => event.idempotencyKey.length < 8 || event.idempotencyKey.length > 300)) {
      return Promise.reject(new Error("consent_events idempotency_key check 위반(테스트)"));
    }
    const keys = new Set(this.events.map((event) => event.idempotencyKey));
    if (events.some((event) => keys.has(event.idempotencyKey))) return Promise.resolve({ inserted: 0, duplicate: true });
    const occurredAt = this.clock();
    for (const event of events) this.events.push({ ...event, occurredAt });
    return Promise.resolve({ inserted: events.length, duplicate: false });
  }

  /** true면 국외 이전 조회가 일반 오류로 실패한다(DB 일시 오류 흉내). */
  failOverseasLookup = false;
  /** `latestOverseasEvents` 호출 횟수. */
  overseasLookups = 0;

  latestOverseasEvents(userId: string): Promise<ConsentEventRecord[]> {
    this.overseasLookups += 1;
    if (this.missingTable) return Promise.reject(new ConsentStoreUnavailableError());
    if (this.failOverseasLookup) return Promise.reject(new Error("consent_events select 실패(테스트)"));
    return this.listForUser(userId).then((records) => records.filter((record) => record.consentType === "overseas_transfer").slice(0, 20));
  }

  listForUser(userId: string): Promise<ConsentEventRecord[]> {
    if (this.missingTable) return Promise.reject(new ConsentStoreUnavailableError());
    return Promise.resolve(
      this.events
        .filter((event) => event.subjectUserId === userId)
        .map((event) => ({
          consentType: event.consentType,
          action: event.action,
          documentVersion: event.documentVersion,
          scope: event.scope,
          occurredAt: event.occurredAt,
        }))
        .reverse(),
    );
  }
}
