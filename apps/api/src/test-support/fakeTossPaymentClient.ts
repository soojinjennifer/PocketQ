import { TossApiError, type CancelPaymentInput, type ListTransactionsInput, type TossPayment, type TossTransaction } from "../infrastructure/payments/toss/tossClient";
import type { ConfirmPaymentInput, TossPaymentClient } from "../infrastructure/payments/toss/tossPaymentClient";

/**
 * 테스트 전용 토스 일반결제 클라이언트. 승인된 결제를 orderId별로 기억해서 조회·취소가 같은 상태를 본다.
 * - `confirmPlan`: 다음 승인 호출 결과(큐). 비면 금액 그대로 DONE.
 * - 같은 Idempotency-Key 재승인은 토스처럼 첫 결과를 돌려준다(승인 1회 보장 검증은 `confirmCalls`로 센다).
 */

export type ConfirmStep = { type: "done"; totalAmount?: number } | { type: "error"; error: Error; approveAnyway?: boolean } | { type: "hang"; release: Promise<void> };

export class FakeTossPaymentClient implements TossPaymentClient {
  readonly payments = new Map<string, TossPayment>();
  readonly confirmCalls: ConfirmPaymentInput[] = [];
  readonly cancelCalls: { paymentKey: string; input: CancelPaymentInput }[] = [];
  readonly lookupCalls: string[] = [];
  readonly confirmPlan: ConfirmStep[] = [];
  /** 다음 조회 오류(큐). */
  readonly lookupErrors: Error[] = [];
  /** 다음 취소 오류(큐). */
  readonly cancelErrors: Error[] = [];
  transactions: TossTransaction[] = [];
  private readonly byKey = new Map<string, TossPayment>();
  now: () => Date = () => new Date();

  approve(orderId: string, paymentKey: string, totalAmount: number): TossPayment {
    const payment: TossPayment = {
      paymentKey,
      orderId,
      status: "DONE",
      approvedAt: this.now().toISOString(),
      totalAmount,
      method: "카드",
      card: null,
      receiptUrl: null,
      failure: null,
      cancels: [],
    };
    this.payments.set(orderId, payment);
    return payment;
  }

  async confirmPayment(input: ConfirmPaymentInput): Promise<TossPayment> {
    this.confirmCalls.push(input);
    const replay = this.byKey.get(input.idempotencyKey);
    if (replay) return { ...replay };
    const step = this.confirmPlan.shift() ?? { type: "done" };
    if (step.type === "hang") {
      await step.release;
      const payment = this.approve(input.orderId, input.paymentKey, input.amount);
      this.byKey.set(input.idempotencyKey, payment);
      return { ...payment };
    }
    if (step.type === "error") {
      if (step.approveAnyway) this.byKey.set(input.idempotencyKey, this.approve(input.orderId, input.paymentKey, input.amount));
      throw step.error;
    }
    const payment = this.approve(input.orderId, input.paymentKey, step.totalAmount ?? input.amount);
    this.byKey.set(input.idempotencyKey, payment);
    return { ...payment };
  }

  getPayment(paymentKey: string): Promise<TossPayment> {
    this.lookupCalls.push(paymentKey);
    const error = this.lookupErrors.shift();
    if (error) return Promise.reject(error);
    const payment = [...this.payments.values()].find((p) => p.paymentKey === paymentKey);
    return payment ? Promise.resolve({ ...payment }) : Promise.reject(new TossApiError(404, "NOT_FOUND_PAYMENT", "결제 없음"));
  }

  getPaymentByOrderId(orderId: string): Promise<TossPayment> {
    this.lookupCalls.push(orderId);
    const error = this.lookupErrors.shift();
    if (error) return Promise.reject(error);
    const payment = this.payments.get(orderId);
    return payment ? Promise.resolve({ ...payment }) : Promise.reject(new TossApiError(404, "NOT_FOUND_PAYMENT", "결제 없음"));
  }

  cancelPayment(paymentKey: string, input: CancelPaymentInput): Promise<TossPayment> {
    this.cancelCalls.push({ paymentKey, input });
    const error = this.cancelErrors.shift();
    if (error) return Promise.reject(error);
    const payment = [...this.payments.values()].find((p) => p.paymentKey === paymentKey);
    if (!payment) return Promise.reject(new TossApiError(404, "NOT_FOUND_PAYMENT", "결제 없음"));
    const cancels = payment.cancels ?? [];
    if (!cancels.some((c) => c.transactionKey === input.idempotencyKey)) {
      const already = cancels.reduce((s, c) => s + (c.cancelAmount ?? 0), 0);
      const amount = input.cancelAmount ?? (payment.totalAmount ?? 0) - already;
      cancels.push({ transactionKey: input.idempotencyKey, cancelAmount: amount, canceledAt: this.now().toISOString(), cancelStatus: "DONE" });
      payment.cancels = cancels;
      const total = cancels.reduce((s, c) => s + (c.cancelAmount ?? 0), 0);
      payment.status = total >= (payment.totalAmount ?? 0) ? "CANCELED" : "PARTIAL_CANCELED";
    }
    return Promise.resolve({ ...payment, cancels: [...cancels] });
  }

  listTransactions(input: ListTransactionsInput): Promise<TossTransaction[]> {
    void input;
    return Promise.resolve(input.startingAfter ? [] : [...this.transactions]);
  }
}
