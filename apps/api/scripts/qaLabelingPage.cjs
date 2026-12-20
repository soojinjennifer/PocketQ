"use strict";
/*
 * SP-2.1 라벨링 페이지 수동 QA(Playwright, 게이트 밖). 새 npm 의존성 없이 사전 설치된 Playwright를 NODE_PATH로 쓴다.
 *
 *   NODE_PATH=/opt/node-tools/node_modules node apps/api/scripts/qaLabelingPage.cjs <저장소 밖 절대경로 디렉터리>
 *
 * 합성 적대 코퍼스(__fixtures__/labeling-synthetic)만 쓰며, 산출물(초안·HTML·내보낸 라벨·런·점수)은 인자로 받은
 * 저장소 밖 디렉터리에만 쓴다. 시나리오 A~I 결과를 표준 출력에 PASS/FAIL/NOT VERIFIED로 요약하고, 실패가 있으면 종료 코드 1.
 * SP-2.2 J0~J7: 풀링 보강(eval-augment) 후 옛 페이지 진행이 새 페이지로 이관되는지(file:// 출처, 그리고 가능하면
 * 산출물 디렉터리에서 임시로 띄운 `python3 -m http.server`의 http 출처 — 끝나면 종료)를 확인한다.
 */
const { spawn, spawnSync } = require("node:child_process");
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

  await runPoolingScenarios({ draftPath, htmlPath, labeled, data, pools });
}

const STORAGE_PREFIX = "pocketq.sp2.labeling.v1:";

async function storageValue(page, version) {
  return page.evaluate((key) => window.localStorage.getItem(key), STORAGE_PREFIX + version);
}

async function statusText(page) {
  return (await page.locator("#status").textContent()) || "";
}

/** 산출물 디렉터리를 http로 임시 제공한다(127.0.0.1만). 실패하면 null. */
async function startHttpServer(dir) {
  const port = 18000 + (process.pid % 1000);
  const child = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", dir], { stdio: "ignore" });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (child.exitCode !== null) return null;
    const probe = spawnSync("python3", ["-c", `import urllib.request,sys; urllib.request.urlopen("http://127.0.0.1:${port}/", timeout=1)`], {
      env: { ...process.env, http_proxy: "", HTTP_PROXY: "", no_proxy: "127.0.0.1" },
    });
    if (probe.status === 0) return { child, base: `http://127.0.0.1:${port}` };
  }
  child.kill();
  return null;
}

/** J1~J6: 같은 출처(같은 컨텍스트)에서 옛 페이지 → 새 페이지 이관. suffix는 산출물 파일 이름 구분용. */
async function runContinuity(browser, ctx) {
  const { oldUrl, newUrl, suffix, oldData, newData, oldPool, newPool, idPrefix } = ctx;
  const oldVersion = oldData.evalSetVersion;
  const newVersion = newData.evalSetVersion;
  const id = (name) => `${name}${idPrefix}`;

  // J1. 옛 HTML: 쿼리1 전부(B와 같은 키 순서) + 쿼리2 일부 → 내보내기, 옛 키 값 저장
  const j = await newPage(browser, id("J1"), {});
  await j.page.goto(oldUrl);
  await j.page.waitForSelector("#query-counter");
  await j.page.fill("#labeler", "qa-owner");
  await blurInputs(j.page);
  const keys = ["2", "1", "0", "2", "1", "0"];
  for (let i = 0; i < oldPool; i += 1) await j.page.keyboard.press(keys[i]);
  assert((await progressText(j.page)).startsWith("완료 쿼리 1 / 3"), `J1 진행률 ${await progressText(j.page)}`);
  await j.page.click("#next-query");
  await j.page.locator(".candidate").nth(0).locator("button.relevance").first().click();
  const progressOld = await progressText(j.page);
  const exportOld = await exportVia(j.page, path.join(outDir, `export-J-old${suffix}.json`));
  assert(exportOld.json.evalSetVersion === oldVersion, "J1 내보내기 버전");
  assert(exportOld.json.entries.length === oldPool + 1, `J1 entries ${exportOld.json.entries.length}`);
  const oldKeyValue = await storageValue(j.page, oldVersion);
  assert(oldKeyValue !== null, "J1 옛 키 자동 저장 없음");
  assert((await storageValue(j.page, newVersion)) === null, "J1 시점에 새 키가 이미 있음");
  assert(j.problems.length === 0, j.problems.join("; "));
  record(id("J1"), "PASS", `옛 페이지 쿼리1 ${oldPool}개 + 쿼리2 1개, ${progressOld}, 내보내기 entries=${exportOld.json.entries.length}`);

  // J2. 같은 컨텍스트에서 새 HTML: 이전 버전 자동 저장 이관, 새 후보 미라벨
  await j.page.goto(newUrl);
  await j.page.waitForSelector("#query-counter");
  const statusJ2 = await statusText(j.page);
  assert(statusJ2.includes(`이전 버전(${oldVersion})`), `J2 상태 ${statusJ2}`);
  assert(statusJ2.includes(`라벨 ${oldPool + 1}개(버린 항목 0개)`), `J2 상태 ${statusJ2}`);
  assert((await progressText(j.page)).startsWith("완료 쿼리 0 / 3"), `J2 진행률 ${await progressText(j.page)}`);
  assert((await counterText(j.page)).startsWith("쿼리 2 / 3"), `J2 현재 쿼리 ${await counterText(j.page)}`);
  await j.page.click("#first-unfinished");
  const counterJ2 = await counterText(j.page);
  assert(counterJ2.startsWith("쿼리 1 / 3"), `J2 첫 미완료 ${counterJ2}`);
  assert(counterJ2.includes(`이 쿼리 ${oldPool} / ${newPool}`), `J2 쿼리1 ${counterJ2}`);
  const pressedJ2 = await j.page.locator('.candidate button[aria-pressed="true"]').count();
  assert(pressedJ2 === oldPool, `J2 aria-pressed ${pressedJ2}`);
  assert((await storageValue(j.page, oldVersion)) === oldKeyValue, "J2 옛 키가 바뀜");
  assert((await storageValue(j.page, newVersion)) !== null, "J2 새 키 없음");
  assert(j.problems.length === 0, j.problems.join("; "));
  record(id("J2"), "PASS", `"${statusJ2}" · 완료 0/3 · 쿼리1 ${oldPool}/${newPool} · aria-pressed ${pressedJ2} · 첫 미완료=쿼리1 · 옛 키 불변, 새 키 생성`);

  // J3. 쿼리1의 새 후보만 라벨 → 완료 1/3 → 새 내보내기
  const cards = j.page.locator(".candidate");
  const cardCount = await cards.count();
  for (let i = 0; i < cardCount; i += 1) {
    const card = cards.nth(i);
    if (!(await card.evaluate((element) => element.classList.contains("labeled")))) await card.locator("button.relevance").nth(1).click();
  }
  assert((await progressText(j.page)).startsWith("완료 쿼리 1 / 3"), `J3 진행률 ${await progressText(j.page)}`);
  const exportNew = await exportVia(j.page, path.join(outDir, `export-J-new${suffix}.json`));
  assert(exportNew.json.evalSetVersion === newVersion, "J3 내보내기 버전");
  assert(exportNew.json.entries.length === newPool + 1, `J3 entries ${exportNew.json.entries.length}`);
  assert((await storageValue(j.page, oldVersion)) === oldKeyValue, "J3 옛 키가 바뀜");
  const newKeyValue = await storageValue(j.page, newVersion);
  assert(j.problems.length === 0, j.problems.join("; "));
  record(id("J3"), "PASS", `새 후보 ${newPool - oldPool}개 라벨 → ${await progressText(j.page)}, 내보내기 ${newVersion} entries=${exportNew.json.entries.length}`);

  // J4. 새 컨텍스트 새 HTML에서 옛 파일 가져오기
  const k = await newPage(browser, id("J4"), {});
  await k.page.goto(newUrl);
  await k.page.waitForSelector("#query-counter");
  await importVia(k.page, path.join(outDir, `export-J-old${suffix}.json`));
  const statusJ4 = await statusText(k.page);
  assert(statusJ4 === `가져옴 ${oldPool + 1}, 버림 0 (이전 버전 ${oldVersion} 파일)`, `J4 상태 ${statusJ4}`);
  assert((await progressText(k.page)).startsWith("완료 쿼리 0 / 3"), `J4 진행률 ${await progressText(k.page)}`);
  assert(k.problems.length === 0, k.problems.join("; "));
  record(id("J4"), "PASS", `"${statusJ4}"`);
  await k.context.close();

  // J5. 계보 밖 버전 파일은 거부
  const badFile = path.join(outDir, `export-J-bad${suffix}.json`);
  fs.writeFileSync(badFile, JSON.stringify({ ...exportOld.json, evalSetVersion: `${oldVersion}-outside` }, null, 2));
  const l = await newPage(browser, id("J5"), {});
  await l.page.goto(newUrl);
  await l.page.waitForSelector("#query-counter");
  await importVia(l.page, badFile);
  const statusJ5 = await statusText(l.page);
  assert(statusJ5.startsWith("가져오기 실패"), `J5 상태 ${statusJ5}`);
  assert((await progressText(l.page)).startsWith("완료 쿼리 0 / 3") && (await progressText(l.page)).includes("후보 0 /"), "J5 상태가 바뀜");
  assert(l.problems.length === 0, l.problems.join("; "));
  record(id("J5"), "PASS", `"${statusJ5}"`);
  await l.context.close();

  // J6. 옛 HTML 다시 열기: 옛 진행 그대로, 새 키 영향 없음
  await j.page.goto(oldUrl);
  await j.page.waitForSelector("#query-counter");
  assert((await progressText(j.page)) === progressOld, `J6 진행률 ${await progressText(j.page)}`);
  assert((await counterText(j.page)).startsWith("쿼리 2 / 3"), `J6 현재 쿼리 ${await counterText(j.page)}`);
  assert((await storageValue(j.page, newVersion)) === newKeyValue, "J6 새 키가 바뀜");
  assert((await storageValue(j.page, oldVersion)) === oldKeyValue, "J6 옛 키가 바뀜");
  assert(j.problems.length === 0, j.problems.join("; "));
  record(id("J6"), "PASS", `옛 페이지 진행 그대로(${progressOld}), 새 키 불변`);
  await j.context.close();
  return { exportOld: exportOld.json, exportNew: exportNew.json };
}

async function runPoolingScenarios({ htmlPath, labeled, data, pools }) {
  // J0. B 내보내기 → label-import(쿼리1 완료, H에서 생성) → baseline 2종(depth 100) → eval-augment depth 10 → 새 HTML
  const runStd = path.join(outDir, "run-J-std.json");
  const runLex = path.join(outDir, "run-J-lex.json");
  const pooled = path.join(outDir, "pooled-qa1.p1.json");
  const newHtmlPath = path.join(outDir, "labeling-qa1.p1.html");
  for (const [method, out] of [
    ["standard-match", runStd],
    ["lexical", runLex],
  ]) {
    const baseline = runCli("baseline.ts", ["--method", method, "--corpus", FIXTURE_CORPUS, "--eval-set", labeled, "--out", out, "--depth", "100"]);
    assert(baseline.status === 0, `J0 baseline ${method} exit ${baseline.status}`);
  }
  const augment = runCli("eval-augment.ts", [
    "--eval-set", labeled, "--corpus", FIXTURE_CORPUS, "--runs", `${runStd},${runLex}`, "--out", pooled, "--depth", "10",
    "--report", path.join(outDir, "augment-qa1.p1.report.json"),
  ]);
  assert(augment.status === 0, `J0 eval-augment exit ${augment.status}: ${augment.stdout}${augment.stderr}`);
  const newHtml = runCli("label-html.ts", ["--eval-set", pooled, "--corpus", FIXTURE_CORPUS, "--out", newHtmlPath]);
  assert(newHtml.status === 0, `J0 label-html exit ${newHtml.status}`);
  const newData = readPageData(newHtmlPath);
  const newHtmlText = fs.readFileSync(newHtmlPath, "utf-8");
  assert(!/RETRIEVED_TOP_K|"reason"|standard-match-v1|lexical-tfidf-v1/.test(newHtmlText), "J0 새 HTML에 reason/runId가 있음");
  assert(JSON.stringify(newData.acceptedPreviousVersions) === JSON.stringify([data.evalSetVersion]), "J0 acceptedPreviousVersions");
  const oldPool = pools[0];
  const newPool = newData.queries[0].candidateItemIds.length;
  assert(newPool > oldPool, `J0 쿼리1 풀 ${oldPool} → ${newPool}`);
  const addedLine = augment.stdout.split("\n").find((line) => line.startsWith("totalAdded=")) || "";
  record("J0", "PASS", `${data.evalSetVersion} → ${newData.evalSetVersion}, 쿼리1 풀 ${oldPool} → ${newPool}, ${addedLine}`);

  const ctxBase = { oldData: data, newData, oldPool, newPool };
  const browser = await chromium.launch(
    process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } } : {},
  );
  let fileExports = null;
  try {
    fileExports = await runContinuity(browser, {
      ...ctxBase,
      oldUrl: `file://${htmlPath}`,
      newUrl: `file://${newHtmlPath}`,
      suffix: "",
      idPrefix: "",
    });
    const server = await startHttpServer(outDir);
    if (server === null) {
      record("J-http", "NOT VERIFIED", "python3 http.server를 띄우지 못함");
    } else {
      try {
        await runContinuity(browser, {
          ...ctxBase,
          oldUrl: `${server.base}/${path.basename(htmlPath)}`,
          newUrl: `${server.base}/${path.basename(newHtmlPath)}`,
          suffix: "-http",
          idPrefix: "-http",
        });
      } finally {
        server.child.kill();
      }
    }
  } finally {
    await browser.close();
  }

  // J7. CLI: 새 파일 extended, 새 후보만 걸러낸 파일도 extended, 옛 파일은 계보로 받되 partial(출력 = 입력), 검증·채점
  const finalPath = path.join(outDir, "final-qa1.p1.json");
  const fromNew = runCli("label-import.ts", ["--eval-set", pooled, "--labels", path.join(outDir, "export-J-new.json"), "--corpus", FIXTURE_CORPUS, "--out", finalPath]);
  assert(fromNew.status === 0, `J7 label-import(new) exit ${fromNew.status}`);
  assert(fromNew.stdout.includes(`extended=1 labelsEvalSetVersion=${newData.evalSetVersion} lineage=same`), `J7 new: ${fromNew.stdout}`);
  const oldIds = new Set(data.queries[0].candidateItemIds);
  const onlyNew = {
    ...fileExports.exportNew,
    entries: fileExports.exportNew.entries.filter((entry) => entry.queryId === newData.queries[0].queryId && !oldIds.has(entry.itemId)),
  };
  const onlyNewPath = path.join(outDir, "export-J-new-only-added.json");
  fs.writeFileSync(onlyNewPath, JSON.stringify(onlyNew, null, 2));
  const fromOnlyNew = runCli("label-import.ts", ["--eval-set", pooled, "--labels", onlyNewPath, "--corpus", FIXTURE_CORPUS, "--out", path.join(outDir, "final-only-added.json")]);
  assert(fromOnlyNew.status === 0 && fromOnlyNew.stdout.includes("extended=1 "), `J7 only-added: ${fromOnlyNew.stdout}`);
  const oldIntoPooled = path.join(outDir, "old-into-pooled.json");
  const fromOld = runCli("label-import.ts", ["--eval-set", pooled, "--labels", path.join(outDir, "export-J-old.json"), "--corpus", FIXTURE_CORPUS, "--out", oldIntoPooled]);
  assert(fromOld.status === 0, `J7 label-import(old) exit ${fromOld.status}`);
  assert(fromOld.stdout.includes("lineage=previous") && fromOld.stdout.includes("[WARN] LABELS_FROM_PREVIOUS_VERSION"), `J7 old: ${fromOld.stdout}`);
  assert(fromOld.stdout.includes("imported=0 overwritten=0 unchanged=0 partial=2 untouched=1 conflict=0"), `J7 old 요약: ${fromOld.stdout}`);
  assert(fs.readFileSync(oldIntoPooled, "utf-8") === fs.readFileSync(pooled, "utf-8"), "J7 옛 파일 가져오기 출력이 입력과 다름");
  const validate = runCli("eval-validate.ts", ["--corpus", FIXTURE_CORPUS, "--eval-set", finalPath]);
  assert(validate.status === 0 && validate.stdout.includes("errors=0"), `J7 eval-validate exit ${validate.status}`);
  assert(validate.stdout.includes("labeledQueriesNotCoveringPool=0") && !validate.stdout.includes("LABELS_DO_NOT_COVER_POOL"), "J7 미커버 쿼리 있음");
  const scored = [];
  for (const [name, run] of [
    ["std", runStd],
    ["lex", runLex],
  ]) {
    const score = runCli("score.ts", ["--corpus", FIXTURE_CORPUS, "--eval-set", finalPath, "--run", run, "--out", path.join(outDir, `score-J-${name}.json`)]);
    const overall = score.stdout.split("\n").find((line) => line.startsWith("overall:")) || "";
    assert(score.status === 0 && score.stdout.includes("status=SCORED"), `J7 score ${name} exit ${score.status}`);
    assert(overall.includes("unj@10=0.000000"), `J7 score ${name}: ${overall}`);
    const before = runCli("score.ts", ["--corpus", FIXTURE_CORPUS, "--eval-set", labeled, "--run", run, "--out", path.join(outDir, `score-J-${name}-before.json`)]);
    const beforeLine = before.stdout.split("\n").find((line) => line.startsWith("overall:")) || "";
    const unjBefore = (/unj@10=([0-9.]+)/.exec(beforeLine) || [])[1];
    scored.push(`${name} unj@10 ${unjBefore} → 0.000000`);
  }
  record("J7", "PASS", `new extended=1, 새 후보만 extended=1, old lineage=previous partial(출력=입력), eval-validate errors=0 미커버 0, SCORED ${scored.join(", ")}`);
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
