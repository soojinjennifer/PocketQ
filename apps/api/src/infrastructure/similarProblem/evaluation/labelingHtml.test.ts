import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LABELING_FIXTURE_CORPUS } from "../../../test-support/syntheticNormalizedItem";
import { parseNormalizedJsonl } from "./corpus";
import { generateEvalDraft } from "./evalDraft";
import {
  KATEX_ASSETS,
  KATEX_VERSION,
  LABELING_PAGE_TITLE,
  buildContentSecurityPolicy,
  escapeJsonForHtmlScript,
  inlineScriptHash,
  loadLabelingPageAssets,
  renderLabelingHtml,
} from "./labelingHtml";
import { buildLabelingPageData, type LabelingPageData } from "./labelingPageData";

const EVALUATION_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_KATEX_DIST = path.resolve(EVALUATION_DIR, "../../../../../../node_modules/.pnpm/katex@0.18.4/node_modules/katex/dist");
const HOSTILE_VERSION = "</script><b>v";

const corpus = parseNormalizedJsonl(readFileSync(LABELING_FIXTURE_CORPUS, "utf-8"));
const draft = generateEvalDraft(corpus, { seed: "qa1", size: 10, poolSize: 4, excludeFlags: [], evalSetVersion: HOSTILE_VERSION }).evalSet;
const data = buildLabelingPageData(draft, corpus, "qa1");
const assets = loadLabelingPageAssets();
const html = renderLabelingHtml(data, assets);

function countMatches(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

function extractDataJson(page: string): string {
  const match = /<script type="application\/json" id="labeling-data">([\s\S]*?)<\/script>/.exec(page);
  return match?.[1] ?? "";
}

function extractInlineScript(page: string): string {
  const match = /<script>([\s\S]*)<\/script>\n<\/body>/.exec(page);
  return match?.[1] ?? "";
}

describe("escapeJsonForHtmlScript", () => {
  it("<, >, &, U+2028/9를 이스케이프하고 JSON.parse로 원본 복원", () => {
    const value = { text: "</script><!-- & \u2028 \u2029 >", nested: ["<b>", 1, null] };
    const escaped = escapeJsonForHtmlScript(value);
    expect(escaped).not.toMatch(/[<>&\u2028\u2029]/);
    expect(escaped).not.toContain("\n");
    expect(JSON.parse(escaped)).toEqual(value);
  });
});

describe("적대 합성 코퍼스", () => {
  it("코퍼스 줄 오류 0, 적대 텍스트 포함", () => {
    expect(corpus.errors).toEqual([]);
    expect(corpus.items).toHaveLength(10);
    const texts = corpus.items.map((item) => [item.problemText, item.answerText, item.solutionText].join("\n")).join("\n");
    for (const hostile of ["</script><img src=x onerror=alert(1)>", "<!--<script>", "\u2028", "\u2029", "&amp;", "$\\href{javascript:alert(1)}{x}$"]) {
      expect(texts).toContain(hostile);
    }
  });
});

describe("renderLabelingHtml", () => {
  it("적대 텍스트가 스크립트 블록을 깨뜨리지 않는다", () => {
    expect(countMatches(html, /<script/gi)).toBe(4);
    expect(countMatches(html, /<\/script/gi)).toBe(4);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toContain("<b>v");
    expect(html).not.toContain("<!--<script");
    expect(html).not.toMatch(/[\u2028\u2029]/);
    const parsed: unknown = JSON.parse(extractDataJson(html));
    expect(parsed).toEqual(data);
    const parsedData = parsed as LabelingPageData;
    expect(parsedData.evalSetVersion).toBe(HOSTILE_VERSION);
    expect(parsedData.items.some((item) => item.problemText?.includes("</script><img src=x onerror=alert(1)>"))).toBe(true);
  });

  it("구조: doctype·lang·charset·CSP·정적 제목·KaTeX(버전 고정·SRI·crossorigin)·JSON·클라이언트 스크립트", () => {
    expect(html.startsWith('<!doctype html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n')).toBe(true);
    expect(html).toContain(`<title>${LABELING_PAGE_TITLE}</title>`);
    expect(KATEX_VERSION).toBe("0.18.4");
    for (const asset of [KATEX_ASSETS.css, KATEX_ASSETS.js, KATEX_ASSETS.autoRender]) {
      expect(asset.url.startsWith("https://cdn.jsdelivr.net/npm/katex@0.18.4/dist/")).toBe(true);
      expect(asset.integrity).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
    }
    expect(html).toContain(
      `<link rel="stylesheet" href="${KATEX_ASSETS.css.url}" integrity="${KATEX_ASSETS.css.integrity}" crossorigin="anonymous">`,
    );
    expect(html).toContain(`<script defer src="${KATEX_ASSETS.js.url}" integrity="${KATEX_ASSETS.js.integrity}" crossorigin="anonymous"></script>`);
    expect(html).toContain(
      `<script defer src="${KATEX_ASSETS.autoRender.url}" integrity="${KATEX_ASSETS.autoRender.integrity}" crossorigin="anonymous"></script>`,
    );
    expect(html.indexOf('id="labeling-data"')).toBeLessThan(html.lastIndexOf("<script>"));
    expect(html.endsWith("</body>\n</html>\n")).toBe(true);
  });

  it("CSP 해시 = 실제 인라인 스크립트의 sha256", () => {
    const inline = extractInlineScript(html);
    expect(inline).toBe(assets.clientJs);
    const hash = `sha256-${createHash("sha256").update(inline, "utf8").digest("base64")}`;
    expect(inlineScriptHash(assets.clientJs)).toBe(hash);
    const csp = buildContentSecurityPolicy(assets.clientJs);
    expect(csp).toBe(
      `default-src 'none'; script-src '${hash}' https://cdn.jsdelivr.net; style-src 'unsafe-inline' https://cdn.jsdelivr.net; ` +
        "font-src https://cdn.jsdelivr.net; img-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
    );
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${csp}">`);
  });

  it.skipIf(!existsSync(LOCAL_KATEX_DIST))("KaTeX SRI 상수가 로컬 katex@0.18.4 파일과 일치", () => {
    for (const asset of [KATEX_ASSETS.css, KATEX_ASSETS.js, KATEX_ASSETS.autoRender]) {
      const digest = createHash("sha384").update(readFileSync(path.join(LOCAL_KATEX_DIST, asset.localPath))).digest("base64");
      expect(asset.integrity).toBe(`sha384-${digest}`);
    }
  });

  it("reason·오답 선지 없음, 동적 값은 JSON 줄뿐, 바이트 동일", () => {
    expect(html).not.toMatch(/SAME_STANDARD_CODE|SAME_AREA_KEY|CROSS_AREA_DISTRACTOR|"reason"|wrongChoice/);
    expect(renderLabelingHtml(data, assets)).toBe(html);
    const other = renderLabelingHtml({ ...data, evalSetVersion: "other-version", queries: [], items: [] }, assets);
    const left = html.split("\n");
    const right = other.split("\n");
    expect(right).toHaveLength(left.length);
    const differing = left.flatMap((line, index) => (line === right[index] ? [] : [index]));
    expect(differing).toHaveLength(1);
    expect(left[differing[0] ?? -1]?.startsWith('<script type="application/json" id="labeling-data">')).toBe(true);
  });

  it("인라인 자산이 블록을 깨뜨릴 수 있으면 거부", () => {
    expect(() => renderLabelingHtml(data, { ...assets, clientJs: 'const a = "</script>";' })).toThrow();
    expect(() => renderLabelingHtml(data, { ...assets, clientJs: "// <!-- x" })).toThrow();
    expect(() => renderLabelingHtml(data, { ...assets, css: "a::after { content: '</style>'; }" })).toThrow();
  });
});
