import type { CheckoutRuntimeConfig } from "../../../modules/billing/checkoutAvailability";
import type { TossClient } from "./tossClient";
import { createTossHttpClient } from "./tossHttpClient";

export type TossClientFactory = (config: CheckoutRuntimeConfig) => TossClient;

/**
 * 결제가 열렸을 때만 토스 클라이언트를 만든다(Q-O1 "닫힘이면 만들지도 부르지도 않음").
 * 서비스는 게이트(`CheckoutAvailability.check()`)가 open일 때만 이 함수를 부른다. 같은 시크릿 키면 인스턴스를 재사용한다.
 */
export function createLazyTossClientFactory(create: TossClientFactory = (config) => createTossHttpClient({ secretKey: config.secretKey })): TossClientFactory {
  let cached: { secretKey: string; client: TossClient } | null = null;
  return (config) => {
    if (cached?.secretKey !== config.secretKey) cached = { secretKey: config.secretKey, client: create(config) };
    return cached.client;
  };
}
