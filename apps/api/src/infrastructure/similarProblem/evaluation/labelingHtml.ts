import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { LabelingPageData } from "./labelingPageData";

/**
 * SP-2.1 라벨링 HTML 생성(자체 완결 단일 파일). 페이지 JS/CSS는 `labelingPage/` 아래 실제 파일을 그대로 인라인한다.
 *
 * 보안:
 * - 문항 데이터는 `<script type="application/json">` 안에 `escapeJsonForHtmlScript`로 넣는다(`<`, `>`, `&`, U+2028/9 이스케이프).
 * - 템플릿의 동적 값은 이스케이프된 JSON과 CSP 해시뿐이다(제목·버전 표시는 페이지 JS가 textContent로 넣는다).
 * - CSP: 인라인 스크립트는 클라이언트 JS의 sha256 해시만 허용, 외부 자원은 KaTeX(jsDelivr, 버전 고정 + SRI)만 허용.
 *
 * 이 모듈의 `loadLabelingPageAssets`만 파일을 읽는다(평가 모듈 중 유일한 fs 예외). similar CLI는 tsx 전용이라
 * dist에 자산을 복사하지 않는다.
 */
export const KATEX_VERSION = "0.18.4";
const KATEX_BASE = `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist`;

/** SRI는 로컬 `node_modules/.pnpm/katex@0.18.4/.../dist/` 파일로 계산했다(테스트가 로컬 파일과 대조). */
export const KATEX_ASSETS = {
  css: {
    url: `${KATEX_BASE}/katex.min.css`,
    integrity: "sha384-u1zONI5gPXUx0UKI62c75/zww972y0v2rSK5ZYlVdS6xEuWDeZWUI66v6t1gvlXJ",
    localPath: "katex.min.css",
  },
  js: {
    url: `${KATEX_BASE}/katex.min.js`,
    integrity: "sha384-ykMNcWQhhTUb0YV9SPpPUFURHZ+tWmubkakGBP+OgNK/UXdO2gtzglWx0Rj9hnO3",
    localPath: "katex.min.js",
  },
  autoRender: {
    url: `${KATEX_BASE}/contrib/auto-render.min.js`,
    integrity: "sha384-bjyGPfbij8/NDKJhSGZNP/khQVgtHUE5exjm4Ydllo42FwIgYsdLO2lXGmRBf5Mz",
    localPath: "contrib/auto-render.min.js",
  },
} as const;

export const LABELING_PAGE_TITLE = "PocketQ 유사 문제 라벨링";

export interface LabelingPageAssets {
  clientJs: string;
  css: string;
}

export function loadLabelingPageAssets(): LabelingPageAssets {
  return {
    clientJs: readFileSync(new URL("./labelingPage/labelingPage.client.js", import.meta.url), "utf-8"),
    css: readFileSync(new URL("./labelingPage/labelingPage.css", import.meta.url), "utf-8"),
  };
}

/** HTML `<script>` 안에 넣어도 태그·주석·줄 구분자로 깨지지 않는 JSON(들여쓰기 없음). */
export function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function inlineScriptHash(source: string): string {
  return `sha256-${createHash("sha256").update(source, "utf8").digest("base64")}`;
}

export function buildContentSecurityPolicy(clientJs: string): string {
  return [
    "default-src 'none'",
    `script-src '${inlineScriptHash(clientJs)}' https://cdn.jsdelivr.net`,
    "style-src 'unsafe-inline' https://cdn.jsdelivr.net",
    "font-src https://cdn.jsdelivr.net",
    "img-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** 인라인 자산이 스크립트/스타일 블록을 깨뜨릴 수 있는 문자열을 담고 있으면 거부한다. */
function assertInlineSafe(source: string, closingTag: string, label: string): void {
  const lower = source.toLowerCase();
  if (lower.includes(`</${closingTag}`) || lower.includes("<!--") || lower.includes(`<${closingTag}`)) {
    throw new Error(`${label}에 인라인할 수 없는 문자열이 있습니다.`);
  }
}

export function renderLabelingHtml(data: LabelingPageData, assets: LabelingPageAssets): string {
  assertInlineSafe(assets.clientJs, "script", "labelingPage.client.js");
  assertInlineSafe(assets.css, "style", "labelingPage.css");
  const lines = [
    "<!doctype html>",
    '<html lang="ko">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${buildContentSecurityPolicy(assets.clientJs)}">`,
    `<title>${LABELING_PAGE_TITLE}</title>`,
    `<link rel="stylesheet" href="${KATEX_ASSETS.css.url}" integrity="${KATEX_ASSETS.css.integrity}" crossorigin="anonymous">`,
    `<style>\n${assets.css}</style>`,
    `<script defer src="${KATEX_ASSETS.js.url}" integrity="${KATEX_ASSETS.js.integrity}" crossorigin="anonymous"></script>`,
    `<script defer src="${KATEX_ASSETS.autoRender.url}" integrity="${KATEX_ASSETS.autoRender.integrity}" crossorigin="anonymous"></script>`,
    "</head>",
    "<body>",
    '<header class="page-header">',
    `<h1>${LABELING_PAGE_TITLE}</h1>`,
    '<p class="meta" id="eval-set-version"></p>',
    "<noscript><p>이 페이지는 JavaScript가 필요합니다.</p></noscript>",
    '<details class="guide" open>',
    "<summary>라벨 기준</summary>",
    '<div id="guide-body"></div>',
    "</details>",
    '<p class="shortcuts">단축키: <kbd>2</kbd>/<kbd>1</kbd>/<kbd>0</kbd> 라벨 후 다음 후보 · <kbd>x</kbd> 지우기 · ' +
      "<kbd>↓</kbd>/<kbd>j</kbd>·<kbd>↑</kbd>/<kbd>k</kbd> 후보 이동 · <kbd>→</kbd>/<kbd>n</kbd>·<kbd>←</kbd>/<kbd>p</kbd> 쿼리 이동 · " +
      "<kbd>u</kbd> 첫 미완료</p>",
    '<p class="notice" id="storage-notice" role="status" hidden></p>',
    '<p class="notice" id="math-notice" role="status" hidden></p>',
    "</header>",
    '<div class="toolbar">',
    '<label>라벨러 <input type="text" id="labeler" autocomplete="off" maxlength="100"></label>',
    '<span class="progress" id="progress"></span>',
    '<button type="button" id="prev-query">이전</button>',
    '<button type="button" id="next-query">다음</button>',
    '<button type="button" id="first-unfinished">첫 미완료로 이동</button>',
    '<button type="button" id="export-labels">라벨 내보내기</button>',
    '<button type="button" id="import-labels">라벨 가져오기</button>',
    '<input type="file" id="import-file" accept=".json,application/json" hidden>',
    "</div>",
    "<main>",
    '<p class="status" id="status" role="status" aria-live="polite"></p>',
    '<div id="query-view"></div>',
    "</main>",
    `<script type="application/json" id="labeling-data">${escapeJsonForHtmlScript(data)}</script>`,
    `<script>${assets.clientJs}</script>`,
    "</body>",
    "</html>",
  ];
  return `${lines.join("\n")}\n`;
}
