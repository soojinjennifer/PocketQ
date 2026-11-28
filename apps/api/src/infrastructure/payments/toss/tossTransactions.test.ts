/** 결제 3-2 §3 거래 조회 어댑터(fetch만 가짜, 실제 토스 호출 없음)와 가짜 원장. */
import { describe, expect, it } from "vitest";
import { createFakeTossClient } from "./fakeTossClient";
import { TossApiError } from "./tossClient";
import { createTossHttpClient } from "./tossHttpClient";

function client(respond: (url: string, init: RequestInit | undefined) => Response, seen: { url: string; init: RequestInit | undefined }[] = []) {
  return createTossHttpClient({
    secretKey: "test_sk_FAKE",
    baseUrl: "https://toss.invalid",
    timeouts: { long: 50, lookup: 10 },
    fetchImpl: (input, init) => {
      const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
      seen.push({ url, init });
      return Promise.resolve(respond(url, init));
    },
  });
}

describe("tossHttpClient.listTransactions", () => {
  it("GET /v1/transactions?startDate&endDate&limit(&startingAfter), 허용 목록 필드만(customerKey·mId 버림)", async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const c = client(
      () =>
        new Response(
          JSON.stringify([
            { mId: "tvivarepublica", transactionKey: "tx1", paymentKey: "pk1", orderId: "pq_n_1", method: "카드", customerKey: "CUSTOMER_SECRET", status: "DONE", transactionAt: "2027-01-30T03:00:01+09:00", amount: 27000, receiptUrl: "https://r" },
          ]),
          { status: 200 },
        ),
      seen,
    );
    const txs = await c.listTransactions({ startDate: "2027-01-30T00:00:00", endDate: "2027-01-31T00:00:00", startingAfter: "tx0", limit: 1000 });
    expect(txs).toEqual([{ transactionKey: "tx1", paymentKey: "pk1", orderId: "pq_n_1", status: "DONE", transactionAt: "2027-01-30T03:00:01+09:00", amount: 27000, method: "카드" }]);
    expect(JSON.stringify(txs)).not.toContain("CUSTOMER_SECRET");
    const url = new URL(seen[0]?.url ?? "");
    expect(url.pathname).toBe("/v1/transactions");
    expect(Object.fromEntries(url.searchParams)).toEqual({ startDate: "2027-01-30T00:00:00", endDate: "2027-01-31T00:00:00", limit: "1000", startingAfter: "tx0" });
    expect(seen[0]?.init?.method).toBe("GET");
  });

  it("첫 페이지는 startingAfter 없이, 배열이 아니면 invalid_response, 400 INVALID_TRANSACTION_KEY·429는 TossApiError", async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    await client(() => new Response("[]", { status: 200 }), seen).listTransactions({ startDate: "a", endDate: "b", limit: 10 });
    expect(new URL(seen[0]?.url ?? "").searchParams.has("startingAfter")).toBe(false);
    await expect(client(() => new Response("{}", { status: 200 })).listTransactions({ startDate: "a", endDate: "b", limit: 1 })).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(client(() => new Response("", { status: 200 })).listTransactions({ startDate: "a", endDate: "b", limit: 1 })).rejects.toMatchObject({ kind: "invalid_response" });
    await expect(
      client(() => new Response(JSON.stringify({ code: "INVALID_TRANSACTION_KEY", message: "x" }), { status: 400 })).listTransactions({ startDate: "a", endDate: "b", limit: 1 }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_TRANSACTION_KEY" });
    await expect(client(() => new Response("Too Many", { status: 429 })).listTransactions({ startDate: "a", endDate: "b", limit: 1 })).rejects.toBeInstanceOf(TossApiError);
  });

  it("긴 타임아웃(65초 계열)을 쓴다 — 조회 타임아웃(30초 계열)보다 오래 기다린다", async () => {
    const slow = createTossHttpClient({
      secretKey: "test_sk_FAKE",
      baseUrl: "https://toss.invalid",
      timeouts: { long: 80, lookup: 5 },
      fetchImpl: (_input, init) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response("[]", { status: 200 })), 30);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
          });
        }),
    });
    await expect(slow.listTransactions({ startDate: "a", endDate: "b", limit: 1 })).resolves.toEqual([]);
  });
});

describe("fakeTossClient 원장·콘솔 취소·late_cancel", () => {
  it("승인·취소가 원장에 쌓이고 기간·커서·limit로 돌려준다", async () => {
    const fake = createFakeTossClient({ approvedAt: () => "2027-01-30T03:00:00.000Z" });
    await fake.client.chargeBilling({ billingKey: "k", customerKey: "c", amount: 27000, orderId: "pq_n_a", orderName: "x", idempotencyKey: "pq_n_a" });
    await fake.client.chargeBilling({ billingKey: "k", customerKey: "c", amount: 27000, orderId: "pq_n_b", orderName: "x", idempotencyKey: "pq_n_b" });
    fake.consoleCancel("pq_n_a", 5000);
    const all = await fake.client.listTransactions({ startDate: "2027-01-30T00:00:00", endDate: "2027-01-31T00:00:00", limit: 10 });
    expect(all.map((t) => [t.orderId, t.status, t.amount])).toEqual([
      ["pq_n_a", "DONE", 27000],
      ["pq_n_b", "DONE", 27000],
      ["pq_n_a", "PARTIAL_CANCELED", 5000],
    ]);
    const page2 = await fake.client.listTransactions({ startDate: "2027-01-30T00:00:00", endDate: "2027-01-31T00:00:00", limit: 1, startingAfter: all[0]?.transactionKey ?? "" });
    expect(page2.map((t) => t.orderId)).toEqual(["pq_n_b"]);
    expect(await fake.client.listTransactions({ startDate: "2027-01-31T00:00:00", endDate: "2027-02-01T00:00:00", limit: 10 })).toEqual([]);
    expect(fake.actualCancels).toBe(1);
  });

  it("late_cancel: 첫 요청 타임아웃 → 같은 키는 반영 전 409 → landLateCancels 뒤 첫 결과 재생(취소 1회)", async () => {
    const fake = createFakeTossClient();
    const paid = await fake.client.chargeBilling({ billingKey: "k", customerKey: "c", amount: 27000, orderId: "pq_n_c", orderName: "x", idempotencyKey: "pq_n_c" });
    fake.queueCancel({ type: "late_cancel" });
    const input = { cancelReason: "r", cancelAmount: 10000, idempotencyKey: "rk-1" };
    await expect(fake.client.cancelPayment(paid.paymentKey ?? "", input)).rejects.toMatchObject({ kind: "timeout" });
    await expect(fake.client.cancelPayment(paid.paymentKey ?? "", input)).rejects.toMatchObject({ status: 409, code: "IDEMPOTENT_REQUEST_PROCESSING" });
    expect(fake.landLateCancels()).toBe(1);
    const replay = await fake.client.cancelPayment(paid.paymentKey ?? "", input);
    expect(replay.cancels?.map((c) => c.cancelAmount)).toEqual([10000]);
    expect(fake.actualCancels).toBe(1);
  });
});
