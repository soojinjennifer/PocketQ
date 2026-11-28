import {
  issueIdempotencyKey,
  TossApiError,
  TossNetworkError,
  type CancelPaymentInput,
  type ChargeBillingInput,
  type IssueBillingKeyInput,
  type TossBillingAuthorization,
  type TossClient,
  type TossPayment,
} from "./tossClient";

/**
 * 테스트용 가짜 토스 클라이언트. **실제 토스에 연결하지 않는다.**
 * 토스 쪽 "실제로 결제됐는지"를 따로 기억해서, 타임아웃(응답 유실) 뒤 주문 조회가 DONE/NOT_FOUND를 일관되게 돌려준다.
 * 같은 Idempotency-Key 재요청은 토스처럼 첫 결과를 그대로 재생하고 새로 청구하지 않는다(`actualCharges`로 확인).
 *
 * 결제 시나리오(`queueCharge`로 차례대로, 비면 `defaultCharge`):
 * - success: 승인(DONE)
 * - decline: 카드 거절(기본 403 REJECT_CARD_PAYMENT — 한도초과·잔액부족) — 청구 없음
 * - timeout_after_charge: 토스는 승인했는데 응답이 유실됨 → 조회하면 DONE
 * - timeout_before_charge: 요청이 도달하지 않음 → 조회하면 404 NOT_FOUND_PAYMENT
 * - server_error: 5xx(승인 여부 모름) — 청구 없음으로 기록, 조회하면 NOT_FOUND
 * - credential_error: 401 UNAUTHORIZED_KEY — 청구 없음
 * - maybe_processed(3-2a): "처리됐을 수 있음" 4xx(기본 400 DUPLICATED_ORDER_ID). `charged`(기본 true)면 토스는 승인돼 있다 → 조회하면 DONE
 * - processing_409(3-2a): 409 IDEMPOTENT_REQUEST_PROCESSING. `charged`(기본 true)면 앞선 요청이 승인을 끝낸다 → 조회하면 DONE
 *
 * 결제 3단계 확장(계획 §7.1):
 * - authKey 일회용(G5, 기본 on): 같은 authKey로 두 번째 발급 → 400 INVALID_BILL_KEY_REQUEST(토스 문서상 가장 가까운 코드, 3-2a T3-d).
 *   `reusedAuthKeyError: "not_found"`면 404 NOT_FOUND_BILLING 변형. `rejectReusedAuthKey: false`로 끌 수 있다.
 * - 발급 멱등 재생(3-2a T2-d, 기본 off): `replayIssueIdempotency: true`면 같은 Idempotency-Key("iss_"+sha256(authKey))
 *   재요청에 첫 결과를 재생한다(토스 재생 동작은 확인 필요라 기본은 현행처럼 거절). `calls.issueIdempotencyKeys`로 키를 확인한다.
 * - `queueChargeFor(orderId, …)`: 특정 orderId의 결제 동작 지정(갱신 잡 테스트). 일반 큐보다 먼저 본다.
 * - `cancelPayment`: success / reject / timeout_after_cancel(토스는 취소했는데 응답 유실) / timeout_before_cancel. 남은 금액 초과는 400.
 *   같은 Idempotency-Key 재요청은 첫 결과를 재생한다(`actualCancels`로 확인).
 * - `deleteBillingKey`(`queueDelete`): success / not_found(404 NOT_FOUND_BILLING) / server_error(= fail, 500) / timeout.
 */
export type FakeChargeBehavior =
  | { type: "success" }
  | { type: "decline"; status?: number; code?: string; message?: string }
  | { type: "timeout_after_charge" }
  | { type: "timeout_before_charge" }
  | { type: "server_error" }
  | { type: "credential_error" }
  | { type: "maybe_processed"; code?: string; status?: number; charged?: boolean }
  | { type: "processing_409"; charged?: boolean };

export type FakeIssueBehavior =
  | { type: "success"; cardCompany?: string | null; cardNumber?: string | null }
  | { type: "fail"; status?: number; code?: string; message?: string }
  | { type: "credential_error" }
  | { type: "network" };

export type FakeCancelBehavior =
  | { type: "success" }
  | { type: "reject"; status?: number; code?: string; message?: string }
  | { type: "timeout_after_cancel" }
  | { type: "timeout_before_cancel" };

export type FakeDeleteBehavior = { type: "success" } | { type: "not_found" } | { type: "server_error" } | { type: "fail" } | { type: "timeout" };

export const FAKE_BILLING_KEY_PREFIX = "fake_billing_key_SECRET_";

export interface FakeTossOptions {
  defaultCharge?: FakeChargeBehavior;
  defaultIssue?: FakeIssueBehavior;
  /** 같은 authKey 재발급 거절(G5). 기본 true. */
  rejectReusedAuthKey?: boolean;
  /** 재사용 authKey 거절 코드. 기본 invalid(400 INVALID_BILL_KEY_REQUEST), not_found(404 NOT_FOUND_BILLING). */
  reusedAuthKeyError?: "invalid" | "not_found";
  /** 같은 발급 Idempotency-Key 재요청에 첫 결과를 재생한다. 기본 false. */
  replayIssueIdempotency?: boolean;
  /** 승인 시각(ISO). 기본은 호출 시점. */
  approvedAt?: () => string;
}

interface Charged {
  payment: TossPayment;
}

export function createFakeTossClient(options: FakeTossOptions = {}) {
  const chargeQueue: FakeChargeBehavior[] = [];
  const issueQueue: FakeIssueBehavior[] = [];
  const idempotent = new Map<string, () => TossPayment>();
  const chargedOrders = new Map<string, Charged>();
  const orderChargeQueues = new Map<string, FakeChargeBehavior[]>();
  const cancelQueue: FakeCancelBehavior[] = [];
  const deleteQueue: FakeDeleteBehavior[] = [];
  const cancelReplay = new Map<string, () => TossPayment>();
  const usedAuthKeys = new Set<string>();
  const issueReplay = new Map<string, TossBillingAuthorization>();
  let chargeGate: Promise<void> | null = null;
  let issueCount = 0;
  let cancelSeq = 0;
  const calls = {
    issue: [] as IssueBillingKeyInput[],
    /** 발급 요청마다 http 어댑터가 붙일 Idempotency-Key(authKey 원문이 아님). */
    issueIdempotencyKeys: [] as string[],
    charge: [] as ChargeBillingInput[],
    lookup: [] as string[],
    cancel: [] as { paymentKey: string; input: CancelPaymentInput }[],
    deleteBillingKey: [] as string[],
  };
  let actualCharges = 0;
  let actualCancels = 0;
  const rejectReusedAuthKey = options.rejectReusedAuthKey ?? true;

  function approvedAt(): string {
    return options.approvedAt ? options.approvedAt() : new Date().toISOString();
  }

  function donePayment(input: ChargeBillingInput): TossPayment {
    return {
      paymentKey: `pay_${input.orderId}`,
      orderId: input.orderId,
      status: "DONE",
      approvedAt: approvedAt(),
      totalAmount: input.amount,
      method: "카드",
      card: { issuerCode: "61", acquirerCode: "31", number: "43301234****123*", cardType: "신용", ownerType: "개인" },
      receiptUrl: "https://dashboard.tosspayments.com/receipt/fake",
      failure: null,
    };
  }

  const client: TossClient = {
    issueBillingKey(input) {
      calls.issue.push({ ...input });
      const replayKey = issueIdempotencyKey(input.authKey);
      calls.issueIdempotencyKeys.push(replayKey);
      const replayed = options.replayIssueIdempotency ? issueReplay.get(replayKey) : undefined;
      if (replayed) return Promise.resolve(structuredClone(replayed));
      if (rejectReusedAuthKey && usedAuthKeys.has(input.authKey)) {
        return Promise.reject(
          options.reusedAuthKeyError === "not_found"
            ? new TossApiError(404, "NOT_FOUND_BILLING", "존재하지 않는 빌링 결제 인증 정보 입니다.")
            : new TossApiError(400, "INVALID_BILL_KEY_REQUEST", "빌링키 인증이 완료되지 않았거나 유효하지 않은 빌링 거래 건입니다."),
        );
      }
      usedAuthKeys.add(input.authKey);
      const behavior = issueQueue.shift() ?? options.defaultIssue ?? { type: "success" };
      switch (behavior.type) {
        case "success": {
          issueCount += 1;
          const result: TossBillingAuthorization = {
            billingKey: `${FAKE_BILLING_KEY_PREFIX}${issueCount}`,
            customerKey: input.customerKey,
            cardCompany: behavior.cardCompany === undefined ? "현대" : behavior.cardCompany,
            cardNumber: behavior.cardNumber === undefined ? "43301234****123*" : behavior.cardNumber,
            card: { issuerCode: "61", acquirerCode: "31", number: "43301234****123*", cardType: "신용", ownerType: "개인" },
          };
          if (options.replayIssueIdempotency) issueReplay.set(replayKey, structuredClone(result));
          return Promise.resolve(result);
        }
        case "fail":
          return Promise.reject(
            new TossApiError(behavior.status ?? 400, behavior.code ?? "INVALID_CARD_NUMBER", behavior.message ?? "카드번호를 다시 확인해주세요."),
          );
        case "credential_error":
          return Promise.reject(new TossApiError(401, "UNAUTHORIZED_KEY", "인증되지 않은 시크릿 키 혹은 클라이언트 키 입니다."));
        case "network":
          return Promise.reject(new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다."));
      }
    },

    async chargeBilling(input) {
      calls.charge.push({ ...input });
      if (chargeGate) await chargeGate;
      const replay = idempotent.get(input.idempotencyKey);
      if (replay) return replay();
      const behavior = orderChargeQueues.get(input.orderId)?.shift() ?? chargeQueue.shift() ?? options.defaultCharge ?? { type: "success" };
      switch (behavior.type) {
        case "success": {
          actualCharges += 1;
          const payment = donePayment(input);
          chargedOrders.set(input.orderId, { payment });
          idempotent.set(input.idempotencyKey, () => payment);
          return payment;
        }
        case "decline": {
          const error = new TossApiError(behavior.status ?? 403, behavior.code ?? "REJECT_CARD_PAYMENT", behavior.message ?? "한도초과 혹은 잔액부족으로 결제에 실패했습니다.");
          idempotent.set(input.idempotencyKey, () => {
            throw error;
          });
          throw error;
        }
        case "timeout_after_charge": {
          actualCharges += 1;
          const payment = donePayment(input);
          chargedOrders.set(input.orderId, { payment });
          idempotent.set(input.idempotencyKey, () => payment);
          throw new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.");
        }
        case "timeout_before_charge":
          throw new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.");
        case "server_error":
          throw new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", "내부 시스템 처리 작업이 실패했습니다.");
        case "credential_error":
          throw new TossApiError(401, "UNAUTHORIZED_KEY", "인증되지 않은 시크릿 키 혹은 클라이언트 키 입니다.");
        case "maybe_processed":
        case "processing_409": {
          if (behavior.charged ?? true) {
            actualCharges += 1;
            const payment = donePayment(input);
            chargedOrders.set(input.orderId, { payment });
            idempotent.set(input.idempotencyKey, () => payment);
          }
          if (behavior.type === "processing_409") throw new TossApiError(409, "IDEMPOTENT_REQUEST_PROCESSING", "이전 멱등 요청이 처리중입니다.");
          throw new TossApiError(behavior.status ?? 400, behavior.code ?? "DUPLICATED_ORDER_ID", "이미 승인 및 취소가 진행된 중복된 주문번호 입니다.");
        }
      }
    },

    getPaymentByOrderId(orderId) {
      calls.lookup.push(orderId);
      const charged = chargedOrders.get(orderId);
      if (charged) return Promise.resolve(structuredClone(charged.payment));
      return Promise.reject(new TossApiError(404, "NOT_FOUND_PAYMENT", "존재하지 않는 결제 정보 입니다."));
    },

    async cancelPayment(paymentKey, input) {
      calls.cancel.push({ paymentKey, input: { ...input } });
      await Promise.resolve();
      const replay = cancelReplay.get(input.idempotencyKey);
      if (replay) return replay();
      const charged = [...chargedOrders.values()].find((c) => c.payment.paymentKey === paymentKey);
      if (!charged) throw new TossApiError(404, "NOT_FOUND_PAYMENT", "존재하지 않는 결제 정보 입니다.");
      const behavior = cancelQueue.shift() ?? { type: "success" };
      if (behavior.type === "timeout_before_cancel") throw new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.");
      if (behavior.type === "reject") {
        const error = new TossApiError(behavior.status ?? 400, behavior.code ?? "NOT_CANCELABLE_PAYMENT", behavior.message ?? "취소할 수 없는 결제입니다.");
        cancelReplay.set(input.idempotencyKey, () => {
          throw error;
        });
        throw error;
      }
      const total = charged.payment.totalAmount ?? 0;
      const already = (charged.payment.cancels ?? []).reduce((sum, c) => sum + (c.cancelAmount ?? 0), 0);
      const amount = input.cancelAmount ?? total - already;
      if (amount <= 0 || already + amount > total) {
        throw new TossApiError(400, "NOT_CANCELABLE_AMOUNT", "취소 할 수 없는 금액 입니다.");
      }
      actualCancels += 1;
      cancelSeq += 1;
      const cancels = [...(charged.payment.cancels ?? []), { transactionKey: `fake_tx_${cancelSeq}`, cancelAmount: amount, canceledAt: approvedAt(), cancelStatus: "DONE" }];
      charged.payment = { ...charged.payment, status: already + amount >= total ? "CANCELED" : "PARTIAL_CANCELED", cancels };
      const snapshot = structuredClone(charged.payment);
      cancelReplay.set(input.idempotencyKey, () => structuredClone(snapshot));
      if (behavior.type === "timeout_after_cancel") throw new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다.");
      return structuredClone(snapshot);
    },

    deleteBillingKey(billingKey) {
      calls.deleteBillingKey.push(billingKey);
      const behavior = deleteQueue.shift() ?? { type: "success" };
      switch (behavior.type) {
        case "success":
          return Promise.resolve();
        case "not_found":
          return Promise.reject(new TossApiError(404, "NOT_FOUND_BILLING", "존재하지 않는 빌링 결제 인증 정보 입니다."));
        case "server_error":
        case "fail":
          return Promise.reject(new TossApiError(500, "FAILED_INTERNAL_SYSTEM_PROCESSING", "내부 시스템 처리 작업이 실패했습니다."));
        case "timeout":
          return Promise.reject(new TossNetworkError("timeout", "토스페이먼츠 응답 시간이 초과됐습니다."));
      }
    },
  };

  return {
    client,
    calls,
    /** 실제로 청구된 횟수(멱등 재생 제외). */
    get actualCharges(): number {
      return actualCharges;
    },
    /** 실제로 취소된 횟수(멱등 재생 제외). */
    get actualCancels(): number {
      return actualCancels;
    },
    queueChargeFor(orderId: string, ...behaviors: FakeChargeBehavior[]): void {
      const queue = orderChargeQueues.get(orderId) ?? [];
      queue.push(...behaviors);
      orderChargeQueues.set(orderId, queue);
    },
    queueCancel(...behaviors: FakeCancelBehavior[]): void {
      cancelQueue.push(...behaviors);
    },
    queueDelete(...behaviors: FakeDeleteBehavior[]): void {
      deleteQueue.push(...behaviors);
    },
    /** 토스 쪽 결제 상태(테스트 검증용). */
    paymentFor(orderId: string): TossPayment | null {
      const charged = chargedOrders.get(orderId);
      return charged ? structuredClone(charged.payment) : null;
    },
    queueCharge(...behaviors: FakeChargeBehavior[]): void {
      chargeQueue.push(...behaviors);
    },
    queueIssue(...behaviors: FakeIssueBehavior[]): void {
      issueQueue.push(...behaviors);
    },
    /** 다음 결제 요청들을 release()까지 붙잡는다(동시성 시험). */
    holdCharges(): { release: () => void } {
      let release: () => void = () => undefined;
      chargeGate = new Promise<void>((resolve) => {
        release = () => {
          chargeGate = null;
          resolve();
        };
      });
      return { release: () => release() };
    },
    /** 토스 쪽에서 결제가 이미 승인됐다고 표시한다(대사 시나리오). */
    markCharged(input: ChargeBillingInput): void {
      chargedOrders.set(input.orderId, { payment: donePayment(input) });
    },
  };
}

export type FakeToss = ReturnType<typeof createFakeTossClient>;
