"use strict";
/*
 * SP-2.1 라벨링 페이지 수동 QA(Playwright, 게이트 밖). 새 npm 의존성 없이 사전 설치된 Playwright를 NODE_PATH로 쓴다.
 *
 *   NODE_PATH=/opt/node-tools/node_modules node apps/api/scripts/qaLabelingPage.cjs <저장소 밖 절대경로 디렉터리>
 *
 * 합성 적대 코퍼스(__fixtures__/labeling-synthetic)만 쓰며, 산출물(초안·HTML·내보낸 라벨·런·점수)은 인자로 받은
 * 저장소 밖 디렉터리에만 쓴다. 시나리오 A~I 결과를 표준 출력에 PASS/FAIL/NOT VERIFIED로 요약하고, 실패가 있으면 종료 코드 1.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const API_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(API_DIR, "..", "..");
const TSX = path.join(API_DIR, "node_modules", ".bin", "tsx");
const CLI_DIR = path.join(API_DIR, "src", "infrastructure", "similarProblem", "cli");
const FIXTURE_CORPUS = path.join(API_DIR, "src", "infrastructure", "similarProblem", "__fixtures__", "labeling-synthetic", "corpus.jsonl");
const CDN_PATTERN = "**/cdn.jsdelivr.net/**";
const LOCAL_KATEX_DIST = path.join(REPO_ROOT, "node_modules", ".pnpm", "katex@0.18.4", "node_modules", "katex", "dist");
const HOSTILE_STRINGS = ["</script><img src=x onerror=alert(1)>", "<!--<script>", "</script><b>v"];

const outDir = process.argv[2];
if (outDir === undefined || !path.isAbsolute(outDir)) {
  console.error("사용법: node apps/api/scripts/qaLabelingPage.cjs <저장소 밖 절대경로 디렉터리>");
  process.exit(1);
}
const relativeToRepo = path.relative(REPO_ROOT, path.resolve(outDir));
if (!relativeToRepo.startsWith("..") && !path.isAbsolute(relativeToRepo)) {
  console.error("산출물 디렉터리는 저장소 밖이어야 합니다.");
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

const results = [];
function record(id, status, detail) {
  results.push({ id, status, detail });
  console.log(`[${status}] ${id}: ${detail}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function runCli(script, args) {
  const result = spawnSync(TSX, [path.join(CLI_DIR, script), ...args], { cwd: API_DIR, encoding: "utf-8" });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function readPageData(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf-8");
  const match = /<script type="application\/json" id="labeling-data">([\s\S]*?)<\/script>/.exec(html);
  return JSON.parse(match ? match[1] : "null");
}

/** 페이지 오류 수집기. CDN 차단·실패로 생긴 리소스 로드 오류만 예외로 둔다. */
function watchPage(page, label, expectations) {
  const problems = [];
  const allowedDialogs = expectations.allowedDialogs;
  page.on("pageerror", (error) => problems.push(`${label} pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location().url || "";
    const text = message.text();
    const cdnResource = location.includes("cdn.jsdelivr.net") || /cdn\.jsdelivr\.net/.test(text);
    const resourceFailure = /Failed to load resource|net::ERR_/.test(text);
    if (cdnResource || (resourceFailure && expectations.cdnMayFail)) return;
    problems.push(`${label} console.error: ${text}`);
  });
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "confirm" && allowedDialogs.confirm > 0) {
      allowedDialogs.confirm -= 1;
      await dialog.accept();
      return;
    }
    problems.push(`${label} unexpected dialog: ${dialog.type()}`);
    await dialog.dismiss();
  });
  return problems;
}

async function newPage(browser, label, options) {
  const context = await browser.newContext({ acceptDownloads: true });
  if (options.blockCdn) await context.route(CDN_PATTERN, (route) => route.abort());
  if (options.initScript) await context.addInitScript(options.initScript);
  const page = await context.newPage();
  const problems = watchPage(page, label, { allowedDialogs: { confirm: options.confirms || 0 }, cdnMayFail: true });
  return { context, page, problems };
}

async function progressText(page) {
  return (await page.locator("#progress").textContent()) || "";
}
async function counterText(page) {
  return (await page.locator("#query-counter").textContent()) || "";
}
async function blurInputs(page) {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active && typeof active.blur === "function") active.blur();
  });
}

async function exportVia(page, target) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#export-labels")]);
  await download.saveAs(target);
  return { name: download.suggestedFilename(), json: JSON.parse(fs.readFileSync(target, "utf-8")) };
}

async function importVia(page, file) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#import-labels")]);
  await chooser.setFiles(file);
  await page.waitForFunction(() => /가져옴|가져오기/.test(document.getElementById("status").textContent || ""));
}

async function main() {
  const draftPath = path.join(outDir, "draft-qa1.json");
  const htmlPath = path.join(outDir, "labeling-qa1.html");
  const pageUrl = `file://${htmlPath}`;
  const exportB = path.join(outDir, "export-B.json");

  // A. 초안 + HTML 생성
  const draft = runCli("eval-draft.ts", ["--corpus", FIXTURE_CORPUS, "--out", draftPath, "--seed", "qa1", "--size", "3", "--pool-size", "4"]);
  const html = runCli("label-html.ts", ["--eval-set", draftPath, "--corpus", FIXTURE_CORPUS, "--out", htmlPath]);
  assert(draft.status === 0, `eval-draft exit ${draft.status}`);
  assert(html.status === 0, `label-html exit ${html.status}`);
  const data = readPageData(htmlPath);
  assert(data.queries.length === 3, "쿼리 3개가 아님");
  const pools = data.queries.map((query) => query.candidateItemIds.length);
  assert(pools.every((size) => size >= 2), `후보 풀 크기 ${pools.join(",")}`);
  const statLine = html.stdout.split("\n").find((line) => line.startsWith("queries=")) || "";
  record("A", "PASS", `eval-draft/label-html exit 0, ${statLine}`);

  const browser = await chromium.launch(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {});
  try {
    // B. 키보드로 쿼리1 전부 → 진행 1/3 → 다음 → 쿼리2 마우스 일부 → 내보내기
    const b = await newPage(browser, "B", {});
    await b.page.goto(pageUrl);
    await b.page.waitForSelector("#query-counter");
    assert((await b.page.title()).includes(data.evalSetVersion), "document.title에 evalSetVersion 없음");
    await b.page.fill("#labeler", "qa-owner");
    await blurInputs(b.page);
    const keys = ["2", "1", "0", "2", "1", "0"];
    for (let i = 0; i < pools[0]; i += 1) await b.page.keyboard.press(keys[i]);
    assert((await progressText(b.page)).startsWith("완료 쿼리 1 / 3"), `진행률: ${await progressText(b.page)}`);
    assert((await counterText(b.page)).startsWith("쿼리 1 / 3"), "마지막 후보 라벨 후 쿼리가 자동 이동함");
    const pressed = await b.page.locator('.candidate button[aria-pressed="true"]').count();
    assert(pressed === pools[0], `aria-pressed ${pressed}`);
    await b.page.click("#next-query");
    assert((await counterText(b.page)).startsWith("쿼리 2 / 3"), "다음 쿼리로 이동 안 됨");
    await b.page.locator(".candidate").nth(0).locator("button.relevance").first().click();
    assert((await counterText(b.page)).includes("이 쿼리 1 / "), `쿼리2 진행: ${await counterText(b.page)}`);
    const progressB = await progressText(b.page);
    const exported = await exportVia(b.page, exportB);
    const entries = exported.json.entries;
    const sorted = [...entries].sort((x, y) => (x.queryId < y.queryId ? -1 : x.queryId > y.queryId ? 1 : x.itemId < y.itemId ? -1 : x.itemId > y.itemId ? 1 : 0));
    assert(exported.json.schemaVersion === "sp2-labels-v1", "schemaVersion");
    assert(exported.json.evalSetVersion === data.evalSetVersion, "evalSetVersion");
    assert(exported.json.labeler === "qa-owner", "labeler");
    assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(exported.json.exportedAt), "exportedAt");
    assert(entries.length === pools[0] + 1, `entries ${entries.length}`);
    assert(JSON.stringify(sorted) === JSON.stringify(entries), "entries 정렬");
    assert(/^sp2-labels-[A-Za-z0-9_.-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/.test(exported.name), `파일명 ${exported.name}`);
    assert(b.problems.length === 0, b.problems.join("; "));
    record("B", "PASS", `키보드 ${pools[0]}개 + 마우스 1개, ${progressB}, 내보내기 entries=${entries.length}`);

    // C. 새로고침 복원
    await b.page.reload();
    await b.page.waitForSelector("#query-counter");
    assert((await progressText(b.page)) === progressB, `복원 진행률 ${await progressText(b.page)}`);
    assert((await b.page.inputValue("#labeler")) === "qa-owner", "라벨러 복원 안 됨");
    assert((await counterText(b.page)).startsWith("쿼리 2 / 3"), "현재 쿼리 복원 안 됨");
    assert((await b.page.locator('.candidate button[aria-pressed="true"]').count()) === 1, "쿼리2 라벨 복원 안 됨");
    assert(b.problems.length === 0, b.problems.join("; "));
    record("C", "PASS", `새로고침 후 진행률·라벨러·현재 쿼리 복원 (${progressB})`);
    await b.context.close();

    // D. 새 컨텍스트에서 가져오기 → 진행 동일 → 첫 미완료 = 쿼리2, 라벨이 있을 때 다시 가져오면 확인창 후 대체
    const d = await newPage(browser, "D", { confirms: 1 });
    await d.page.goto(pageUrl);
    await d.page.waitForSelector("#query-counter");
    assert((await progressText(d.page)).startsWith("완료 쿼리 0 / 3"), "새 컨텍스트가 비어 있지 않음");
    await importVia(d.page, exportB);
    const statusD = (await d.page.locator("#status").textContent()) || "";
    assert(statusD === `가져옴 ${pools[0] + 1}, 버림 0`, `상태 ${statusD}`);
    assert((await progressText(d.page)) === progressB, `가져온 진행률 ${await progressText(d.page)}`);
    assert((await d.page.inputValue("#labeler")) === "qa-owner", "가져온 라벨러");
    await d.page.click("#first-unfinished");
    assert((await counterText(d.page)).startsWith("쿼리 2 / 3"), `첫 미완료 ${await counterText(d.page)}`);
    await importVia(d.page, exportB);
    assert((await progressText(d.page)) === progressB, "재가져오기 후 진행률");
    assert(d.problems.length === 0, d.problems.join("; "));
    record("D", "PASS", `가져옴 ${pools[0] + 1}/버림 0, 진행률 동일, 첫 미완료=쿼리 2, 재가져오기 확인창 accept`);

    // E. 적대 텍스트: img 0개, 텍스트로 표시, alert 없음
    const hostilePresent = HOSTILE_STRINGS.filter((hostile) =>
      data.items.some((item) => [item.problemText, item.answerText, item.solutionText].some((text) => text && text.includes(hostile))),
    );
    const seen = new Set();
    for (let q = 0; q < data.queries.length; q += 1) {
      await d.page.evaluate(() => window.scrollTo(0, 0));
      if (q === 0) {
        await blurInputs(d.page);
        while (!(await counterText(d.page)).startsWith("쿼리 1 /")) await d.page.click("#prev-query");
      } else {
        await d.page.click("#next-query");
      }
      const text = (await d.page.locator("#query-view").textContent()) || "";
      for (const hostile of hostilePresent) if (text.includes(hostile)) seen.add(hostile);
      assert((await d.page.locator("img").count()) === 0, "img 요소가 있음");
      assert((await d.page.locator("#query-view b, #query-view script, #query-view iframe").count()) === 0, "주입된 요소가 있음");
    }
    assert(hostilePresent.length > 0, "페이지에 적대 문자열이 없음(픽스처 확인)");
    assert(seen.size === hostilePresent.length, `텍스트로 보이지 않은 적대 문자열: ${hostilePresent.filter((h) => !seen.has(h)).length}`);
    assert(d.problems.length === 0, d.problems.join("; "));
    record("E", "PASS", `img 0, 적대 문자열 ${seen.size}종 텍스트로 표시, alert/dialog 없음`);
    await d.context.close();

    // F. CDN 차단 → 평문 + 안내, 라벨링·내보내기 정상
    const f = await newPage(browser, "F", { blockCdn: true });
    await f.page.goto(pageUrl, { waitUntil: "load" });
    await f.page.waitForFunction(() => !document.getElementById("math-notice").hidden);
    const notice = (await f.page.locator("#math-notice").textContent()) || "";
    assert(notice === "수식 렌더러를 불러오지 못해 원문 LaTeX로 표시합니다", `안내 ${notice}`);
    assert((await f.page.locator("#query-view .katex").count()) === 0, "KaTeX 출력이 있음");
    const rawText = (await f.page.locator("#query-view").textContent()) || "";
    assert(/\$[^$]+\$|\\\(|\\\[/.test(rawText), "원문 LaTeX가 보이지 않음");
    await f.page.fill("#labeler", "qa-offline");
    await blurInputs(f.page);
    for (let i = 0; i < pools[0]; i += 1) await f.page.keyboard.press("1");
    assert((await progressText(f.page)).startsWith("완료 쿼리 1 / 3"), "CDN 차단 시 라벨링 실패");
    const exportF = await exportVia(f.page, path.join(outDir, "export-F.json"));
    assert(exportF.json.entries.length === pools[0], "CDN 차단 시 내보내기 실패");
    assert(f.problems.length === 0, f.problems.join("; "));
    record("F", "PASS", "CDN 차단: 평문 LaTeX + 안내 표시, 라벨링·내보내기 정상");
    await f.context.close();

    // G. localStorage 예외 → 배너, 정상 동작
    const g = await newPage(browser, "G", {
      initScript: () => {
        const fail = () => {
          throw new DOMException("blocked", "SecurityError");
        };
        Storage.prototype.getItem = fail;
        Storage.prototype.setItem = fail;
      },
    });
    await g.page.goto(pageUrl);
    await g.page.waitForSelector("#query-counter");
    await g.page.fill("#labeler", "qa-nostorage");
    await blurInputs(g.page);
    await g.page.keyboard.press("2");
    const banner = (await g.page.locator("#storage-notice").textContent()) || "";
    assert(!(await g.page.locator("#storage-notice").isHidden()), "배너가 숨겨져 있음");
    assert(banner === "자동 저장 불가 — 내보내기로 저장하세요", `배너 ${banner}`);
    assert((await counterText(g.page)).includes("이 쿼리 1 / "), "저장소 실패 시 라벨링 실패");
    const exportG = await exportVia(g.page, path.join(outDir, "export-G.json"));
    assert(exportG.json.entries.length === 1, "저장소 실패 시 내보내기 실패");
    assert(g.problems.length === 0, g.problems.join("; "));
    record("G", "PASS", "localStorage 예외: 배너 1회, 라벨링·내보내기 정상");
    await g.context.close();

    // I. CDN 정상 시 KaTeX 조판 + SRI 통과(네트워크가 안 되면 NOT VERIFIED)
    const i = await newPage(browser, "I", {});
    const cdnFailures = [];
    i.page.on("requestfailed", (request) => {
      if (request.url().includes("cdn.jsdelivr.net")) cdnFailures.push(request.failure() ? request.failure().errorText : "failed");
    });
    const sriErrors = [];
    i.page.on("console", (message) => {
      if (/integrity|digest/i.test(message.text())) sriErrors.push(message.text());
    });
    await i.page.goto(pageUrl, { waitUntil: "load", timeout: 60000 }).catch(() => undefined);
    await i.page.waitForTimeout(1000);
    const katexCount = await i.page.locator("#query-view .katex").count();
    const noticeHidden = await i.page.locator("#math-notice").isHidden();
    if (katexCount > 0 && noticeHidden && sriErrors.length === 0) {
      record("I", "PASS", `KaTeX 조판 .katex=${katexCount}, SRI 오류 0, 대체 안내 숨김`);
    } else if (sriErrors.length > 0) {
      record("I", "FAIL", `SRI 오류 ${sriErrors.length}건`);
    } else {
      record("I", "NOT VERIFIED", `CDN 접근 불가(요청 실패 ${cdnFailures.length}건: ${[...new Set(cdnFailures)].join(", ")})`);
    }
    await i.context.close();

    // I-local. CDN 응답을 로컬 katex@0.18.4 파일(같은 npm 배포물)로 대체해 SRI·CSP·조판·trust:false를 확인한다.
    //          원격 CDN 접근을 대신하지 않는다(네트워크 요청 없음, 로컬 파일만 응답).
    if (fs.existsSync(LOCAL_KATEX_DIST)) {
      const l = await newPage(browser, "I-local", {});
      const sriOrCsp = [];
      l.page.on("console", (message) => {
        if (/integrity|digest|Content Security Policy/i.test(message.text())) sriOrCsp.push(message.text());
      });
      await l.context.route(CDN_PATTERN, (route) => {
        const url = new URL(route.request().url());
        const prefix = "/npm/katex@0.18.4/dist/";
        const relative = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : null;
        const file = relative === null ? null : path.resolve(LOCAL_KATEX_DIST, relative);
        if (file === null || !file.startsWith(LOCAL_KATEX_DIST + path.sep) || !fs.existsSync(file)) return route.abort();
        const contentType = file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".js")
            ? "application/javascript"
            : file.endsWith(".woff2")
              ? "font/woff2"
              : "application/octet-stream";
        return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { "content-type": contentType, "access-control-allow-origin": "*" } });
      });
      await l.page.goto(pageUrl, { waitUntil: "load" });
      await l.page.waitForTimeout(500);
      let katexTotal = 0;
      let anchors = 0;
      for (let q = 0; q < data.queries.length; q += 1) {
        if (q > 0) await l.page.click("#next-query");
        katexTotal += await l.page.locator("#query-view .katex").count();
        anchors += await l.page.locator("#query-view a").count();
      }
      const noticeHiddenLocal = await l.page.locator("#math-notice").isHidden();
      assert(katexTotal > 0, "로컬 KaTeX로 조판되지 않음");
      assert(noticeHiddenLocal, "조판됐는데 대체 안내가 보임");
      assert(anchors === 0, `\\href가 링크로 렌더됨(${anchors})`);
      assert(sriOrCsp.length === 0 && l.problems.length === 0, [...sriOrCsp, ...l.problems].join("; "));
      await l.page.screenshot({ path: path.join(outDir, "I-local.png"), fullPage: true });
      record("I-local", "PASS", `로컬 katex@0.18.4 응답: SRI·CSP 통과, .katex=${katexTotal}, \\href 링크 0, 콘솔 오류 0`);
      await l.context.close();

      // I-tamper. 변조된 katex.min.js를 응답하면 SRI가 막아 평문 + 안내로 떨어져야 한다.
      const t = await newPage(browser, "I-tamper", {});
      const blocked = [];
      t.page.on("console", (message) => {
        if (/integrity|digest/i.test(message.text())) blocked.push(message.text());
      });
      await t.context.route(CDN_PATTERN, (route) => {
        const url = route.request().url();
        const relative = url.split("/npm/katex@0.18.4/dist/")[1] || "";
        const file = path.resolve(LOCAL_KATEX_DIST, relative);
        if (!file.startsWith(LOCAL_KATEX_DIST + path.sep) || !fs.existsSync(file)) return route.abort();
        let body = fs.readFileSync(file);
        if (relative === "katex.min.js") body = Buffer.concat([body, Buffer.from("\n;")]);
        const contentType = file.endsWith(".css") ? "text/css" : file.endsWith(".js") ? "application/javascript" : "font/woff2";
        return route.fulfill({ status: 200, body, headers: { "content-type": contentType, "access-control-allow-origin": "*" } });
      });
      await t.page.goto(pageUrl, { waitUntil: "load" });
      await t.page.waitForFunction(() => !document.getElementById("math-notice").hidden);
      assert((await t.page.locator("#query-view .katex").count()) === 0, "변조 스크립트가 실행됨");
      assert(blocked.length > 0, "SRI 차단 로그가 없음");
      record("I-tamper", "PASS", `변조된 katex.min.js는 SRI로 차단(콘솔 ${blocked.length}건) → 평문 + 안내`);
      await t.context.close();
    } else {
      record("I-local", "NOT VERIFIED", "로컬 katex@0.18.4 파일 없음");
    }
  } finally {
    await browser.close();
  }

  // H. 내보낸 파일 → label-import(부분 쿼리 건너뜀) → eval-validate 0 errors → baseline → score SCORED
  const labeled = path.join(outDir, "labeled-qa1.json");
  const imported = runCli("label-import.ts", ["--eval-set", draftPath, "--labels", exportB, "--corpus", FIXTURE_CORPUS, "--out", labeled]);
  assert(imported.status === 0, `label-import exit ${imported.status}`);
  assert(imported.stdout.includes("imported=1 overwritten=0 unchanged=0 partial=1 untouched=1 conflict=0"), "label-import 요약");
  const validate = runCli("eval-validate.ts", ["--corpus", FIXTURE_CORPUS, "--eval-set", labeled]);
  assert(validate.status === 0 && validate.stdout.includes("errors=0"), `eval-validate exit ${validate.status}`);
  const run = path.join(outDir, "run-qa1.json");
  const baseline = runCli("baseline.ts", ["--method", "standard-match", "--corpus", FIXTURE_CORPUS, "--eval-set", labeled, "--out", run]);
  assert(baseline.status === 0, `baseline exit ${baseline.status}`);
  const score = runCli("score.ts", ["--corpus", FIXTURE_CORPUS, "--eval-set", labeled, "--run", run, "--out", path.join(outDir, "score-qa1.json")]);
  assert(score.status === 0 && score.stdout.includes("status=SCORED"), `score exit ${score.status}`);
  record("H", "PASS", "label-import imported=1 partial=1 → eval-validate errors=0 → baseline → score status=SCORED");
}

main()
  .catch((error) => {
    record("FATAL", "FAIL", error instanceof Error ? error.message : String(error));
  })
  .finally(() => {
    const failed = results.filter((result) => result.status === "FAIL");
    console.log(`\n요약: ${results.map((result) => `${result.id}=${result.status}`).join(" ")}`);
    process.exitCode = failed.length > 0 ? 1 : 0;
  });
