import {
  TossApiError,
  TossNetworkError,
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
 * - decline: 카드 거절(기본 403 REJECT_CARD_COMPANY) — 청구 없음
 * - timeout_after_charge: 토스는 승인했는데 응답이 유실됨 → 조회하면 DONE
 * - timeout_before_charge: 요청이 도달하지 않음 → 조회하면 404 NOT_FOUND_PAYMENT
 * - server_error: 5xx(승인 여부 모름) — 청구 없음으로 기록, 조회하면 NOT_FOUND
 * - credential_error: 401 UNAUTHORIZED_KEY — 청구 없음
 */
export type FakeChargeBehavior =
  | { type: "success" }
  | { type: "decline"; status?: number; code?: string; message?: string }
  | { type: "timeout_after_charge" }
  | { type: "timeout_before_charge" }
  | { type: "server_error" }
  | { type: "credential_error" };

export type FakeIssueBehavior =
  | { type: "success"; cardCompany?: string | null; cardNumber?: string | null }
  | { type: "fail"; status?: number; code?: string; message?: string }
  | { type: "credential_error" }
  | { type: "network" };

export const FAKE_BILLING_KEY_PREFIX = "fake_billing_key_SECRET_";

export interface FakeTossOptions {
  defaultCharge?: FakeChargeBehavior;
  defaultIssue?: FakeIssueBehavior;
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
  let chargeGate: Promise<void> | null = null;
  let issueCount = 0;
  const calls = {
    issue: [] as IssueBillingKeyInput[],
    charge: [] as ChargeBillingInput[],
    lookup: [] as string[],
  };
  let actualCharges = 0;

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
      const behavior = chargeQueue.shift() ?? options.defaultCharge ?? { type: "success" };
      switch (behavior.type) {
        case "success": {
          actualCharges += 1;
          const payment = donePayment(input);
          chargedOrders.set(input.orderId, { payment });
          idempotent.set(input.idempotencyKey, () => payment);
          return payment;
        }
        case "decline": {
          const error = new TossApiError(behavior.status ?? 403, behavior.code ?? "REJECT_CARD_COMPANY", behavior.message ?? "결제 승인이 거절되었습니다.");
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
      }
    },

    getPaymentByOrderId(orderId) {
      calls.lookup.push(orderId);
      const charged = chargedOrders.get(orderId);
      if (charged) return Promise.resolve(charged.payment);
      return Promise.reject(new TossApiError(404, "NOT_FOUND_PAYMENT", "존재하지 않는 결제 정보 입니다."));
    },
  };

  return {
    client,
    calls,
    /** 실제로 청구된 횟수(멱등 재생 제외). */
    get actualCharges(): number {
      return actualCharges;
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
