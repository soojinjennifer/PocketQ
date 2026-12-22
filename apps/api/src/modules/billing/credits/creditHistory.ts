import type { CreditHistoryItem, CreditHistoryKind, CreditHistoryResponse } from "shared-types";
import type { CreditLedgerCursor, CreditRepository } from "../../../infrastructure/persistence/creditRepository";
import { AppError } from "../../../shared/errors/AppError";

/**
 * 크레딧 사용 내역(`GET /api/billing/credits/history`, L1 §8, 11B). 원장 행을 그대로 보여 준다 — 증감 0인 행(확정·환불 완료 기록)은 뺀다.
 * 문제 풀이는 예약(hold) 때 차감되고, 풀이를 마치지 못하면 반환(release)이 따로 한 줄로 붙는다.
 */
const KIND_BY_ENTRY: Readonly<Record<string, { kind: CreditHistoryKind; label: string }>> = {
  grant: { kind: "charge", label: "충전" },
  hold: { kind: "use", label: "문제 풀이" },
  release: { kind: "use_cancel", label: "풀이 취소로 돌려받음" },
  refund_hold: { kind: "refund", label: "환불" },
  refund_release: { kind: "refund_cancel", label: "환불 취소로 돌려받음" },
  admin_grant: { kind: "adjust", label: "지급" },
  admin_revoke: { kind: "adjust", label: "회수" },
  expire: { kind: "expire", label: "이용 기간 만료" },
};

export const CREDIT_HISTORY_DEFAULT_LIMIT = 20;
export const CREDIT_HISTORY_MAX_LIMIT = 50;

export interface CreditHistoryService {
  list(userId: string, input: { cursor: string | null; limit: number }): Promise<CreditHistoryResponse>;
}

export function encodeCreditHistoryCursor(cursor: CreditLedgerCursor): string {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id]), "utf8").toString("base64url");
}

export function decodeCreditHistoryCursor(value: string): CreditLedgerCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2) {
      const [createdAt, id] = parsed as unknown[];
      // 커서 값은 PostgREST 필터에 들어가므로 시각·uuid 모양만 받는다.
      if (typeof createdAt === "string" && typeof id === "string" && /^[0-9T:.+\- ]{10,40}Z?$/.test(createdAt) && /^[0-9a-zA-Z-]{1,64}$/.test(id)) {
        return { createdAt, id };
      }
    }
  } catch {
    // 아래 400
  }
  throw new AppError("validation_error", "내역 페이지 정보가 올바르지 않아요.", 400);
}

export function createCreditHistoryService(repo: Pick<CreditRepository, "listLedger">): CreditHistoryService {
  return {
    async list(userId, { cursor, limit }) {
      const before = cursor ? decodeCreditHistoryCursor(cursor) : null;
      const rows = await repo.listLedger(userId, { before, limit: limit + 1 });
      const page = rows.slice(0, limit);
      const items: CreditHistoryItem[] = page.map((row) => {
        const mapped = KIND_BY_ENTRY[row.entryType] ?? { kind: "adjust" as const, label: row.delta > 0 ? "지급" : "회수" };
        return { id: row.id, occurredAt: new Date(row.createdAt).toISOString(), kind: mapped.kind, label: mapped.label, delta: row.delta, balanceAfter: row.balanceAfter };
      });
      const last = page.at(-1);
      return { items, nextCursor: rows.length > limit && last ? encodeCreditHistoryCursor({ createdAt: last.createdAt, id: last.id }) : null };
    },
  };
}
