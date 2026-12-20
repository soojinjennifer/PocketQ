"use strict";
/*
 * SP-2.1 라벨링 페이지 클라이언트(브라우저 전용, ES2020). `similar:label-html`이 이 파일을 그대로 인라인한다.
 * - LabelingCore: 순수 로직(DOM·시각·저장소 없음). vitest가 vm으로 직접 실행해 검사한다.
 * - boot: DOM 조립. 문항 텍스트는 textContent로만 넣는다(HTML 해석 금지). 현재 시각은 nowIsoString 한 곳에서만 읽는다.
 * - SP-2.2: 평가셋 계보의 이전 버전(`data.acceptedPreviousVersions`)의 자동 저장·라벨 파일도 받아들인다.
 *   현재 버전 자동 저장이 없을 때만 이전 버전 키를 최신부터 읽기만 해서 이관하고(이전 키는 건드리지 않음), 새 키에만 쓴다.
 */
const LabelingCore = (function () {
  const LABELS_SCHEMA_VERSION = "sp2-labels-v1";
  const AUTOSAVE_VERSION = 1;
  const STORAGE_PREFIX = "pocketq.sp2.labeling.v1:";

  function compareCodeUnits(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function isRelevance(value) {
    return value === 0 || value === 1 || value === 2;
  }

  function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  function ownKeys(value) {
    return Object.keys(value);
  }

  function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(value, key);
  }

  function indexData(data) {
    const items = new Map();
    for (const item of data.items) items.set(item.itemId, item);
    const queries = new Map();
    data.queries.forEach(function (query, index) {
      queries.set(query.queryId, { query: query, index: index, pool: new Set(query.candidateItemIds) });
    });
    return { items: items, queries: queries };
  }

  /** 현재 버전이거나 평가셋이 계보로 선언한 이전 버전인지. */
  function isAcceptedVersion(data, version) {
    if (typeof version !== "string") return false;
    if (version === data.evalSetVersion) return true;
    return Array.isArray(data.acceptedPreviousVersions) && data.acceptedPreviousVersions.indexOf(version) !== -1;
  }

  /** 자동 저장을 찾아볼 버전 순서: 현재 버전, 그다음 이전 버전(최신부터). */
  function autosaveSourceVersions(data) {
    const previous = Array.isArray(data.acceptedPreviousVersions) ? data.acceptedPreviousVersions.slice() : [];
    previous.reverse();
    return [data.evalSetVersion].concat(
      previous.filter(function (version) {
        return version !== data.evalSetVersion;
      }),
    );
  }

  function findQuery(data, queryId) {
    for (const query of data.queries) if (query.queryId === queryId) return query;
    return null;
  }

  function isInPool(data, queryId, itemId) {
    const query = findQuery(data, queryId);
    return query !== null && query.candidateItemIds.indexOf(itemId) !== -1;
  }

  function emptyState(data) {
    const first = data.queries[0];
    return { labeler: "", labels: Object.create(null), currentQueryId: first === undefined ? null : first.queryId };
  }

  function copyLabels(labels) {
    const result = Object.create(null);
    for (const queryId of ownKeys(labels)) {
      const inner = Object.create(null);
      for (const itemId of ownKeys(labels[queryId])) inner[itemId] = labels[queryId][itemId];
      result[queryId] = inner;
    }
    return result;
  }

  function withLabels(state, labels) {
    return { labeler: state.labeler, labels: labels, currentQueryId: state.currentQueryId };
  }

  /** 풀 밖 후보나 잘못된 값은 무시하고 원래 상태를 돌려준다. */
  function setLabel(state, data, queryId, itemId, relevance) {
    if (!isRelevance(relevance) || !isInPool(data, queryId, itemId)) return state;
    const labels = copyLabels(state.labels);
    if (!hasOwn(labels, queryId)) labels[queryId] = Object.create(null);
    labels[queryId][itemId] = relevance;
    return withLabels(state, labels);
  }

  function clearLabel(state, data, queryId, itemId) {
    if (!isInPool(data, queryId, itemId)) return state;
    if (!hasOwn(state.labels, queryId) || !hasOwn(state.labels[queryId], itemId)) return state;
    const labels = copyLabels(state.labels);
    delete labels[queryId][itemId];
    if (ownKeys(labels[queryId]).length === 0) delete labels[queryId];
    return withLabels(state, labels);
  }

  function getLabel(state, queryId, itemId) {
    if (!hasOwn(state.labels, queryId) || !hasOwn(state.labels[queryId], itemId)) return null;
    return state.labels[queryId][itemId];
  }

  function labeledCount(state, query) {
    let count = 0;
    for (const itemId of query.candidateItemIds) if (getLabel(state, query.queryId, itemId) !== null) count += 1;
    return count;
  }

  function isQueryComplete(state, query) {
    return query.candidateItemIds.length >= 1 && labeledCount(state, query) === query.candidateItemIds.length;
  }

  function progress(state, data) {
    let completedQueries = 0;
    let totalQueries = 0;
    let labeledCandidates = 0;
    let totalCandidates = 0;
    for (const query of data.queries) {
      if (query.candidateItemIds.length === 0) continue;
      totalQueries += 1;
      totalCandidates += query.candidateItemIds.length;
      labeledCandidates += labeledCount(state, query);
      if (isQueryComplete(state, query)) completedQueries += 1;
    }
    return {
      completedQueries: completedQueries,
      totalQueries: totalQueries,
      labeledCandidates: labeledCandidates,
      totalCandidates: totalCandidates,
    };
  }

  function firstUnfinishedIndex(state, data) {
    for (let index = 0; index < data.queries.length; index += 1) {
      const query = data.queries[index];
      if (query.candidateItemIds.length >= 1 && !isQueryComplete(state, query)) return index;
    }
    return -1;
  }

  function collectEntries(state, data) {
    const entries = [];
    for (const query of data.queries) {
      for (const itemId of query.candidateItemIds) {
        const relevance = getLabel(state, query.queryId, itemId);
        if (relevance !== null) entries.push({ queryId: query.queryId, itemId: itemId, relevance: relevance });
      }
    }
    entries.sort(function (a, b) {
      return compareCodeUnits(a.queryId, b.queryId) || compareCodeUnits(a.itemId, b.itemId);
    });
    return entries;
  }

  /** sp2-labels-v1 내보내기 객체. entries는 (queryId, itemId) 코드 유닛 순. */
  function buildLabelsExport(state, data, exportedAtIso) {
    return {
      schemaVersion: LABELS_SCHEMA_VERSION,
      evalSetVersion: data.evalSetVersion,
      labeler: state.labeler.trim(),
      exportedAt: exportedAtIso,
      entries: collectEntries(state, data),
    };
  }

  /** 풀 안의 올바른 항목만 상태로 옮기고, 버린 항목 수를 센다(같은 쌍이 다시 나오면 버림). */
  function absorbEntries(state, data, pairs) {
    let next = state;
    let dropped = 0;
    for (const pair of pairs) {
      const valid =
        typeof pair.queryId === "string" &&
        typeof pair.itemId === "string" &&
        isRelevance(pair.relevance) &&
        isInPool(data, pair.queryId, pair.itemId) &&
        getLabel(next, pair.queryId, pair.itemId) === null;
      if (!valid) {
        dropped += 1;
        continue;
      }
      next = setLabel(next, data, pair.queryId, pair.itemId, pair.relevance);
    }
    return { state: next, dropped: dropped };
  }

  function parseJson(text) {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (error) {
      return { ok: false, value: null };
    }
  }

  function parseLabelsImport(text, data) {
    const parsed = parseJson(text);
    if (!parsed.ok || !isPlainObject(parsed.value)) return { ok: false, error: "JSON 형식이 아닙니다.", droppedEntries: 0 };
    const file = parsed.value;
    if (file.schemaVersion !== LABELS_SCHEMA_VERSION) {
      return { ok: false, error: "라벨 파일 schemaVersion이 " + LABELS_SCHEMA_VERSION + "가 아닙니다.", droppedEntries: 0 };
    }
    if (!isAcceptedVersion(data, file.evalSetVersion)) {
      return { ok: false, error: "라벨 파일의 evalSetVersion이 이 페이지와 다릅니다.", droppedEntries: 0 };
    }
    if (!Array.isArray(file.entries)) return { ok: false, error: "entries 배열이 없습니다.", droppedEntries: 0 };
    const base = emptyState(data);
    base.labeler = typeof file.labeler === "string" ? file.labeler : "";
    const pairs = file.entries.map(function (entry) {
      return isPlainObject(entry) ? entry : {};
    });
    const absorbed = absorbEntries(base, data, pairs);
    return { ok: true, state: absorbed.state, droppedEntries: absorbed.dropped, fromVersion: file.evalSetVersion };
  }

  function serializeAutosave(state, data) {
    const labels = {};
    for (const entry of collectEntries(state, data)) {
      if (!hasOwn(labels, entry.queryId)) labels[entry.queryId] = {};
      labels[entry.queryId][entry.itemId] = entry.relevance;
    }
    return JSON.stringify({
      v: AUTOSAVE_VERSION,
      evalSetVersion: data.evalSetVersion,
      labeler: state.labeler,
      currentQueryId: state.currentQueryId,
      labels: labels,
    });
  }

  /** sourceVersion = 읽은 localStorage 키의 버전(기본 현재 버전). 저장 내용의 버전이 그 키와 같고 받아들일 수 있어야 한다. */
  function parseAutosave(text, data, sourceVersion) {
    const expected = sourceVersion === undefined ? data.evalSetVersion : sourceVersion;
    const parsed = parseJson(text);
    if (!parsed.ok || !isPlainObject(parsed.value)) return { ok: false, droppedEntries: 0 };
    const saved = parsed.value;
    if (
      saved.v !== AUTOSAVE_VERSION ||
      saved.evalSetVersion !== expected ||
      !isAcceptedVersion(data, expected) ||
      !isPlainObject(saved.labels)
    ) {
      return { ok: false, droppedEntries: 0 };
    }
    const base = emptyState(data);
    base.labeler = typeof saved.labeler === "string" ? saved.labeler : "";
    if (typeof saved.currentQueryId === "string" && findQuery(data, saved.currentQueryId) !== null) {
      base.currentQueryId = saved.currentQueryId;
    }
    const pairs = [];
    for (const queryId of ownKeys(saved.labels)) {
      const inner = saved.labels[queryId];
      if (!isPlainObject(inner)) {
        pairs.push({});
        continue;
      }
      for (const itemId of ownKeys(inner)) pairs.push({ queryId: queryId, itemId: itemId, relevance: inner[itemId] });
    }
    const absorbed = absorbEntries(base, data, pairs);
    return { ok: true, state: absorbed.state, droppedEntries: absorbed.dropped, fromVersion: expected };
  }

  function storageKey(evalSetVersion) {
    return STORAGE_PREFIX + evalSetVersion;
  }

  function exportFileName(evalSetVersion, iso) {
    return "sp2-labels-" + evalSetVersion.replace(/[^A-Za-z0-9_.-]/g, "_") + "-" + iso.replace(/[:.]/g, "-") + ".json";
  }

  return {
    indexData: indexData,
    isAcceptedVersion: isAcceptedVersion,
    autosaveSourceVersions: autosaveSourceVersions,
    emptyState: emptyState,
    setLabel: setLabel,
    clearLabel: clearLabel,
    getLabel: getLabel,
    labeledCount: labeledCount,
    isQueryComplete: isQueryComplete,
    progress: progress,
    firstUnfinishedIndex: firstUnfinishedIndex,
    buildLabelsExport: buildLabelsExport,
    parseLabelsImport: parseLabelsImport,
    serializeAutosave: serializeAutosave,
    parseAutosave: parseAutosave,
    storageKey: storageKey,
    exportFileName: exportFileName,
  };
})();

if (typeof document !== "undefined") {
  (function boot(core) {
    function nowIsoString() { return new Date().toISOString(); }

    const MATH_FALLBACK_MESSAGE = "수식 렌더러를 불러오지 못해 원문 LaTeX로 표시합니다";
    const STORAGE_FAILED_MESSAGE = "자동 저장 불가 — 내보내기로 저장하세요";
    const KATEX_OPTIONS = {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\[", right: "\\]", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false },
      ],
      throwOnError: false,
      trust: false,
      strict: "ignore",
      output: "htmlAndMathml",
    };

    function byId(id) {
      const element = document.getElementById(id);
      if (element === null) throw new Error("missing element: " + id);
      return element;
    }

    function el(tag, className, text) {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text !== undefined && text !== null) element.textContent = text;
      return element;
    }

    const dataElement = byId("labeling-data");
    const data = JSON.parse(dataElement.textContent || "null");
    const index = core.indexData(data);
    const ui = {
      version: byId("eval-set-version"),
      guide: byId("guide-body"),
      labeler: byId("labeler"),
      progress: byId("progress"),
      prev: byId("prev-query"),
      next: byId("next-query"),
      firstUnfinished: byId("first-unfinished"),
      exportButton: byId("export-labels"),
      importButton: byId("import-labels"),
      importFile: byId("import-file"),
      status: byId("status"),
      storageNotice: byId("storage-notice"),
      mathNotice: byId("math-notice"),
      view: byId("query-view"),
    };

    let state = core.emptyState(data);
    let activeIndex = 0;
    let storageFailed = false;
    let candidateCards = [];
    let mathTypeset = false;
    // KaTeX 스크립트는 defer라 이 인라인 스크립트보다 늦게 실행된다. DOMContentLoaded 전에는 대체 안내를 띄우지 않는다.
    let deferredScriptsSettled = document.readyState !== "loading";

    function setStatus(message) {
      ui.status.textContent = message;
    }

    function reportStorageFailure() {
      if (storageFailed) return;
      storageFailed = true;
      ui.storageNotice.textContent = STORAGE_FAILED_MESSAGE;
      ui.storageNotice.hidden = false;
    }

    function autosave() {
      try {
        window.localStorage.setItem(core.storageKey(data.evalSetVersion), core.serializeAutosave(state, data));
      } catch (error) {
        reportStorageFailure();
      }
    }

    /** 현재 버전 자동 저장이 비어 있을 때만 이전 버전 키를 최신부터 읽기만 해서 이관한다(이전 키는 쓰지 않음). */
    function restoreFromPreviousVersion() {
      const versions = core.autosaveSourceVersions(data).slice(1);
      for (const version of versions) {
        let text = null;
        try {
          text = window.localStorage.getItem(core.storageKey(version));
        } catch (error) {
          reportStorageFailure();
          return;
        }
        if (text === null) continue;
        const restored = core.parseAutosave(text, data, version);
        if (!restored.ok) continue;
        state = restored.state;
        autosave();
        setStatus(
          "이전 버전(" + version + ") 자동 저장에서 복원했습니다 — 라벨 " + core.progress(state, data).labeledCandidates +
            "개(버린 항목 " + restored.droppedEntries + "개). 새로 추가된 후보는 미라벨로 표시됩니다.",
        );
        return;
      }
    }

    function restore() {
      let text = null;
      try {
        text = window.localStorage.getItem(core.storageKey(data.evalSetVersion));
      } catch (error) {
        reportStorageFailure();
        return;
      }
      if (text === null) {
        restoreFromPreviousVersion();
        return;
      }
      const restored = core.parseAutosave(text, data);
      if (!restored.ok) {
        setStatus("자동 저장 내용을 읽지 못해 새로 시작합니다.");
        return;
      }
      state = restored.state;
      setStatus(
        "자동 저장에서 복원했습니다" + (restored.droppedEntries > 0 ? " (버린 항목 " + restored.droppedEntries + "개)" : "") + ".",
      );
    }

    function currentIndex() {
      const entry = state.currentQueryId === null ? undefined : index.queries.get(state.currentQueryId);
      return entry === undefined ? 0 : entry.index;
    }

    function currentQuery() {
      return data.queries[currentIndex()] || null;
    }

    function describeItem(item) {
      const codes = item.codes2022.length === 0 ? "(없음)" : item.codes2022.join(", ");
      return "학년 " + item.grade + " · 유형 " + item.problemType + " · 난이도 " + item.difficulty + " · 2022 코드 " + codes;
    }

    function textBlock(label, text) {
      const wrapper = el("div", "field");
      wrapper.appendChild(el("div", "field-label", label));
      wrapper.appendChild(el("div", text === null ? "item-text missing" : "item-text", text === null ? "(없음)" : text));
      return wrapper;
    }

    function itemBody(item) {
      const body = el("div", "item-body");
      if (item === undefined) {
        body.appendChild(el("p", "missing", "(코퍼스에 없는 문항)"));
        return body;
      }
      body.appendChild(textBlock("문제", item.problemText));
      body.appendChild(textBlock("정답", item.answerText));
      const details = el("details", "solution");
      details.appendChild(el("summary", null, "해설 보기"));
      details.appendChild(
        el("div", item.solutionText === null ? "item-text missing" : "item-text", item.solutionText === null ? "(없음)" : item.solutionText),
      );
      body.appendChild(details);
      return body;
    }

    function mathRendererReady() {
      if (typeof window.renderMathInElement !== "function") return false;
      const probe = el("span", "katex probe", "x");
      probe.setAttribute("aria-hidden", "true");
      document.body.appendChild(probe);
      const family = window.getComputedStyle(probe).fontFamily || "";
      probe.remove();
      return family.indexOf("KaTeX_Main") !== -1;
    }

    function showMathFallback() {
      ui.mathNotice.textContent = MATH_FALLBACK_MESSAGE;
      ui.mathNotice.hidden = false;
    }

    function typesetMath() {
      if (!mathRendererReady()) {
        if (deferredScriptsSettled) showMathFallback();
        return;
      }
      try {
        for (const target of ui.view.querySelectorAll(".item-text")) window.renderMathInElement(target, KATEX_OPTIONS);
        mathTypeset = true;
        ui.mathNotice.hidden = true;
        ui.mathNotice.textContent = "";
      } catch (error) {
        showMathFallback();
      }
    }

    function renderProgress() {
      const p = core.progress(state, data);
      ui.progress.textContent =
        "완료 쿼리 " + p.completedQueries + " / " + p.totalQueries + " · 후보 " + p.labeledCandidates + " / " + p.totalCandidates;
      const query = currentQuery();
      const counter = document.getElementById("query-counter");
      if (query !== null && counter !== null) {
        counter.textContent =
          "쿼리 " + (currentIndex() + 1) + " / " + data.queries.length +
          " · 이 쿼리 " + core.labeledCount(state, query) + " / " + query.candidateItemIds.length;
      }
    }

    function refreshCandidates() {
      const query = currentQuery();
      if (query === null) return;
      candidateCards.forEach(function (card, cardIndex) {
        const itemId = query.candidateItemIds[cardIndex];
        const value = core.getLabel(state, query.queryId, itemId);
        card.element.classList.toggle("active", cardIndex === activeIndex);
        card.element.classList.toggle("labeled", value !== null);
        for (const button of card.buttons) {
          button.element.setAttribute("aria-pressed", String(button.value === value));
        }
      });
      renderProgress();
    }

    function focusActive() {
      const card = candidateCards[activeIndex];
      if (card !== undefined) card.element.scrollIntoView({ block: "nearest" });
    }

    function applyLabel(cardIndex, relevance) {
      const query = currentQuery();
      if (query === null) return;
      const itemId = query.candidateItemIds[cardIndex];
      if (itemId === undefined) return;
      state = relevance === null ? core.clearLabel(state, data, query.queryId, itemId) : core.setLabel(state, data, query.queryId, itemId, relevance);
      activeIndex = cardIndex;
      autosave();
      refreshCandidates();
    }

    function candidateCard(query, itemId, cardIndex) {
      const item = index.items.get(itemId);
      const card = el("article", "card candidate");
      card.setAttribute("aria-label", "후보 " + (cardIndex + 1));
      const header = el("h3", "card-title");
      header.textContent =
        "후보 " + (cardIndex + 1) + " / " + query.candidateItemIds.length + " · " + itemId + (item === undefined ? "" : " · " + describeItem(item));
      card.appendChild(header);
      card.appendChild(itemBody(item));
      const group = el("div", "relevance-buttons");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "후보 " + (cardIndex + 1) + " 관련도");
      const buttons = [];
      for (const guide of data.guide.relevance) {
        const button = el("button", "relevance", guide.value + " " + guide.label);
        button.type = "button";
        button.addEventListener("click", function () {
          applyLabel(cardIndex, guide.value);
        });
        group.appendChild(button);
        buttons.push({ element: button, value: guide.value });
      }
      const clear = el("button", "clear", "지우기");
      clear.type = "button";
      clear.addEventListener("click", function () {
        applyLabel(cardIndex, null);
      });
      group.appendChild(clear);
      card.appendChild(group);
      card.addEventListener("click", function () {
        if (activeIndex !== cardIndex) {
          activeIndex = cardIndex;
          refreshCandidates();
        }
      });
      return { element: card, buttons: buttons };
    }

    function renderQuery() {
      const query = currentQuery();
      ui.view.replaceChildren();
      candidateCards = [];
      mathTypeset = false;
      if (query === null) {
        ui.view.appendChild(el("p", "missing", "쿼리가 없습니다."));
        renderProgress();
        return;
      }
      const item = index.items.get(query.itemId);
      const queryCard = el("section", "card query");
      queryCard.setAttribute("aria-label", "쿼리");
      const counter = el("p", "counter");
      counter.id = "query-counter";
      queryCard.appendChild(counter);
      queryCard.appendChild(el("h2", "card-title", query.queryId + " · " + query.itemId));
      if (item !== undefined) queryCard.appendChild(el("p", "meta", describeItem(item)));
      queryCard.appendChild(itemBody(item));
      ui.view.appendChild(queryCard);

      const list = el("section", "candidates");
      list.setAttribute("aria-label", "후보");
      if (query.candidateItemIds.length === 0) {
        list.appendChild(el("p", "missing", "후보 없음 — 가져오기 대상 아님"));
      }
      query.candidateItemIds.forEach(function (itemId, cardIndex) {
        const card = candidateCard(query, itemId, cardIndex);
        candidateCards.push(card);
        list.appendChild(card.element);
      });
      ui.view.appendChild(list);
      ui.prev.disabled = currentIndex() === 0;
      ui.next.disabled = currentIndex() >= data.queries.length - 1;
      refreshCandidates();
      typesetMath();
    }

    function goToQuery(queryIndex) {
      const query = data.queries[queryIndex];
      if (query === undefined) return;
      state = { labeler: state.labeler, labels: state.labels, currentQueryId: query.queryId };
      activeIndex = 0;
      autosave();
      renderQuery();
      window.scrollTo(0, 0);
    }

    function moveActive(delta) {
      const next = activeIndex + delta;
      if (next < 0 || next >= candidateCards.length) return;
      activeIndex = next;
      refreshCandidates();
      focusActive();
    }

    function jumpToFirstUnfinished() {
      const target = core.firstUnfinishedIndex(state, data);
      if (target === -1) {
        setStatus("미완료 쿼리가 없습니다.");
        return;
      }
      goToQuery(target);
    }

    function downloadText(fileName, text) {
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
    }

    function exportLabels() {
      if (state.labeler.trim() === "") {
        setStatus("라벨러 이름을 먼저 입력하세요.");
        ui.labeler.focus();
        return;
      }
      const iso = nowIsoString();
      const payload = core.buildLabelsExport(state, data, iso);
      downloadText(core.exportFileName(data.evalSetVersion, iso), JSON.stringify(payload, null, 2) + "\n");
      setStatus("라벨 " + payload.entries.length + "개를 내보냈습니다.");
    }

    function hasAnyLabel() {
      return core.progress(state, data).labeledCandidates > 0;
    }

    function importLabelsFromFile(file) {
      file.text().then(
        function (text) {
          const result = core.parseLabelsImport(text, data);
          if (!result.ok) {
            setStatus("가져오기 실패: " + result.error);
            return;
          }
          if (hasAnyLabel() && !window.confirm("현재 진행 상태를 가져온 파일로 대체합니다")) {
            setStatus("가져오기를 취소했습니다.");
            return;
          }
          const imported = core.progress(result.state, data).labeledCandidates;
          state = { labeler: result.state.labeler, labels: result.state.labels, currentQueryId: state.currentQueryId };
          ui.labeler.value = state.labeler;
          autosave();
          renderQuery();
          const fromPrevious = result.fromVersion !== data.evalSetVersion ? " (이전 버전 " + result.fromVersion + " 파일)" : "";
          setStatus("가져옴 " + imported + ", 버림 " + result.droppedEntries + fromPrevious);
        },
        function () {
          setStatus("가져오기 실패: 파일을 읽을 수 없습니다.");
        },
      );
    }

    function isTypingTarget(target) {
      if (target === null || typeof target !== "object" || typeof target.tagName !== "string") return false;
      const tag = target.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select";
    }

    function onKeyDown(event) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key;
      let handled = true;
      if (key === "2" || key === "1" || key === "0") {
        applyLabel(activeIndex, Number(key));
        moveActive(1);
      } else if (key === "x") {
        applyLabel(activeIndex, null);
      } else if (key === "ArrowDown" || key === "j") {
        moveActive(1);
      } else if (key === "ArrowUp" || key === "k") {
        moveActive(-1);
      } else if (key === "ArrowRight" || key === "n") {
        goToQuery(currentIndex() + 1);
      } else if (key === "ArrowLeft" || key === "p") {
        goToQuery(currentIndex() - 1);
      } else if (key === "u") {
        jumpToFirstUnfinished();
      } else {
        handled = false;
      }
      if (handled) event.preventDefault();
    }

    function renderGuide() {
      for (const line of data.guide.intro) ui.guide.appendChild(el("p", null, line));
      const list = el("dl", "relevance-guide");
      for (const entry of data.guide.relevance) {
        list.appendChild(el("dt", null, entry.value + " = " + entry.label));
        list.appendChild(el("dd", null, entry.description));
      }
      ui.guide.appendChild(list);
    }

    function start() {
      ui.version.textContent = "evalSetVersion: " + data.evalSetVersion;
      document.title = "PocketQ 유사 문제 라벨링 — " + data.evalSetVersion;
      renderGuide();
      restore();
      ui.labeler.value = state.labeler;
      ui.labeler.addEventListener("input", function () {
        state = { labeler: ui.labeler.value, labels: state.labels, currentQueryId: state.currentQueryId };
        autosave();
      });
      ui.prev.addEventListener("click", function () {
        goToQuery(currentIndex() - 1);
      });
      ui.next.addEventListener("click", function () {
        goToQuery(currentIndex() + 1);
      });
      ui.firstUnfinished.addEventListener("click", jumpToFirstUnfinished);
      ui.exportButton.addEventListener("click", exportLabels);
      ui.importButton.addEventListener("click", function () {
        ui.importFile.click();
      });
      ui.importFile.addEventListener("change", function () {
        const file = ui.importFile.files && ui.importFile.files[0];
        if (file) importLabelsFromFile(file);
        ui.importFile.value = "";
      });
      document.addEventListener("keydown", onKeyDown);
      const retypeset = function () {
        deferredScriptsSettled = true;
        if (!mathTypeset) typesetMath();
      };
      document.addEventListener("DOMContentLoaded", retypeset);
      window.addEventListener("load", retypeset);
      renderQuery();
    }

    // 페이지 골격은 이 스크립트보다 앞에 있으므로 바로 시작한다(CDN이 느려도 라벨링은 즉시 가능).
    start();
  })(LabelingCore);
}
