import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const EVALUATION_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIR = path.resolve(EVALUATION_DIR, "../cli");
const SP2_CLI_FILES = ["evalCliShared.ts", "eval-draft.ts", "eval-validate.ts", "baseline.ts", "score.ts"];

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSources(full);
    return entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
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
