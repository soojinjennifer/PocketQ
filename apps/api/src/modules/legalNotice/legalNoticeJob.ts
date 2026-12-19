import { createHash } from "node:crypto";
import type {
  LegalNoticeDelivery,
  LegalNoticeDeliveryRepository,
  LegalNoticeMember,
  LegalNoticeMemberDirectory,
} from "../../infrastructure/persistence/legalNoticeDeliveryRepository";
import { LegalNoticeStoreUnavailableError } from "../../infrastructure/persistence/legalNoticeDeliveryRepository";
import { NcpMailError, type NcpMailClient } from "../../infrastructure/notify/ncp/ncpMailClient";
import { legalNoticeLinks, renderLegalNoticeMail, type RenderedLegalNoticeMail } from "./legalNoticeMail";

/**
 * 법정 고지 개별 메일 발송 작업(POLICY §7·§9: 12/22 18:00 KST부터 NCP 자동 발송, 회원당 1회, 결과 기록).
 * `/internal/legal-notice/tick`(CRON_SECRET)이 부른다. 한 번에 `batchSize`명까지만 보내고 남은 회원은 다음 tick이 이어 간다(재개 가능).
 *
 * - 시각 창: `sendFrom` 전과 `sendUntil` 뒤에는 보내지 않는다.
 * - 회원당 1회: `legal_notice_deliveries (notice_id, user_id)` 고유 행을 먼저 넣은 호출만 보낸다. 동시 tick도 한 번만 보낸다.
 * - 실패: NCP가 오류로 답한 재시도 가능한 오류(5xx·빈도 제한)는 'retry'로 두고 `retrySpacingMs` 뒤 다음 tick에서 다시 보낸다
 *   (`maxAttempts`회까지). 설정 오류(인증·serviceId·월 한도)는 그 회원을 'retry'로 두고 이번 tick을 멈춘다(다른 회원을 실패로 만들지 않는다).
 * - 발송 여부를 모르는 오류 — 응답 형식 오류·**시간 초과·네트워크 오류**(요청이 이미 NCP에 접수됐을 수 있다)·`NcpMailError`가 아닌 오류 — 는
 *   중복 발송을 피하려고 'failed'로 두고 자동으로 다시 보내지 않는다(운영자가 미리보기·NCP 콘솔로 확인).
 * - 발송과 기록을 나눈다: `mailer.send`가 성공한 뒤에는 어떤 경우에도 그 행을 재시도 대상으로 만들지 않는다. `markSent`가 실패하면 그 자리에서
 *   `markSentAttempts`회까지 다시 기록하고, 그래도 안 되면 행을 'sending'으로 남기고 오류 로그를 남긴다(다음 tick이 다시 보내지 않는다).
 * - 'sending'으로 남은 행(프로세스가 발송 중 죽음·발송 뒤 기록 실패)은 자동으로 다시 보내지 않는다 — 미리보기 수치로 확인한다.
 * - 수신 주소는 로그·응답·DB에 남기지 않는다(DB에는 sha256만).
 */

export interface LegalNoticeCampaign {
  id: string;
  /** 발송 시작(포함). */
  sendFrom: string;
  /** 발송 끝(미포함). */
  sendUntil: string;
  /** 이 시각 전에 가입한 회원만 대상이다. */
  memberCreatedBefore: string;
}

/**
 * 12/22 개정 안내. 대상은 개정본(v1.2) 시행 전 가입자 전원 — 12/22 18:00~12/29 가입자도 현행본에 동의했고 1/22 변경 적용을 받으므로
 * 포함한다(NOTICE §2 "그 시각 기준 가입 회원"보다 넓다, 결정 필요로 보고). 1/22 적용 뒤에는 보내지 않는다.
 */
export const LEGAL_NOTICE_2026_12_22: LegalNoticeCampaign = {
  id: "notice-2026-12-22",
  sendFrom: "2026-12-22T18:00:00+09:00",
  sendUntil: "2027-01-22T00:00:00+09:00",
  memberCreatedBefore: "2026-12-30T00:00:00+09:00",
};

export type LegalNoticeSkipReason =
  | "disabled"
  | "before_window"
  | "after_window"
  | "mailer_unavailable"
  | "web_origin_invalid"
  | "store_unavailable"
  | "already_running";

export interface LegalNoticeTickResult {
  ran: boolean;
  reason: LegalNoticeSkipReason | null;
  noticeId: string;
  attempted: number;
  sent: number;
  retryScheduled: number;
  failed: number;
  /** 이번 tick 뒤에도 보낼 수 있는 회원 수(새 대상 + 재시도 대기). */
  remaining: number;
  /** 설정 오류·연속 실패로 이번 tick을 일찍 멈췄다. */
  stoppedEarly: boolean;
}

export interface LegalNoticeCounts {
  targets: number;
  notStarted: number;
  sent: number;
  sending: number;
  retry: number;
  failed: number;
}

export interface LegalNoticePreview {
  noticeId: string;
  sendFrom: string;
  sendUntil: string;
  memberCreatedBefore: string;
  enabled: boolean;
  mailerReady: boolean;
  webOriginReady: boolean;
  /** 테이블이 없으면 null(마이그레이션 적용 전). */
  counts: LegalNoticeCounts | null;
  mail: RenderedLegalNoticeMail | null;
}

export interface LegalNoticeJob {
  tick(): Promise<LegalNoticeTickResult>;
  preview(): Promise<LegalNoticePreview>;
}

export interface LegalNoticeJobDeps {
  enabled: boolean;
  /** 설정이 틀리면 null(발송 불가). */
  mailer: NcpMailClient | null;
  /** 메일 링크용 웹 origin(예: https://pocketq.groundmoyo.com). */
  webOrigin: string;
  nodeEnv: string;
  repository: LegalNoticeDeliveryRepository;
  directory: LegalNoticeMemberDirectory;
  campaign?: LegalNoticeCampaign;
  clock?: () => Date;
  batchSize?: number;
  /** tick 하나의 발송 시간 상한. */
  budgetMs?: number;
  retrySpacingMs?: number;
  maxAttempts?: number;
  /** 연속 재시도 가능 실패가 이만큼이면 이번 tick을 멈춘다. */
  maxConsecutiveFailures?: number;
  /** 발송 성공 뒤 `markSent` 기록 시도 횟수(그 자리 재시도). */
  markSentAttempts?: number;
}

export const LEGAL_NOTICE_BATCH_SIZE = 100;
export const LEGAL_NOTICE_BUDGET_MS = 120_000;
export const LEGAL_NOTICE_RETRY_SPACING_MS = 30 * 60 * 1000;
export const LEGAL_NOTICE_MAX_ATTEMPTS = 5;
export const LEGAL_NOTICE_MARK_SENT_ATTEMPTS = 3;

export function emailHash(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex");
}

/** 웹 origin 검사: 경로 없는 origin, 운영은 https만. */
export function isUsableWebOrigin(value: string, nodeEnv: string): boolean {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed === "") return false;
  try {
    const url = new URL(trimmed);
    if (url.origin !== trimmed) return false;
    return url.protocol === "https:" || (nodeEnv !== "production" && url.protocol === "http:");
  } catch {
    return false;
  }
}

/** 설정 문제라 다른 회원에게 보내도 같은 결과인 오류. */
function isSystemic(error: NcpMailError): boolean {
  return error.kind === "auth" || error.status === 404 || error.status === 429 || error.code === "NotFound" || error.code === "ResourceQuotaExceeded" || error.code === "ThrottlingExceeded";
}

/**
 * 요청이 NCP에 닿았는지 모르는 오류 — 이미 접수돼 메일이 나갔을 수 있으므로 자동으로 다시 보내지 않는다.
 * 시간 초과·네트워크(응답을 못 받음)·응답 형식 오류, 그리고 발송기가 약속하지 않은 오류.
 */
function isOutcomeUnknown(error: unknown): boolean {
  if (!(error instanceof NcpMailError)) return true;
  return error.kind === "timeout" || error.kind === "network" || error.kind === "invalid_response";
}

function errorLabel(error: unknown): string {
  if (error instanceof NcpMailError) return `${error.kind}${error.status !== null ? ` ${error.status}` : ""}${error.code ? ` ${error.code}` : ""}`;
  return "unknown";
}

interface Plan {
  targets: LegalNoticeMember[];
  deliveries: Map<string, LegalNoticeDelivery>;
}

export function createLegalNoticeJob(deps: LegalNoticeJobDeps): LegalNoticeJob {
  const campaign = deps.campaign ?? LEGAL_NOTICE_2026_12_22;
  const clock = deps.clock ?? (() => new Date());
  const batchSize = deps.batchSize ?? LEGAL_NOTICE_BATCH_SIZE;
  const budgetMs = deps.budgetMs ?? LEGAL_NOTICE_BUDGET_MS;
  const retrySpacingMs = deps.retrySpacingMs ?? LEGAL_NOTICE_RETRY_SPACING_MS;
  const maxAttempts = deps.maxAttempts ?? LEGAL_NOTICE_MAX_ATTEMPTS;
  const maxConsecutiveFailures = deps.maxConsecutiveFailures ?? 3;
  const markSentAttempts = Math.max(1, deps.markSentAttempts ?? LEGAL_NOTICE_MARK_SENT_ATTEMPTS);
  const sendFromMs = Date.parse(campaign.sendFrom);
  const sendUntilMs = Date.parse(campaign.sendUntil);
  const createdBeforeMs = Date.parse(campaign.memberCreatedBefore);
  const webOriginReady = isUsableWebOrigin(deps.webOrigin, deps.nodeEnv);
  let running = false;

  function mail(): RenderedLegalNoticeMail | null {
    return webOriginReady ? renderLegalNoticeMail(legalNoticeLinks(deps.webOrigin.trim())) : null;
  }

  async function plan(): Promise<Plan> {
    const [members, deliveries] = await Promise.all([deps.directory.listMembersWithEmail(), deps.repository.list(campaign.id)]);
    return {
      targets: members.filter((member) => member.createdAt.getTime() < createdBeforeMs),
      deliveries: new Map(deliveries.map((delivery) => [delivery.userId, delivery])),
    };
  }

  function retryDue(delivery: LegalNoticeDelivery, now: Date): boolean {
    return delivery.status === "retry" && delivery.attempts < maxAttempts && now.getTime() - delivery.attemptedAt.getTime() >= retrySpacingMs;
  }

  function sendable(delivery: LegalNoticeDelivery | undefined): boolean {
    return delivery === undefined || (delivery.status === "retry" && delivery.attempts < maxAttempts);
  }

  /** 발송 성공 뒤 기록. 실패해도 던지지 않는다 — 행은 'sending'으로 남아 다시 보내지 않는다. 기록했으면 true. */
  async function recordSent(userId: string, requestId: string): Promise<boolean> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= markSentAttempts; attempt += 1) {
      try {
        await deps.repository.markSent(campaign.id, userId, requestId, clock());
        return true;
      } catch (error) {
        lastError = error;
      }
    }
    console.error(
      `[legal-notice] 발송은 성공했지만 기록하지 못했습니다(${markSentAttempts}회 시도, ${lastError instanceof Error ? lastError.name : "unknown"}) — 'sending'으로 남기고 다시 보내지 않습니다. 운영 확인 필요(NCP requestId ${requestId})`,
    );
    return false;
  }

  function skipped(reason: LegalNoticeSkipReason): LegalNoticeTickResult {
    return { ran: false, reason, noticeId: campaign.id, attempted: 0, sent: 0, retryScheduled: 0, failed: 0, remaining: 0, stoppedEarly: false };
  }

  return {
    async tick() {
      const now = clock();
      if (!deps.enabled) return skipped("disabled");
      if (now.getTime() < sendFromMs) return skipped("before_window");
      if (now.getTime() >= sendUntilMs) return skipped("after_window");
      const rendered = mail();
      if (!rendered) return skipped("web_origin_invalid");
      const mailer = deps.mailer;
      if (!mailer) return skipped("mailer_unavailable");
      if (running) return skipped("already_running");
      running = true;
      const startedMs = Date.now();
      const result: LegalNoticeTickResult = { ...skipped("disabled"), ran: true, reason: null };
      try {
        let current: Plan;
        try {
          current = await plan();
        } catch (error) {
          if (error instanceof LegalNoticeStoreUnavailableError) return skipped("store_unavailable");
          throw error;
        }
        const queue = current.targets.filter((member) => {
          const delivery = current.deliveries.get(member.userId);
          return delivery === undefined || retryDue(delivery, now);
        });
        let consecutiveFailures = 0;
        let processed = 0;
        for (const member of queue) {
          if (result.attempted >= batchSize || Date.now() - startedMs >= budgetMs) break;
          processed += 1;
          const existing = current.deliveries.get(member.userId);
          const claimed = existing
            ? await deps.repository.claimRetry(campaign.id, member.userId, existing.attempts, clock())
            : await deps.repository.claimNew(campaign.id, member.userId, emailHash(member.email), clock());
          if (!claimed) continue; // 다른 tick이 맡았다.
          const attempts = (existing?.attempts ?? 0) + 1;
          result.attempted += 1;
          let sentRequestId: string;
          try {
            sentRequestId = (await mailer.send({ to: member.email, title: rendered.title, body: rendered.html })).requestId;
          } catch (error) {
            const retryable = !isOutcomeUnknown(error) && error instanceof NcpMailError && (error.retryable || isSystemic(error));
            const canRetry = retryable && attempts < maxAttempts;
            await deps.repository.markFailed(campaign.id, member.userId, canRetry, errorLabel(error));
            if (canRetry) result.retryScheduled += 1;
            else result.failed += 1;
            console.warn(`[legal-notice] 발송 실패(${errorLabel(error)}, 시도 ${attempts}회${canRetry ? ", 다음 tick 재시도" : ""})`);
            consecutiveFailures += 1;
            if ((error instanceof NcpMailError && isSystemic(error)) || consecutiveFailures >= maxConsecutiveFailures) {
              result.stoppedEarly = true;
              break;
            }
            continue;
          }
          // 여기부터는 메일이 나갔다 — 기록이 실패해도 재시도 대상으로 만들지 않는다.
          result.sent += 1;
          consecutiveFailures = 0;
          await recordSent(member.userId, sentRequestId);
        }
        // 남은 수: 이번에 손대지 못한 대기열 + 재시도 대기 + 방금 재시도로 넘긴 것.
        const waitingRetries = current.targets.filter((member) => {
          const delivery = current.deliveries.get(member.userId);
          return delivery !== undefined && delivery.status === "retry" && delivery.attempts < maxAttempts && !retryDue(delivery, now);
        }).length;
        result.remaining = queue.length - processed + waitingRetries + result.retryScheduled;
        console.info(
          `[legal-notice] tick ${campaign.id}: 시도 ${result.attempted}, 성공 ${result.sent}, 재시도 예정 ${result.retryScheduled}, 실패 ${result.failed}, 남음 ${result.remaining}`,
        );
        return result;
      } finally {
        running = false;
      }
    },

    async preview() {
      let counts: LegalNoticeCounts | null = null;
      try {
        const current = await plan();
        counts = { targets: current.targets.length, notStarted: 0, sent: 0, sending: 0, retry: 0, failed: 0 };
        for (const member of current.targets) {
          const delivery = current.deliveries.get(member.userId);
          if (!delivery) counts.notStarted += 1;
          else if (delivery.status === "retry" && !sendable(delivery)) counts.failed += 1;
          else counts[delivery.status] += 1;
        }
      } catch (error) {
        if (!(error instanceof LegalNoticeStoreUnavailableError)) throw error;
      }
      return {
        noticeId: campaign.id,
        sendFrom: campaign.sendFrom,
        sendUntil: campaign.sendUntil,
        memberCreatedBefore: campaign.memberCreatedBefore,
        enabled: deps.enabled,
        mailerReady: deps.mailer !== null,
        webOriginReady,
        counts,
        mail: mail(),
      };
    },
  };
}
