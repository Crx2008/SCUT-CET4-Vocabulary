import {
  PAGE_SIZE, STORAGE_KEY, UNKNOWN_ANSWER, advanceQuestion, answerQuestion, createSession, findWords, newState,
  prepareWords, removeReviewEntries, restoreState, reviewWords, roundResults,
} from "./engine.js?v=20261205-1";

const CATALOG_REVISION = "20261205-1";
const CACHE_KEY = "crx.cet4.lexicon.v1";
const number = new Intl.NumberFormat("zh-CN");
const date = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const $ = id => document.getElementById(id);
const navigation = [...document.querySelectorAll(".main-nav a")];
const sections = { words: $("view-words"), quiz: $("view-quiz"), review: $("view-review") };
const managedRows = { collection: "word-rows", review: "review-list" };
const labels = { all: "全部", frequent: "高频", hard: "重难", phrases: "搭配" };
const icons = {
  star: "m12 3 2.78 5.63L21 9.54l-4.5 4.39 1.06 6.2L12 17.2l-5.56 2.93 1.06-6.2L3 9.54l6.22-.91L12 3Z",
  copy: "M8 10a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2",
  check: "m5 12 4 4L19 6",
  error: "M12 7v6m0 4h.01",
  trash: "M4 6h16M9 6V4h6v2m3 0-1 14H7L6 6m4 4v6m4-6v6",
};
let words = [];
let vocabulary = new Map();
let meta;
let state = newState();
let batchArea = null;
const batchWords = new Set();

function element(name, className = "", text = "") {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function action(text, variation, handler) {
  const button = element("button", "button button-" + variation, text);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

function iconButton(icon, label) {
  const button = element("button", "icon-button " + icon + "-button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[icon]);
  svg.append(path);
  button.append(svg);
  return button;
}

function copyButton(label, value) {
  const button = iconButton("copy", label);
  const path = button.querySelector("path");
  let reset;
  button.addEventListener("click", async () => {
    let result = "check";
    let message = "已复制";
    try {
      await navigator.clipboard.writeText(value());
    } catch {
      result = "error";
      message = "复制失败";
    }
    $("copy-status").textContent = message;
    path.setAttribute("d", icons[result]);
    button.title = message;
    clearTimeout(reset);
    reset = setTimeout(() => {
      path.setAttribute("d", icons.copy);
      button.title = label;
    }, 1300);
  });
  return button;
}

function starButton(word) {
  const button = iconButton("star", "收藏 " + word.word);
  const sync = () => {
    const selected = state.favorites.includes(word.id);
    button.setAttribute("aria-pressed", String(selected));
    button.title = selected ? "取消收藏" : "收藏";
  };
  sync();
  button.addEventListener("click", () => {
    const index = state.favorites.indexOf(word.id);
    if (index === -1) state.favorites.push(word.id);
    else state.favorites.splice(index, 1);
    sync();
    if (location.hash === "#favorites") {
      const keyboard = button.matches(":focus-visible");
      renderLibrary();
      if (keyboard) $("words-title").focus({ preventScroll: true });
    }
    persist();
  });
  return button;
}

function wordWithActions(word, lemma) {
  const line = element("div", "word-with-actions");
  lemma.lang = "en";
  line.append(lemma, starButton(word), copyButton("复制 " + word.word, () => word.word));
  return line;
}

function localValue(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function persist() {
  const serialized = JSON.stringify(state);
  try {
    localStorage.setItem(STORAGE_KEY, serialized);
    $("storage-status").hidden = true;
  } catch {
    // A dictionary cache is expendable when storage runs low.
    try {
      localStorage.removeItem(CACHE_KEY);
      localStorage.setItem(STORAGE_KEY, serialized);
      $("storage-status").hidden = true;
    } catch {
      $("storage-status").hidden = false;
    }
  }
}

async function loadCatalog() {
  const cached = localValue(CACHE_KEY);
  if (cached) {
    try {
      const saved = JSON.parse(cached);
      if (saved.revision === CATALOG_REVISION && Array.isArray(saved.data?.words) && saved.data.words.length) return saved.data;
    } catch {
      // A malformed browser cache can be replaced from the published word list.
    }
  }
  const response = await fetch("./words.json?v=" + CATALOG_REVISION);
  if (!response.ok) throw new Error("Word list HTTP " + response.status);
  const data = await response.json();
  if (!Array.isArray(data.words) || !data.words.length || !data.meta) throw new Error("Invalid word list");
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ revision: CATALOG_REVISION, data }));
  } catch {
    // A storage limit does not prevent use of the downloaded list.
  }
  return data;
}

function wordDetail(word, quiz = false) {
  const detail = element("div", "word-detail");
  const text = element("div", "analysis-text");
  if (word.ipa) text.append(element("p", "pronunciation", [word.accent, word.ipa].filter(Boolean).join("  ")));
  if (word.spellings?.length) {
    text.append(element("p", "pronunciation", "其他拼写  " + word.spellings.join("、")));
  }
  if (word.detail) text.append(element("p", "", word.detail));
  if (!word.detail) text.append(element("p", "", word.baseGloss ?? word.gloss));
  if (!word.detail && word.category && !quiz) text.append(element("p", "pronunciation", word.category));
  if (word.examples?.length) {
    const examples = element("div", "word-examples");
    for (const [original, translation] of word.examples) {
      const pair = element("div");
      const english = element("p", "english-example", original);
      english.lang = "en";
      pair.append(english, element("p", "translation", translation));
      examples.append(pair);
    }
    text.append(examples);
  }
  const copy = copyButton("复制解析", () => Array.from(text.querySelectorAll("p"), paragraph => paragraph.textContent).join("\n\n"));
  detail.append(text, copy);
  return detail;
}

function wordRow(word, area = null, record = null) {
  const entry = element("article", "word-row");
  entry.dataset.word = word.id;
  const head = element("div", "word-row-head");
  const lemma = element("span", "lemma", word.word);
  const value = record ? "错 " + record.mistakes + " 次" : word.papers ? word.papers + "/" + meta.papers : "—";
  const frequency = element("span", "word-freq", value);
  if (!record) frequency.setAttribute("aria-label", word.papers ? "见于 " + word.papers + " 套真题" : "样本未检出");
  const gloss = element("span", "row-gloss", word.gloss);
  entry.append(head);

  if (area && batchArea === area) {
    const label = element("label", "word-pick");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.value = word.id;
    checkbox.checked = batchWords.has(word.id);
    checkbox.setAttribute("aria-label", "选择 " + word.word);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) batchWords.add(word.id);
      else batchWords.delete(word.id);
      refreshBatchSelection(area);
    });
    lemma.lang = "en";
    label.append(checkbox, lemma);
    head.append(label, gloss, frequency);
    head.addEventListener("click", event => {
      if (!event.target.closest(".word-pick")) checkbox.click();
    });
    return entry;
  }

  const controls = element("div", "row-actions");
  if (area) {
    const remove = iconButton("trash", "删除 " + word.word);
    remove.addEventListener("click", () => deleteWords(area, [word.id], remove));
    controls.append(remove);
  }
  const toggle = element("button", "word-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-label", word.word + " 解析");
  toggle.setAttribute("aria-expanded", "false");
  const disclosure = element("span", "disclosure-icon");
  disclosure.setAttribute("aria-hidden", "true");
  toggle.append(disclosure);
  controls.append(toggle);
  head.append(wordWithActions(word, lemma), gloss, frequency, controls);
  const panel = element("div", "word-row-panel");
  panel.hidden = true;
  panel.id = (record ? "review-detail-" : "catalog-detail-") + encodeURIComponent(word.id);
  toggle.setAttribute("aria-controls", panel.id);
  entry.append(panel);
  head.addEventListener("click", event => {
    if (event.target.closest(".icon-button")) return;
    const opening = panel.hidden;
    if (opening && !panel.childElementCount) {
      if (record) {
        const info = element("div", "review-info");
        if (record.wrongAt > 0) info.append(element("p", "", "最近答错  " + date.format(record.wrongAt)));
        if (record.picked) info.append(element("p", "review-pick", "上次作答  " + record.picked));
        if (record.expected) info.append(element("p", "review-heading", "正确义项  " + record.expected));
        panel.append(info);
      }
      panel.append(wordDetail(word));
    }
    panel.hidden = !opening;
    toggle.setAttribute("aria-expanded", String(opening));
    entry.classList.toggle("expanded", opening);
  });
  return entry;
}

function pressed(controlId, attribute, value) {
  for (const button of $(controlId).querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset[attribute] === value));
  }
}

function batchCheckboxes(area) {
  return [...$(managedRows[area]).querySelectorAll(".word-pick input")];
}

function refreshBatchSelection(area) {
  const checkboxes = batchCheckboxes(area);
  const checked = checkboxes.filter(checkbox => checkbox.checked).length;
  const all = $(area + "-batch-all");
  all.checked = checkboxes.length > 0 && checked === checkboxes.length;
  all.indeterminate = checked > 0 && !all.checked;
  all.disabled = !checkboxes.length;
  $(area + "-batch-count").textContent = "已选 " + number.format(batchWords.size);
  $(area + "-batch-delete").disabled = !batchWords.size;
}

function renderBatchControls(area, resultCount) {
  const active = batchArea === area;
  const button = $(area + "-batch");
  button.hidden = !active && !resultCount;
  button.textContent = active ? "退出批量" : "批量操作";
  button.setAttribute("aria-expanded", String(active));
  $(area + "-batch-tools").hidden = !active;
  if (active) refreshBatchSelection(area);
}

function renderManagedList(area) {
  if (area === "collection") renderLibrary();
  else renderReview();
}

function endBatch() {
  batchArea = null;
  batchWords.clear();
}

function deleteWords(area, wordIds, source) {
  const ids = new Set(wordIds);
  if (!ids.size) return;
  const row = source.closest(".word-row");
  const keyboard = source.matches(":focus-visible");
  const rowIndex = row && keyboard ? [...row.parentElement.children].indexOf(row) : -1;
  if (area === "collection") {
    state.favorites = state.favorites.filter(id => !ids.has(id));
  } else {
    removeReviewEntries(state, ids);
  }
  endBatch();
  renderManagedList(area);
  persist();
  if (keyboard) {
    const buttons = $(managedRows[area]).querySelectorAll(".trash-button");
    const next = buttons[Math.min(rowIndex, buttons.length - 1)];
    const batchButton = $(area + "-batch");
    (next ?? (batchButton.hidden ? $(area === "collection" ? "words-title" : "review-title") : batchButton))
      .focus({ preventScroll: true });
  }
}

function librarySettings() {
  return location.hash === "#favorites" ? state.collection : state.library;
}

function renderLibrary() {
  const settings = librarySettings();
  const collection = settings === state.collection;
  const saved = collection ? new Set(state.favorites) : null;
  const result = findWords(saved ? words.filter(word => saved.has(word.id)) : words, settings, state.records);
  const totalPages = Math.max(1, Math.ceil(result.length / PAGE_SIZE));
  settings.page = Math.min(settings.page, totalPages - 1);
  const start = settings.page * PAGE_SIZE;
  $("words-title").textContent = collection ? "收藏" : "四级词库";
  $("open-sources").hidden = collection;
  const search = $("word-search");
  if (search.value !== settings.query) search.value = settings.query;
  $("word-sort").value = settings.sort;
  $("word-direction").value = settings.direction;
  pressed("word-groups", "group", settings.group);
  const total = !collection && !settings.query && settings.group !== "all" ? " / " + number.format(words.length) : "";
  $("match-count").textContent = number.format(result.length) + total + (collection ? " 个词" : " 个词条");
  $("word-list").classList.toggle("no-results", !result.length);
  $("word-list").classList.toggle("managed-list", collection && batchArea !== "collection");
  const rows = result.slice(start, start + PAGE_SIZE).map(word => wordRow(word, collection ? "collection" : null));
  if (rows.length) {
    $("word-rows").replaceChildren(...rows);
  } else {
    const empty = element("div", "empty");
    empty.append(element("p", "", saved && !saved.size ? "还没有收藏的单词" : "没有匹配的词"));
    if (settings.query && settings.group !== "all" && (!saved || saved.size)) {
      empty.append(action(collection ? "搜索全部收藏" : "搜索全部词库", "secondary", () => setLibraryGroup("all")));
    }
    $("word-rows").replaceChildren(empty);
  }
  $("word-pager").hidden = totalPages === 1;
  $("previous-page").disabled = settings.page === 0;
  $("next-page").disabled = settings.page + 1 >= totalPages;
  $("page-number").textContent = (settings.page + 1) + " / " + totalPages;
  renderBatchControls("collection", collection ? result.length : 0);
}

function renderReview() {
  const active = state.sessions.review && !state.sessions.review.done;
  const pending = reviewWords(words, state.records, "pending", state.review);
  const corrected = reviewWords(words, state.records, "corrected", state.review);
  const shown = state.review.group === "pending" ? pending : corrected;
  pressed("review-groups", "review", state.review.group);
  $("review-count").textContent = number.format(shown.length) + " 个词";
  $("start-review").disabled = !active && !pending.length;
  $("start-review").textContent = active ? "继续重测" : "重测错题";
  $("review-sort").options[0].textContent = state.review.group === "pending" ? "答错时间" : "纠正时间";
  $("review-sort").disabled = !shown.length;
  $("review-direction").disabled = !shown.length;
  const empty = state.review.group === "pending" ? "暂无待复盘词汇" : "暂无已纠正词汇";
  $("review-list").classList.toggle("managed-list", batchArea !== "review");
  $("review-list").replaceChildren(...(shown.length ? shown.map(word => wordRow(word, "review", state.records[word.id])) : [element("p", "empty", empty)]));
  renderBatchControls("review", shown.length);
}

function changeRoute(route) {
  if (location.hash === "#" + route) renderRoute(true);
  else location.hash = route;
}

function quizMode() {
  return location.hash === "#retest" ? "review" : "blind";
}

function startReview() {
  if (!state.sessions.review || state.sessions.review.done) {
    state.sessions.review = createSession(words, state, "review");
    persist();
  }
  if (state.sessions.review) changeRoute("retest");
}

function submitAnswer(mode, index) {
  if (!answerQuestion(state, mode, index)) return;
  persist();
  renderQuiz(mode);
  $("next-question")?.focus({ preventScroll: true });
  $("quiz-feedback")?.scrollIntoView({ block: "nearest" });
}

function finishResult(mode, session) {
  const result = roundResults(session);
  const panel = element("div", "quiz-panel");
  const title = element("h2", "", "本轮结果");
  title.tabIndex = -1;
  title.id = "round-title";
  panel.append(title, element("p", "result-score", result.correct + " / " + result.total));
  const errors = [...new Set(result.errors)];
  if (errors.length) {
    const summary = element("p", "review-pick", "本轮错词  ");
    for (const id of errors) {
      if (summary.childElementCount) summary.append("、");
      const name = element("span", "", vocabulary.get(id).word);
      name.lang = "en";
      summary.append(name);
    }
    panel.append(summary);
  }
  const actions = element("div", "practice-actions");
  if (mode === "review" || errors.length) {
    actions.append(action(mode === "review" ? "返回错题" : "查看错题", "secondary", () => {
      state.review.group = "pending";
      persist();
      changeRoute("review");
    }));
  }
  if (mode === "blind") {
    actions.append(action("新一轮", "primary", () => {
      state.sessions.blind = null;
      persist();
      renderQuiz("blind");
      $("quiz-group").focus();
    }));
  }
  panel.append(actions);
  return panel;
}

function renderQuiz(mode) {
  const session = state.sessions[mode];
  $("quiz-title").textContent = mode === "review" ? "错题重测" : "盲测";
  $("quiz-setup").hidden = Boolean(session) || mode === "review";
  $("quiz-content").hidden = !session;
  if (!session) {
    const attempts = Object.values(state.records).filter(record => record.attempts > 0).length;
    $("quiz-status").textContent = attempts ? "已测 " + number.format(attempts) + " 个词" : "";
    $("quiz-content").replaceChildren();
    return;
  }
  $("quiz-status").textContent = mode === "review" ? "" : labels[session.group] ?? "";
  if (session.done) {
    $("quiz-content").replaceChildren(finishResult(mode, session));
    return;
  }

  const question = session.questions[session.position];
  const target = vocabulary.get(question.id);
  const given = session.answers[session.position];
  const answered = given !== undefined;
  const panel = element("div", "quiz-panel");
  const progress = element("progress");
  progress.value = session.position + 1;
  progress.max = session.questions.length;
  progress.setAttribute("aria-label", "本轮进度");
  const title = element("h2", "question-word", target.word);
  title.id = "question-word";
  title.tabIndex = -1;
  const position = (session.position + 1) + " / " + session.questions.length;
  $("quiz-status").textContent = mode === "review" ? position : labels[session.group] + "　" + position;
  panel.append(progress, wordWithActions(target, title));

  const choices = element("div", "choices");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "词义选项");
  for (const [index, meaning] of question.choices.entries()) {
    const button = element("button", "choice");
    button.type = "button";
    const letter = "ABCD"[index];
    button.append(element("span", "choice-letter", letter), element("span", "", meaning));
    if (answered) {
      button.disabled = true;
      if (index === question.correct) {
        button.classList.add("correct");
        button.setAttribute("aria-label", letter + " " + meaning + "，正确义项");
      }
      if (given === index && given !== question.correct) {
        button.classList.add("incorrect");
        button.setAttribute("aria-label", letter + " " + meaning + "，你的选择");
      }
    } else {
      button.addEventListener("click", () => submitAnswer(mode, index));
    }
    choices.append(button);
  }
  if (!answered) {
    const unknown = action("不会", "secondary", () => submitAnswer(mode, UNKNOWN_ANSWER));
    unknown.classList.add("unknown-answer");
    choices.append(unknown);
  }
  panel.append(choices);

  if (answered) {
    const correct = given === question.correct;
    const feedback = element("div", "quiz-feedback");
    feedback.id = "quiz-feedback";
    const message = correct ? "答对了" : given === UNKNOWN_ANSWER ? "不会，已记入错题" : "答错了";
    const status = element("p", "feedback-state" + (correct ? "" : " incorrect"), message);
    status.setAttribute("role", "status");
    feedback.append(status, wordDetail(target, true));
    panel.append(feedback);
  }

  const actions = element("div", "practice-actions");
  actions.append(action("结束本轮", "secondary", () => {
    session.done = true;
    persist();
    renderQuiz(mode);
    $("round-title")?.focus();
  }));
  if (answered) {
    const last = session.position + 1 === session.questions.length;
    const next = action(last ? "看结果" : "下一题", "primary", () => {
      if (!advanceQuestion(session)) return;
      persist();
      renderQuiz(mode);
      ($("question-word") ?? $("round-title"))?.focus();
    });
    next.id = "next-question";
    actions.append(next);
  }
  panel.append(actions);
  $("quiz-content").replaceChildren(panel);
}

function syncControls() {
  $("quiz-group").value = state.quiz.group;
  $("quiz-length").value = String(state.quiz.length);
  $("review-sort").value = state.review.sort;
  $("review-direction").value = state.review.direction;
}

function renderRoute(focus = false) {
  const fragment = location.hash.slice(1);
  const retest = fragment === "retest" && Boolean(state.sessions.review);
  const route = fragment === "retest" ? "review" : fragment === "favorites" ? "words" : fragment;
  const view = retest ? "quiz" : Object.hasOwn(sections, route) ? route : "words";
  const active = retest ? "review" : fragment === "favorites" ? "favorites" : view;
  for (const [name, section] of Object.entries(sections)) section.hidden = name !== view;
  for (const link of navigation) {
    if (link.hash === "#" + active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (view === "words") renderLibrary();
  else if (view === "review") renderReview();
  else renderQuiz(retest ? "review" : "blind");
  if (focus) {
    window.scrollTo(0, 0);
    $(view + "-title").focus({ preventScroll: true });
  }
}

function movePage(delta) {
  const settings = librarySettings();
  settings.page = Math.max(0, settings.page + delta);
  renderLibrary();
  persist();
  $(batchArea === "collection" ? "collection-batch-tools" : "word-list").scrollIntoView({ block: "start" });
  $("word-rows").querySelector(".word-toggle, .word-pick input")?.focus({ preventScroll: true });
}

function updateLibrary(field, value) {
  const settings = librarySettings();
  if (batchArea === "collection" && (field === "query" || field === "group")) batchWords.clear();
  settings[field] = value;
  settings.page = 0;
  renderLibrary();
  persist();
}

function setLibraryGroup(group) {
  updateLibrary("group", group);
}

function attachEvents() {
  window.addEventListener("hashchange", () => {
    endBatch();
    renderRoute(true);
  });
  window.addEventListener("storage", event => {
    if (event.key === STORAGE_KEY) {
      state = restoreState(event.newValue, vocabulary);
      batchWords.clear();
      syncControls();
      renderRoute();
    }
  });
  for (const area of Object.keys(managedRows)) {
    $(area + "-batch").addEventListener("click", () => {
      const opening = batchArea !== area;
      endBatch();
      if (opening) batchArea = area;
      renderManagedList(area);
    });
    $(area + "-batch-all").addEventListener("change", event => {
      for (const checkbox of batchCheckboxes(area)) {
        checkbox.checked = event.currentTarget.checked;
        if (checkbox.checked) batchWords.add(checkbox.value);
        else batchWords.delete(checkbox.value);
      }
      refreshBatchSelection(area);
    });
    $(area + "-batch-delete").addEventListener("click", event => deleteWords(area, batchWords, event.currentTarget));
  }
  $("open-sources").addEventListener("click", () => $("sources").showModal());
  $("word-search").addEventListener("input", event => updateLibrary("query", event.currentTarget.value));
  $("word-sort").addEventListener("change", event => updateLibrary("sort", event.currentTarget.value));
  $("word-direction").addEventListener("change", event => updateLibrary("direction", event.currentTarget.value));
  $("word-groups").addEventListener("click", event => {
    const button = event.target.closest("[data-group]");
    if (!button) return;
    setLibraryGroup(button.dataset.group);
  });
  $("previous-page").addEventListener("click", () => movePage(-1));
  $("next-page").addEventListener("click", () => movePage(1));

  $("quiz-group").addEventListener("change", event => {
    state.quiz.group = event.currentTarget.value;
    persist();
  });
  $("quiz-length").addEventListener("change", event => {
    state.quiz.length = Number(event.currentTarget.value);
    persist();
  });
  $("quiz-setup").addEventListener("submit", event => {
    event.preventDefault();
    state.sessions.blind = createSession(words, state, "blind");
    persist();
    renderQuiz("blind");
    $("question-word")?.focus();
  });
  $("start-review").addEventListener("click", startReview);
  $("review-groups").addEventListener("click", event => {
    const button = event.target.closest("[data-review]");
    if (!button) return;
    if (button.dataset.review !== state.review.group) batchWords.clear();
    state.review.group = button.dataset.review;
    persist();
    renderReview();
  });
  $("review-sort").addEventListener("change", event => {
    state.review.sort = event.currentTarget.value;
    persist();
    renderReview();
  });
  $("review-direction").addEventListener("change", event => {
    state.review.direction = event.currentTarget.value;
    persist();
    renderReview();
  });
  document.addEventListener("keydown", event => {
    if (sections.quiz.hidden || $("sources").open || event.altKey || event.ctrlKey || event.metaKey || event.isComposing ||
        event.target instanceof Element && event.target.closest("input, select, textarea") ||
        !/^[1-4]$/.test(event.key)) return;
    const session = state.sessions[quizMode()];
    if (!session || session.done || session.answers.length !== session.position) return;
    event.preventDefault();
    submitAnswer(quizMode(), Number(event.key) - 1);
  });
}

async function initialize() {
  try {
    const data = await loadCatalog();
    meta = data.meta;
    words = prepareWords(data.words);
    vocabulary = new Map(words.map(word => [word.id, word]));
    state = restoreState(localValue(STORAGE_KEY), vocabulary);
  } catch (error) {
    console.error(error);
    $("load-state").replaceChildren(
      element("p", "", "词库暂时无法载入。"),
      action("重试", "secondary", () => location.reload())
    );
    return;
  }
  $("source-scope").textContent =
    "收录 " + number.format(meta.headwords) + " 个词头和 " + number.format(meta.phrases) +
    " 个搭配。其中 " + number.format(meta.frequent) + " 个词条出现在至少 " + meta.frequentMinPapers + " 套样本中。";
  $("load-state").hidden = true;
  syncControls();
  attachEvents();
  renderRoute();
}

initialize();
