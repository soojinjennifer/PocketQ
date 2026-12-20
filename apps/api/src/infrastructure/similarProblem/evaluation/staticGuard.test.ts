import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const EVALUATION_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIR = path.resolve(EVALUATION_DIR, "../cli");
const SP2_CLI_FILES = ["evalCliShared.ts", "eval-draft.ts", "eval-validate.ts", "baseline.ts", "score.ts", "label-html.ts", "label-import.ts", "eval-augment.ts"];

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

function listNonTsFiles(dir: string, base: string = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listNonTsFiles(full, base);
    return entry.isFile() && !entry.name.endsWith(".ts") ? [path.relative(base, full).split(path.sep).join("/")] : [];
  });
}

const FORBIDDEN_IMPORT =
  /(?:from|import)\s*\(?\s*["'][^"']*(?:infrastructure\/ai|\/ai\/|\.\.\/ai["']|openai|supabase|Repository)[^"']*["']/i;
const FORBIDDEN_NONDETERMINISM = /Math\.random|Date\.now|new Date\(/;

describe("SP-2 정적 가드", () => {
  const sources = [...listSources(EVALUATION_DIR), ...SP2_CLI_FILES.map((name) => path.join(CLI_DIR, name))];

  it("대상 파일 목록", () => {
    expect(sources.length).toBeGreaterThanOrEqual(16);
    for (const file of sources) expect(readFileSync(file, "utf-8").length).toBeGreaterThan(0);
  });

  it("가드 정규식 자체 점검", () => {
    for (const sample of [
      'import { x } from "../../ai/adapter";',
      'import OpenAI from "openai";',
      'import { createClient } from "@supabase/supabase-js";',
      'import { r } from "../curriculum/curriculumRepository";',
    ]) {
      expect(FORBIDDEN_IMPORT.test(sample)).toBe(true);
    }
    for (const sample of ["Math.random()", "Date.now()", "new Date()"]) expect(FORBIDDEN_NONDETERMINISM.test(sample)).toBe(true);
    expect(FORBIDDEN_NONDETERMINISM.test("performance.now()")).toBe(false);
  });

  it("외부 AI/DB 모듈 import와 Math.random/시각 사용이 없다(소요 시간은 performance.now()만)", () => {
    for (const file of sources) {
      const content = readFileSync(file, "utf-8");
      expect({ file, importHit: FORBIDDEN_IMPORT.test(content), nondeterminism: FORBIDDEN_NONDETERMINISM.test(content) }).toEqual({
        file,
        importHit: false,
        nondeterminism: false,
      });
    }
  });
});

const CLIENT_JS_PATH = path.join(EVALUATION_DIR, "labelingPage", "labelingPage.client.js");
const NOW_ISO_LINE = "function nowIsoString() { return new Date().toISOString(); }";
const FORBIDDEN_CLIENT_NONDETERMINISM = /Math\.random|Date\.now/;
const FORBIDDEN_BROWSER_SINKS =
  /\binnerHTML\b|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|setAttribute\(\s*["']on|\.src\s*=/;

describe("SP-2.1 브라우저 페이지 런타임 가드", () => {
  it("evaluation/ 아래 비-TS 파일은 라벨링 페이지 JS/CSS 두 개뿐", () => {
    expect(listNonTsFiles(EVALUATION_DIR).sort()).toEqual(["labelingPage/labelingPage.client.js", "labelingPage/labelingPage.css"]);
  });

  it("가드 정규식 자체 점검", () => {
    for (const sample of [
      "el.innerHTML = x",
      "el.outerHTML",
      "el.insertAdjacentHTML('beforeend', x)",
      "document.write(x)",
      "eval (code)",
      "new Function('x')",
      "fetch(url)",
      "new XMLHttpRequest()",
      "new WebSocket(u)",
      "navigator.sendBeacon(u)",
      "import('./x.js')",
      "el.setAttribute( 'onclick', x)",
      'el.setAttribute("onerror", x)',
      "img.src = u",
    ]) {
      expect({ sample, hit: FORBIDDEN_BROWSER_SINKS.test(sample) }).toEqual({ sample, hit: true });
    }
    for (const sample of ["el.textContent = x", "retrieval(x)", "prefetch (x)", 'el.setAttribute("aria-pressed", "true")', "el.srcset"]) {
      expect({ sample, hit: FORBIDDEN_BROWSER_SINKS.test(sample) }).toEqual({ sample, hit: false });
    }
    expect(FORBIDDEN_CLIENT_NONDETERMINISM.test("Date.now()")).toBe(true);
    expect(FORBIDDEN_CLIENT_NONDETERMINISM.test("Math.random()")).toBe(true);
    expect(`x\n${NOW_ISO_LINE}\n`.match(/new Date\(/g)).toHaveLength(1);
  });

  it("클라이언트 JS: 외부 AI/DB import 없음, 난수·Date.now 없음, new Date(는 nowIsoString 한 곳, 위험 싱크 없음", () => {
    const content = readFileSync(CLIENT_JS_PATH, "utf-8");
    expect(FORBIDDEN_IMPORT.test(content)).toBe(false);
    expect(FORBIDDEN_CLIENT_NONDETERMINISM.test(content)).toBe(false);
    expect(content.match(/new Date\(/g)).toHaveLength(1);
    expect(content).toContain(NOW_ISO_LINE);
    expect(content.match(FORBIDDEN_BROWSER_SINKS)).toBeNull();
  });
});
