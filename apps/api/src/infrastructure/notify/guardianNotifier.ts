import { appendFile, chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { maskEmail } from "../../modules/billing/maskers";

/**
 * 보호자 동의 안내 발송기(L1_BILLING §4.5, 오너 결정 Q-O5). 메일 업체는 Q19에서 정한다 — 이번 단계에 실제 발송 구현은 없다.
 *
 * - DisabledGuardianNotifier(운영 기본): `available = false` → `POST /api/billing/guardian-consents`가 503 `guardian_notifier_unavailable`.
 * - DevOutboxGuardianNotifier: `NODE_ENV !== "production"`이고 `GUARDIAN_NOTIFIER=dev-outbox`일 때만. 링크 원문은
 *   `apps/api/.dev-outbox/guardian-links.jsonl`(gitignore, 권한 0600)에만 쓴다. 콘솔에는 마스킹한 수신자만 남긴다.
 */

export interface ConsentRequestMessage {
  to: string;
  studentNickname: string | null;
  /** 보호자 동의 링크 원문(토큰 포함). 로그 금지. */
  link: string;
  expiresAt: Date;
}

export interface DecisionReceiptMessage {
  to: string;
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

  async sendConsentRequest({ to, studentNickname, link, expiresAt }: ConsentRequestMessage): Promise<void> {
    await this.append({ type: "consent_request", at: new Date().toISOString(), to, studentNickname, link, expiresAt: expiresAt.toISOString() });
    console.info(`[guardianNotifier] dev-outbox에 동의 요청을 기록했습니다(수신 ${maskEmail(to)}).`);
  }

  async sendDecisionReceipt({ to, decision, revokeLink }: DecisionReceiptMessage): Promise<void> {
    await this.append({ type: "decision_receipt", at: new Date().toISOString(), to, decision, ...(revokeLink ? { revokeLink } : {}) });
    console.info(`[guardianNotifier] dev-outbox에 ${decision} 안내를 기록했습니다(수신 ${maskEmail(to)}).`);
  }
}

export function resolveGuardianNotifier(
  { nodeEnv, guardianNotifier }: { nodeEnv: string; guardianNotifier: string },
  outboxDir?: string,
): GuardianNotifier {
  if (guardianNotifier === "dev-outbox" && nodeEnv !== "production") return new DevOutboxGuardianNotifier(outboxDir);
  if (guardianNotifier === "dev-outbox") {
    console.warn("[guardianNotifier] 운영(NODE_ENV=production)에서는 dev-outbox를 쓸 수 없어 발송을 끕니다.");
  }
  return new DisabledGuardianNotifier();
}
