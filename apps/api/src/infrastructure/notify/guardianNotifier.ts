import type { GuardianConsentScope } from "shared-types";
import { appendFile, chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { maskEmail } from "../../modules/billing/maskers";
import { consentRequestMail, decisionReceiptMail, type GuardianMail } from "./guardianMailTemplates";
import { createNcpMailClient, NcpMailError, type NcpFetch, type NcpMailClient, type NcpMailErrorKind } from "./ncp/ncpMailClient";
import { evaluateNcpMailerConfig, type NcpMailerConfigInput, type NcpMailerConfigInvalidReason } from "./ncp/ncpMailerConfig";

/**
 * 보호자 동의 안내 발송기(L1_BILLING §4.5, 오너 결정 Q-O5). 메일 업체는 Q19 결정대로 NAVER Cloud(2026-11-29) — Cloud Outbound Mailer가 2026-09-17 SENS로 통합돼 SENS 메일 v2 API로 보낸다(2026-11-30).
 *
 * - DisabledGuardianNotifier(운영 기본): `available = false` → `POST /api/billing/guardian-consents`가 503 `guardian_notifier_unavailable`.
 * - NcpOutboundMailerGuardianNotifier: `GUARDIAN_NOTIFIER=ncp`이고 NCP 설정(키·발신 주소·serviceId)이 유효할 때. 설정이 틀리면 Disabled +
 *   `onConfigInvalid(이유 코드)`(키 값은 남기지 않는다). 발송 실패는 GuardianNotifierSendError(kind·retryable)로 던진다.
 * - DevOutboxGuardianNotifier: `NODE_ENV !== "production"`이고 `GUARDIAN_NOTIFIER=dev-outbox`일 때만. 링크 원문은
 *   `apps/api/.dev-outbox/guardian-links.jsonl`(gitignore, 권한 0600)에만 쓴다. 콘솔에는 마스킹한 수신자만 남긴다.
 */

export interface ConsentRequestMessage {
  to: string;
  /** 무엇에 대한 동의인지(메일 제목·본문). */
  scope: GuardianConsentScope;
  studentNickname: string | null;
  /** 보호자 동의 링크 원문(토큰 포함). 로그 금지. */
  link: string;
  expiresAt: Date;
}

export interface DecisionReceiptMessage {
  to: string;
  scope: GuardianConsentScope;
  decision: "approved" | "declined";
  /** 승인 시 철회 링크 원문(토큰 포함). 로그 금지. */
  revokeLink?: string;
}

export interface GuardianNotifier {
  readonly available: boolean;
  sendConsentRequest(message: ConsentRequestMessage): Promise<void>;
  sendDecisionReceipt(message: DecisionReceiptMessage): Promise<void>;
}

export class GuardianNotifierUnavailableError extends Error {
  constructor() {
    super("보호자 안내 발송 수단이 준비되지 않았습니다.");
    this.name = "GuardianNotifierUnavailableError";
  }
}

/** 실제 발송 실패. kind는 업체 응답 분류, retryable은 잠시 뒤 다시 보내면 될 수 있는지(설정·거부 문제면 false). */
export type GuardianNotifierSendErrorKind = NcpMailErrorKind;

export class GuardianNotifierSendError extends Error {
  constructor(
    readonly kind: GuardianNotifierSendErrorKind,
    readonly retryable: boolean,
    readonly code: string | null,
  ) {
    super(`보호자 안내 메일을 보내지 못했습니다(${kind}${code ? ` ${code}` : ""}).`);
    this.name = "GuardianNotifierSendError";
  }
}

export class DisabledGuardianNotifier implements GuardianNotifier {
  readonly available = false;
  sendConsentRequest(): Promise<void> {
    return Promise.reject(new GuardianNotifierUnavailableError());
  }
  sendDecisionReceipt(): Promise<void> {
    return Promise.reject(new GuardianNotifierUnavailableError());
  }
}

export const DEFAULT_DEV_OUTBOX_DIR = fileURLToPath(new URL("../../../.dev-outbox", import.meta.url));
export const DEV_OUTBOX_FILE = "guardian-links.jsonl";

export class DevOutboxGuardianNotifier implements GuardianNotifier {
  readonly available = true;
  constructor(private readonly dir: string = DEFAULT_DEV_OUTBOX_DIR) {}

  private async append(entry: Record<string, unknown>): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, DEV_OUTBOX_FILE);
    await appendFile(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(file, 0o600);
  }

  async sendConsentRequest({ to, scope, studentNickname, link, expiresAt }: ConsentRequestMessage): Promise<void> {
    await this.append({ type: "consent_request", scope, at: new Date().toISOString(), to, studentNickname, link, expiresAt: expiresAt.toISOString() });
    console.info(`[guardianNotifier] dev-outbox에 동의 요청을 기록했습니다(수신 ${maskEmail(to)}).`);
  }

  async sendDecisionReceipt({ to, scope, decision, revokeLink }: DecisionReceiptMessage): Promise<void> {
    await this.append({ type: "decision_receipt", scope, at: new Date().toISOString(), to, decision, ...(revokeLink ? { revokeLink } : {}) });
    console.info(`[guardianNotifier] dev-outbox에 ${decision} 안내를 기록했습니다(수신 ${maskEmail(to)}).`);
  }
}

export class NcpOutboundMailerGuardianNotifier implements GuardianNotifier {
  readonly available = true;
  constructor(private readonly client: NcpMailClient) {}

  private async deliver(to: string, mail: GuardianMail, label: string): Promise<void> {
    let requestId: string;
    try {
      ({ requestId } = await this.client.send({ to, title: mail.title, body: mail.body }));
    } catch (error) {
      if (error instanceof NcpMailError) throw new GuardianNotifierSendError(error.kind, error.retryable, error.code);
      throw new GuardianNotifierSendError("network", true, null);
    }
    console.info(`[guardianNotifier] NCP에 ${label} 메일 발송을 요청했습니다(수신 ${maskEmail(to)}, requestId ${requestId.slice(0, 40)}).`);
  }

  sendConsentRequest({ to, scope, studentNickname, link, expiresAt }: ConsentRequestMessage): Promise<void> {
    return this.deliver(to, consentRequestMail({ scope, studentNickname, link, expiresAt }), "동의 요청");
  }

  sendDecisionReceipt({ to, scope, decision, revokeLink }: DecisionReceiptMessage): Promise<void> {
    return this.deliver(to, decisionReceiptMail({ scope, decision, ...(revokeLink ? { revokeLink } : {}) }), decision === "approved" ? "동의 완료" : "거절");
  }
}

export interface ResolveGuardianNotifierInput {
  nodeEnv: string;
  guardianNotifier: string;
  /** `guardianNotifier === "ncp"`일 때만 쓴다. */
  ncp?: NcpMailerConfigInput;
}

export interface ResolveGuardianNotifierOptions {
  outboxDir?: string;
  /** NCP 설정이 틀려 발송을 끌 때 1회(이유 코드만 — 키 값 없음). billingDeps가 운영 알림으로 잇는다. */
  onConfigInvalid?: (reason: NcpMailerConfigInvalidReason) => void;
  /** 테스트 주입. */
  fetchImpl?: NcpFetch;
  nowMs?: () => number;
}

const EMPTY_NCP_INPUT: NcpMailerConfigInput = { accessKey: "", secretKey: "", senderAddress: "", senderName: "", serviceId: "", apiBaseUrl: "", legacyApiUrl: "" };

export function resolveGuardianNotifier(
  { nodeEnv, guardianNotifier, ncp }: ResolveGuardianNotifierInput,
  { outboxDir, onConfigInvalid, fetchImpl, nowMs }: ResolveGuardianNotifierOptions = {},
): GuardianNotifier {
  if (guardianNotifier === "ncp") {
    const result = evaluateNcpMailerConfig(ncp ?? EMPTY_NCP_INPUT);
    if (!result.ok) {
      console.warn(`[guardianNotifier] GUARDIAN_NOTIFIER=ncp이지만 설정이 올바르지 않아 발송을 끕니다(이유: ${result.reason}).`);
      onConfigInvalid?.(result.reason);
      return new DisabledGuardianNotifier();
    }
    return new NcpOutboundMailerGuardianNotifier(
      createNcpMailClient({ config: result.config, ...(fetchImpl ? { fetchImpl } : {}), ...(nowMs ? { nowMs } : {}) }),
    );
  }
  if (guardianNotifier === "dev-outbox" && nodeEnv !== "production") return new DevOutboxGuardianNotifier(outboxDir);
  if (guardianNotifier === "dev-outbox") {
    console.warn("[guardianNotifier] 운영(NODE_ENV=production)에서는 dev-outbox를 쓸 수 없어 발송을 끕니다.");
  }
  return new DisabledGuardianNotifier();
}
