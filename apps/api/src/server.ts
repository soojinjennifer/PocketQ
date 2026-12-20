import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { fileURLToPath } from "node:url";
import { createApp } from "./app";
import { env } from "./config/env";
import { activateBillingCheckoutDatabase } from "./infrastructure/persistence/billingCheckoutRepository";
import { activateBillingDatabase } from "./infrastructure/persistence/billingRepository";
import { activateCreditOrderDatabase } from "./infrastructure/persistence/creditOrderRepository";
import { activateCreditDatabase } from "./infrastructure/persistence/creditRepository";

// 결제 판정이 billing_settings·profiles·subscriptions를 실제로 읽게 한다. createApp()만 쓰는 테스트·스크립트는 코드 기본값
// (유료 전환 off = 모두 무료 운영)으로 동작하며 Supabase를 부르지 않는다(billingRepository 주석 참고).
activateBillingDatabase();
// 결제 Phase 2 설정(checkout_opens_at 등)도 기동 뒤에만 읽는다. 결제 스위치(env)가 닫혀 있으면 이 값과 무관하게 DB를 읽지 않는다.
activateBillingCheckoutDatabase();
// 선불 크레딧(C1) 설정·잔액도 기동 뒤에만 읽는다. 크레딧 스위치(billing_settings.credits_enabled)가 off면 판정·차감 경로는 잔액을 읽지 않는다.
activateCreditDatabase();
activateCreditOrderDatabase();

const app = createApp();

const certDir = fileURLToPath(new URL("../.cert", import.meta.url));
const keyPath = `${certDir}/key.pem`;
const certPath = `${certDir}/cert.pem`;
// apps/web/vite.config.ts와 동일한 이유: 프론트가 iPad 카메라 테스트를 위해 mkcert HTTPS로 뜬
// 상태에서 이 API를 http로 호출하면 브라우저가 mixed content로 막는다. 인증서가 있으면 HTTPS로,
// 없으면 평범한 HTTP로 동작한다.
const httpsOptions =
  existsSync(keyPath) && existsSync(certPath)
    ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
    : undefined;

const server = httpsOptions ? createHttpsServer(httpsOptions, app) : createHttpServer(app);

server.listen(env.port, () => {
  console.log(`PocketQ API listening on port ${env.port} (${httpsOptions ? "https" : "http"})`);
});
