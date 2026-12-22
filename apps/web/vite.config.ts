import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

/**
 * 멀티 페이지 진입점. `home.html`은 랜딩(`/home.html`)으로, 앱(`index.html`)과 번들을 나눈다.
 * 테스트(`src/app/landing/viteConfig.test.ts`)가 이 값을 그대로 검증한다.
 */
export const BUILD_INPUT = {
  main: fileURLToPath(new URL("./index.html", import.meta.url)),
  home: fileURLToPath(new URL("./home.html", import.meta.url)),
};

/**
 * SW가 건드리지 않는 정적 HTML 문서. 랜딩(`home.html`)과, 오너가 `public/`에 올리는 법적 고지 페이지(Round 2 F).
 * NOTICE-1(2026-12): 약관·처리방침 보관본(`-v{버전}`)·개정본 초안·비교 페이지(`-v{버전}-changes`)를 더했다.
 * precache에서 빼서 배포 뒤에도 항상 네트워크에서 새로 받는다.
 */
export const STATIC_HTML_PAGES = [
  "home.html",
  "privacy.html",
  "terms.html",
  "terms-v1.1.html",
  "terms-v1.2.html",
  "terms-v1.2-changes.html",
  "credit-policy.html",
  "privacy-v1.0.html",
  "privacy-v1.1.html",
  "privacy-v1.1-changes.html",
] as const;

/**
 * SW의 SPA 내비게이션 fallback(`index.html`)이 정적 문서를 가로채지 않게 한다. workbox는 pathname+search로
 * 비교하므로 `/home.html?ref=kakao` 같은 쿼리·해시도 막아야 한다(Stage QA M-QA-1). 약관·처리방침은 버전 사본
 * (`/terms-v1.1.html`)과 비교 페이지(`/terms-v1.2-changes.html`)도 막는다(NOTICE-1).
 */
export const NAVIGATE_FALLBACK_DENYLIST = [/^\/(?:home|(?:privacy|terms)(?:-v\d+\.\d+(?:-changes)?)?)\.html(?:[?#]|$)/];

/**
 * SW workbox 옵션. 테스트(`src/app/landing/viteConfig.test.ts`)가 VitePWA에 실제로 넘어가는 값을 검증한다.
 * - D-7: JSXGraph 청크(약 0.7MB)는 precache하지 않고, 처음 그림을 볼 때 받아 런타임 캐시(CacheFirst)에 둔다 —
 *   그림을 보지 않는 사용자의 설치·업데이트 비용을 늘리지 않기 위해서다. 해시가 바뀌면 새 URL이라 오래된 항목은
 *   개수 상한으로 정리된다.
 * - 정적 HTML(`STATIC_HTML_PAGES`)은 precache하지 않는다 — 배포 뒤에도 항상 네트워크에서 새로 받는다(Stage QA L-QA-3).
 */
export function buildWorkboxOptions(figuresEnabled: boolean) {
  return {
    globIgnores: ["**/node_modules/**/*", "**/jsxgraph-*.js", ...STATIC_HTML_PAGES],
    navigateFallbackDenylist: NAVIGATE_FALLBACK_DENYLIST,
    // 재작업 1(QA L-D): 도형 기능 off 빌드에는 JSXGraph 청크가 없으므로 런타임 라우트도 넣지 않는다(sw.js 동일 유지).
    runtimeCaching: figuresEnabled
      ? [
          {
            urlPattern: /\/assets\/jsxgraph-[^/]+\.js$/,
            handler: "CacheFirst" as const,
            options: { cacheName: "jsxgraph", expiration: { maxEntries: 4 } },
          },
        ]
      : [],
  };
}

const certDir = fileURLToPath(new URL("./.cert", import.meta.url));
const keyPath = `${certDir}/key.pem`;
const certPath = `${certDir}/cert.pem`;
// iPad 등 LAN 기기에서 카메라(getUserMedia)를 테스트하려면 HTTPS가 필요하다(HTTP+IP는 non-secure
// context로 취급되어 getUserMedia가 비활성화된다). `mkcert`로 apps/web/.cert에 로컬 인증서를
// 발급해두면 자동으로 사용하고, 없으면 평범한 HTTP로 동작한다.
const httpsOptions =
  existsSync(keyPath) && existsSync(certPath)
    ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
    : undefined;

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // 빌드 플래그(Stage 4). `.env*`와 실행 환경변수를 Vite와 같은 규칙으로 읽는다.
  const figuresEnabled = loadEnv(mode, process.cwd(), "VITE_")["VITE_FIGURES_ENABLED"] === "true";
  return {
    // host: true로 0.0.0.0에 바인딩해야 iPad 등 LAN 기기가 접속할 수 있다(기본값은 localhost만 허용).
    server: { host: true, https: httpsOptions },
    // Stage 4 D-7: JSXGraph(도형 렌더러가 지연 로딩)를 이름이 고정된 별도 청크(`assets/jsxgraph-[hash].js`)로 분리한다.
    // Rolldown에서 `manualChunks`는 deprecated라 같은 역할의 `codeSplitting.groups`를 쓴다. 도형 기능 off 빌드에서는
    // 이 모듈을 import하는 코드가 없어 청크가 생기지 않는다.
    build: {
      rolldownOptions: {
        input: BUILD_INPUT,
        output: {
          codeSplitting: {
            groups: [{ name: "jsxgraph", test: /node_modules[\\/](?:\.pnpm[\\/])?jsxgraph/ }],
          },
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: "autoUpdate",
        workbox: buildWorkboxOptions(figuresEnabled),
        manifest: {
          name: "수풀잉",
          short_name: "수풀잉",
          display: "standalone",
          orientation: "landscape",
          start_url: "/",
          icons: [
            { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
            {
              src: "/icons/icon-maskable-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
            },
          ],
        },
      }),
    ],
  };
});
