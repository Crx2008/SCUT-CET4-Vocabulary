export const STORAGE_KEY = "crx.cet4.study.v1";
export const GROUPS = ["all", "frequent", "hard", "phrases"];
export const SORTS = ["frequency", "difficulty", "alphabetical", "mistakes"];
export const REVIEW_SORTS = ["recent", "mistakes", "alphabetical"];
export const UNKNOWN_ANSWER = -1;
export const LENGTHS = [10, 20, 30];
export const PAGE_SIZE = 24;

const alphabet = new Intl.Collator("en", { sensitivity: "base" });
const nearSynonyms = [
  ["spare", "surplus", "extra", "reserve"],
  ["restrict", "confine", "constrain", "restrain", "limit", "curb"],
  ["hinder", "impede", "obstruct", "hamper"],
  ["alter", "modify", "change", "revise"],
  ["infer", "deduce", "conclude"],
  ["verify", "validate", "confirm", "check"],
  ["reinforce", "strengthen", "fortify"],
  ["offset", "counterbalance", "compensate", "counteract"],
  ["acknowledge", "admit", "concede", "recognize"],
  ["compel", "force", "oblige"],
  ["criterion", "standard", "benchmark"],
  ["evident", "obvious", "apparent", "manifest"],
  ["equivalent", "equal", "identical"],
  ["acquire", "obtain", "gain", "attain"],
  ["conceal", "hide", "cover", "disguise"],
];

const allowed = (value, options, fallback) => options.includes(value) ? value : fallback;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const normalize = text => text.normalize("NFKC").trim().toLocaleLowerCase("en");
const choiceIndices = [0, 1, 2, 3];
const answers = [UNKNOWN_ANSWER, ...choiceIndices];
const learningAdjustment = { correct: -12, wrong: 10, unknown: 16 };

export function inGroup(word, group) {
  return group === "all" || Boolean(word[group]);
}

export function newState() {
  return {
    version: 1,
    library: { group: "all", query: "", sort: "difficulty", direction: "desc", page: 0 },
    collection: { group: "all", query: "", sort: "difficulty", direction: "desc", page: 0 },
    favorites: [],
    quiz: { group: "hard", length: 10 },
    review: { group: "pending", sort: "recent", direction: "desc" },
    records: Object.create(null),
    sessions: { blind: null, review: null },
  };
}

function validSession(session, vocabulary) {
  if (!session || !Array.isArray(session.questions) || !session.questions.length ||
      session.questions.length > 30 || !Array.isArray(session.answers) ||
      !Number.isInteger(session.position) || session.position < 0 ||
      session.position >= session.questions.length || session.answers.length > session.questions.length) {
    return false;
  }
  const consistent = session.done ||
    (session.answers.length === session.position || session.answers.length === session.position + 1);
  return consistent &&
    session.answers.every(answer => answers.includes(answer)) &&
    session.questions.every(question =>
      question && vocabulary.has(question.id) &&
      Array.isArray(question.choices) && question.choices.length === 4 &&
      question.choices.every(choice => typeof choice === "string") &&
      choiceIndices.includes(question.correct)
    );
}

function restoreSort(saved, defaults, sorts) {
  const field = saved?.sort === "reverse" && sorts === SORTS ? "alphabetical" : saved?.sort;
  const sort = allowed(field, sorts, defaults.sort);
  const fallback = sort === "alphabetical" && saved?.sort !== "reverse" ? "asc" : "desc";
  return { sort, direction: allowed(saved?.direction, ["asc", "desc"], fallback) };
}

function restoreList(saved, defaults) {
  return {
    group: allowed(saved?.group, GROUPS, defaults.group),
    query: typeof saved?.query === "string" ? saved.query.slice(0, 100) : "",
    page: count(saved?.page),
    ...restoreSort(saved, defaults, SORTS),
  };
}

export function restoreState(raw, vocabulary) {
  const state = newState();
  if (!raw) return state;
  let saved;
  try {
    saved = JSON.parse(raw);
  } catch {
    return state;
  }
  if (saved?.version !== state.version) return state;

  state.library = restoreList(saved.library, state.library);
  state.collection = restoreList(saved.collection, state.collection);
  if (Array.isArray(saved.favorites)) {
    state.favorites = [...new Set(saved.favorites.filter(id => vocabulary.has(id)))];
  }
  state.quiz.group = allowed(saved.quiz?.group, GROUPS, state.quiz.group);
  state.quiz.length = allowed(saved.quiz?.length, LENGTHS, state.quiz.length);
  state.review.group = allowed(saved.review?.group, ["pending", "corrected"], state.review.group);
  Object.assign(state.review, restoreSort(saved.review, state.review, REVIEW_SORTS));

  for (const [id, record] of Object.entries(saved.records ?? {})) {
    if (!record || !vocabulary.has(id)) continue;
    state.records[id] = {
      attempts: count(record.attempts),
      correct: count(record.correct),
      mistakes: count(record.mistakes),
      pending: Boolean(record.pending),
      wrongAt: count(record.wrongAt),
      correctedAt: count(record.correctedAt),
      picked: typeof record.picked === "string" ? record.picked : "",
      expected: typeof record.expected === "string" ? record.expected : "",
      recent: Array.isArray(record.recent)
        ? record.recent.filter(outcome => typeof outcome === "string" && Object.hasOwn(learningAdjustment, outcome)).slice(-4)
        : [],
    };
  }
  for (const mode of ["blind", "review"]) {
    if (validSession(saved.sessions?.[mode], vocabulary)) state.sessions[mode] = saved.sessions[mode];
  }
  return state;
}

export function prepareWords(words) {
  return words.map(word => {
    const spellings = [word.id, word.word, ...(word.spellings ?? [])].map(normalize);
    return {
      ...word,
      keys: spellings,
      search: normalize([spellings.join(" "), word.gloss, word.baseGloss, word.detail, word.category].filter(Boolean).join(" ")),
    };
  });
}

export function studyDifficulty(word, record) {
  const baseline = word.difficulty;
  if (!record?.attempts) return baseline;
  const recent = record.recent ?? [];
  if (!recent.length) {
    return baseline + (record.correct * learningAdjustment.correct + record.mistakes * learningAdjustment.wrong) /
      record.attempts;
  }
  const weight = recent.length * (recent.length + 1) / 2;
  return baseline + recent.reduce((sum, result, i) => sum + learningAdjustment[result] * (i + 1), 0) / weight;
}

function compareFrequency(a, b) {
  return a.papers - b.papers || a.occurrences - b.occurrences;
}

function matchRank(word, query) {
  if (word.keys.includes(query)) return 0;
  if (word.keys.some(value => value.startsWith(query))) return 1;
  if (word.keys.some(value => value.includes(query))) return 2;
  return 3;
}

export function findWords(words, settings, records) {
  const query = normalize(settings.query);
  const terms = query ? query.split(/\s+/) : [];
  const matches = words.filter(word =>
    inGroup(word, settings.group) && terms.every(term => word.search.includes(term))
  );
  const alphabetical = (a, b) => alphabet.compare(a.word, b.word);
  const direction = settings.direction === "asc" ? 1 : -1;
  const comparators = {
    frequency: compareFrequency,
    difficulty: (a, b) => studyDifficulty(a, records[a.id]) - studyDifficulty(b, records[b.id]),
    alphabetical,
    mistakes: (a, b) => (records[a.id]?.mistakes ?? 0) - (records[b.id]?.mistakes ?? 0),
  };
  const compare = comparators[settings.sort] ?? compareFrequency;
  const exactFirst = (a, b) => query ? Number(b.keys.includes(query)) - Number(a.keys.includes(query)) : 0;
  return matches.sort((a, b) => exactFirst(a, b) || direction * compare(a, b) ||
    (query ? matchRank(a, query) - matchRank(b, query) : 0) ||
    -compareFrequency(a, b) || alphabetical(a, b));
}

export function reviewWords(words, records, group, { sort, direction }) {
  const cases = words.filter(word => records[word.id]?.wrongAt > 0 && (group === "pending") === records[word.id].pending);
  const time = group === "pending" ? "wrongAt" : "correctedAt";
  const recent = (a, b) => records[a.id][time] - records[b.id][time];
  const comparators = {
    alphabetical: (a, b) => alphabet.compare(a.word, b.word),
    recent,
    mistakes: (a, b) => records[a.id].mistakes - records[b.id].mistakes,
  };
  const compare = comparators[sort] ?? recent;
  return cases.sort((a, b) => (direction === "asc" ? 1 : -1) * compare(a, b) ||
    -recent(a, b) || alphabet.compare(a.word, b.word));
}

export function removeReviewEntries(state, ids) {
  for (const id of ids) {
    const record = state.records[id];
    if (record) {
      Object.assign(record, { pending: false, wrongAt: 0, correctedAt: 0, picked: "", expected: "" });
    }
  }
  const session = state.sessions.review;
  if (!session || session.done) return;

  // Answered questions still belong to the round's results.
  session.questions = session.questions.filter((question, i) => i < session.answers.length || !ids.has(question.id));
  if (!session.questions.length) {
    state.sessions.review = null;
  } else if (session.answers.length === session.questions.length) {
    session.position = session.questions.length - 1;
    session.done = true;
  }
}

export function shuffle(items, random = Math.random) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function meaningParts(meaning) {
  return normalize(meaning).split(/[、，。；;,.\/（）()]+/).map(part => part.trim()).filter(Boolean);
}

function closeMeaning(a, b) {
  return a.some(left => b.some(right =>
    left === right ||
    (Math.min(left.length, right.length) >= 2 && (left.includes(right) || right.includes(left)))
  ));
}

function interchangeable(a, b) {
  return nearSynonyms.some(group => group.includes(a.id) && group.includes(b.id)) ||
    closeMeaning(meaningParts(a.gloss + "、" + (a.baseGloss ?? "")), meaningParts(b.gloss + "、" + (b.baseGloss ?? "")));
}

function makeQuestion(target, distractors, random) {
  const selected = [target];
  const unused = shuffle(distractors, random).filter(word => word.id !== target.id);
  const targetLength = target.gloss.length;
  const samePart = word => word.pos?.some(part => target.pos?.includes(part));
  const differentTopic = word => !word.category || word.category !== target.category;
  const similarLength = word => Math.abs(word.gloss.length - targetLength) <= Math.max(6, targetLength * .6);
  const pools = [
    unused.filter(word => samePart(word) && similarLength(word) && differentTopic(word)),
    unused.filter(word => similarLength(word) && differentTopic(word)),
    unused.filter(similarLength),
    unused,
  ];
  for (const pool of pools) {
    for (const candidate of pool) {
      if (selected.some(item => item.id === candidate.id || interchangeable(item, candidate))) continue;
      selected.push(candidate);
      if (selected.length === 4) break;
    }
    if (selected.length === 4) break;
  }
  if (selected.length < 4) return null;
  const mixed = shuffle(selected, random);
  return {
    id: target.id,
    choices: mixed.map(word => word.gloss),
    correct: mixed.findIndex(word => word.id === target.id),
  };
}

export function createSession(words, state, mode, random = Math.random) {
  const group = mode === "review" ? "review" : state.quiz.group;
  const quizReady = words.filter(word => /[\u3400-\u9fff]/.test(word.gloss));
  if (quizReady.length < 4) return null;
  const priority = word => group === "hard" ? Math.floor(studyDifficulty(word, state.records[word.id]) / 10) : 0;
  const candidates = mode === "review"
    ? reviewWords(quizReady, state.records, "pending", state.review)
    : shuffle(quizReady.filter(word => inGroup(word, group)), random)
        .sort((a, b) => (state.records[a.id]?.attempts ?? 0) - (state.records[b.id]?.attempts ?? 0) || priority(b) - priority(a));
  const pool = mode === "review" || group === "all" ? quizReady : quizReady.filter(word => inGroup(word, group));
  const questions = [];
  for (const word of candidates) {
    const question = makeQuestion(word, pool.length >= 4 ? pool : quizReady, random);
    if (question) questions.push(question);
    if (questions.length === state.quiz.length) break;
  }
  return questions.length ? { group, questions, position: 0, answers: [], done: false } : null;
}

export function answerQuestion(state, mode, choice, now = Date.now()) {
  const session = state.sessions[mode];
  if (!session || session.done || !answers.includes(choice) || session.answers.length !== session.position) return false;
  const question = session.questions[session.position];
  const record = state.records[question.id] ?? {
    attempts: 0, correct: 0, mistakes: 0, pending: false, wrongAt: 0, correctedAt: 0, picked: "", expected: "", recent: [],
  };
  const correct = choice === question.correct;
  const outcome = correct ? "correct" : choice === UNKNOWN_ANSWER ? "unknown" : "wrong";
  session.answers.push(choice);
  record.attempts++;
  record.recent = [...(record.recent ?? []), outcome].slice(-4);
  if (correct) {
    record.correct++;
    if (mode === "review" && record.pending) {
      record.pending = false;
      record.correctedAt = now;
    }
  } else {
    record.mistakes++;
    record.pending = true;
    record.wrongAt = now;
    record.picked = choice === UNKNOWN_ANSWER ? "不会" : question.choices[choice];
    record.expected = question.choices[question.correct];
  }
  state.records[question.id] = record;
  return true;
}

export function advanceQuestion(session) {
  if (!session || session.done || session.answers.length !== session.position + 1) return false;
  if (session.position + 1 >= session.questions.length) session.done = true;
  else session.position++;
  return true;
}

export function roundResults(session) {
  const errors = [];
  let correct = 0;
  session.answers.forEach((choice, i) => {
    const question = session.questions[i];
    if (question.correct === choice) correct++;
    else errors.push(question.id);
  });
  return { correct, total: session.answers.length, errors };
}
