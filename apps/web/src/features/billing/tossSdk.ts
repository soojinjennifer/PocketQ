import { loadScript } from "../../shared/lib/external-script/loadScript";

/** 토스페이먼츠 결제위젯/결제창 SDK v2(표준). npm 의존성 없이 구독 신청 화면에서만 동적으로 불러온다(결제 Phase 2). */
export const TOSS_SDK_URL = "https://js.tosspayments.com/v2/standard";

/**
 * 이 앱이 쓰는 최소 타입만 정의한다(빌링 인증 = 카드 등록창). `any`를 쓰지 않는다.
 * 확인 필요(토스 문서, 계획 "토스 문서 확인 목록"): `requestBillingAuth` 파라미터 이름·iPad Safari에서 리다이렉트 방식으로 동작하는지,
 * failUrl에 붙는 쿼리(`code`·`message`) — 아래 이름은 토스 v2 문서 기준 기본안이다.
 */
export interface TossBillingAuthRequest {
  method: "CARD";
  successUrl: string;
  failUrl: string;
}

/**
 * 일반결제(카드) 결제창 — 크레딧 충전(C4). 금액은 start 응답 `amount`(서버 값) 그대로.
 * 확인 필요(계획 R-3): iPad Safari 리다이렉트 동작·같은 orderId 재사용(L1 Q40) — 아래 이름은 토스 v2 문서 기준 기본안이다.
 */
export interface TossPaymentRequest {
  method: "CARD";
  amount: { currency: "KRW"; value: number };
  orderId: string;
  orderName: string;
  successUrl: string;
  failUrl: string;
}

export interface TossPaymentInstance {
  requestBillingAuth: (request: TossBillingAuthRequest) => Promise<void>;
  requestPayment: (request: TossPaymentRequest) => Promise<void>;
}

export interface TossPaymentsInstance {
  payment: (options: { customerKey: string }) => TossPaymentInstance;
}

type TossPaymentsFactory = (clientKey: string) => TossPaymentsInstance;

function readFactory(): TossPaymentsFactory | null {
  const candidate: unknown = (window as unknown as { TossPayments?: unknown }).TossPayments;
  return typeof candidate === "function" ? (candidate as TossPaymentsFactory) : null;
}

/** SDK를 (한 번만) 불러와 clientKey로 초기화한다. 스크립트·초기화 실패는 reject. */
export async function loadTossPayments(clientKey: string): Promise<TossPaymentsInstance> {
  await loadScript(TOSS_SDK_URL);
  const factory = readFactory();
  if (!factory) throw new Error("토스페이먼츠 SDK를 초기화하지 못했습니다.");
  return factory(clientKey);
}
