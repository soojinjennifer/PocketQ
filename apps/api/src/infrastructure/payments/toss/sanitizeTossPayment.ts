import { maskCardNumber } from "../../../modules/billing/maskers";
import { cardCompanyFromIssuerCode } from "./tossCardCompany";
import type { TossBillingAuthorization, TossCancel, TossCardInfo, TossPayment, TossTransaction } from "./tossClient";

/**
 * 토스 응답 → 허용 목록 필드만 남긴 객체(L1 §6.4, 계획 "sanitizeTossPayment").
 * `payment_attempts.raw_response`·로그에는 이 결과만 넣는다. billingKey·customerKey·키 문자열·카드 전체 번호는 들어가지 않는다.
 */

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseCard(value: unknown): TossCardInfo | null {
  const card = record(value);
  if (!card) return null;
  return {
    issuerCode: str(card["issuerCode"]),
    acquirerCode: str(card["acquirerCode"]),
    number: str(card["number"]),
    cardType: str(card["cardType"]),
    ownerType: str(card["ownerType"]),
  };
}

function parseCancels(value: unknown): TossCancel[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((item) => {
    const cancel = record(item) ?? {};
    return {
      transactionKey: str(cancel["transactionKey"]),
      cancelAmount: num(cancel["cancelAmount"]),
      canceledAt: str(cancel["canceledAt"]),
      cancelStatus: str(cancel["cancelStatus"]),
    };
  });
}

/** 토스 Payment JSON → TossPayment. 모르는 필드는 버린다. */
export function parseTossPayment(body: unknown): TossPayment {
  const payment = record(body) ?? {};
  const failure = record(payment["failure"]);
  const receipt = record(payment["receipt"]);
  const failureCode = failure ? str(failure["code"]) : null;
  return {
    paymentKey: str(payment["paymentKey"]),
    orderId: str(payment["orderId"]),
    status: str(payment["status"]),
    approvedAt: str(payment["approvedAt"]),
    totalAmount: num(payment["totalAmount"]),
    method: str(payment["method"]),
    card: parseCard(payment["card"]),
    receiptUrl: receipt ? str(receipt["url"]) : null,
    failure: failureCode ? { code: failureCode, message: (failure && str(failure["message"])) ?? "" } : null,
    cancels: parseCancels(payment["cancels"]),
  };
}

/**
 * 토스 거래 조회 JSON 배열 → TossTransaction[](허용 목록 필드만, customerKey 원문은 남기지 않는다).
 * 배열이 아니면 null(호출 측이 응답 이상으로 처리한다).
 */
export function parseTossTransactions(body: unknown): TossTransaction[] | null {
  if (!Array.isArray(body)) return null;
  return body.map((item) => {
    const tx = record(item) ?? {};
    return {
      transactionKey: str(tx["transactionKey"]),
      paymentKey: str(tx["paymentKey"]),
      orderId: str(tx["orderId"]),
      status: str(tx["status"]),
      transactionAt: str(tx["transactionAt"]),
      amount: num(tx["amount"]),
      method: str(tx["method"]),
    };
  });
}

/**
 * 토스 빌링키 발급 JSON → TossBillingAuthorization. billingKey가 없으면 null(호출 측이 응답 이상으로 처리).
 * 카드사 이름 우선순위: 최상위 `cardCompany`(비어 있지 않은 문자열) → `card.issuerCode`를 공식 코드표로 바꾼 이름 → null.
 * (테스트 키 발급 응답은 최상위 `cardCompany` 없이 `card.issuerCode`만 온다 — 2026-12-09 실제 응답 확인)
 */
export function parseTossBillingAuthorization(body: unknown): TossBillingAuthorization | null {
  const auth = record(body);
  if (!auth) return null;
  const billingKey = str(auth["billingKey"]);
  const customerKey = str(auth["customerKey"]);
  if (!billingKey || !customerKey) return null;
  const card = parseCard(auth["card"]);
  return {
    billingKey,
    customerKey,
    cardCompany: str(auth["cardCompany"]) ?? cardCompanyFromIssuerCode(card?.issuerCode),
    cardNumber: str(auth["cardNumber"]),
    card,
  };
}

export interface SanitizedTossPayment {
  paymentKey: string | null;
  orderId: string | null;
  status: string | null;
  approvedAt: string | null;
  totalAmount: number | null;
  method: string | null;
  card: {
    issuerCode: string | null;
    acquirerCode: string | null;
    number: string | null;
    cardType: string | null;
    ownerType: string | null;
  } | null;
  receiptUrl: string | null;
  failure: { code: string; message: string } | null;
  cancels?: TossCancel[] | null;
}

/** 저장·로그용. 카드 번호는 끝 4자리 마스킹으로 한 번 더 줄인다. */
export function sanitizeTossPayment(payment: TossPayment): SanitizedTossPayment {
  return {
    paymentKey: payment.paymentKey,
    orderId: payment.orderId,
    status: payment.status,
    approvedAt: payment.approvedAt,
    totalAmount: payment.totalAmount,
    method: payment.method,
    card: payment.card
      ? {
          issuerCode: payment.card.issuerCode,
          acquirerCode: payment.card.acquirerCode,
          number: maskCardNumber(payment.card.number),
          cardType: payment.card.cardType,
          ownerType: payment.card.ownerType,
        }
      : null,
    receiptUrl: payment.receiptUrl,
    failure: payment.failure,
    ...(payment.cancels ? { cancels: payment.cancels.map((c) => ({ ...c })) } : {}),
  };
}
