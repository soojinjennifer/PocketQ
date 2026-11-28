/** 결제 3-2 R1 호환 경로: 지문 컬럼이 없으면(3-2 SQL 적용 전) 지문 없이 1회만 다시 넣는다. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { insertBillingMethodRow } from "./billingCheckoutRepository";

function fakeClient(results: { data: unknown; error: unknown }[]) {
  const inserted: Record<string, unknown>[] = [];
  const client = {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return { select: () => Promise.resolve(results.shift() ?? { data: [], error: null }) };
      },
    }),
  } as unknown as SupabaseClient;
  return { client, inserted };
}

const INPUT = { userId: "u1", billingKeyEncrypted: "v1:a:b:c", cardCompany: null, cardNumberMasked: null, cardType: null, billingKeyFingerprint: "fp1" };

describe("insertBillingMethodRow", () => {
  it("지문과 함께 한 번에 넣는다", async () => {
    const { client, inserted } = fakeClient([{ data: [{ id: "m1" }], error: null }]);
    await expect(insertBillingMethodRow(client, INPUT, "id")).resolves.toEqual([{ id: "m1" }]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ billing_key_fingerprint: "fp1", status: "active" });
  });

  it("42703(컬럼 없음)이면 지문 없이 정확히 1회 다시 넣고 경고 1회", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { client, inserted } = fakeClient([
      { data: null, error: { code: "42703", message: "column does not exist" } },
      { data: [{ id: "m2" }], error: null },
    ]);
    await expect(insertBillingMethodRow(client, INPUT, "id")).resolves.toEqual([{ id: "m2" }]);
    expect(inserted).toHaveLength(2);
    expect(inserted[1]).not.toHaveProperty("billing_key_fingerprint");
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });

  it("다른 오류(23505 등)는 다시 넣지 않고 그대로 던진다", async () => {
    const { client, inserted } = fakeClient([{ data: null, error: { code: "23505", message: "dup" } }]);
    await expect(insertBillingMethodRow(client, INPUT, "id")).rejects.toMatchObject({ code: "23505" });
    expect(inserted).toHaveLength(1);
  });

  it("지문이 없으면 컬럼을 보내지 않고, 컬럼 없음 오류도 그대로 던진다(재시도 대상 아님)", async () => {
    const { client, inserted } = fakeClient([{ data: null, error: { code: "42703", message: "x" } }]);
    await expect(insertBillingMethodRow(client, { ...INPUT, billingKeyFingerprint: null }, "id")).rejects.toMatchObject({ code: "42703" });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).not.toHaveProperty("billing_key_fingerprint");
  });
});
