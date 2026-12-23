const CHINESE_WORD_LIST_TYPES = new Set(["词语"]);
const CHINESE_CHAR_LIST_TYPES = new Set(["会认", "会写"]);

function rowOccurrenceId(row) {
  return Number(row.occurrence_id ?? row.occurrenceId ?? row.id ?? 0) || null;
}

function rowTermId(row) {
  return Number(row.term_id ?? row.termId ?? 0) || null;
}

function rowText(row) {
  return String(row.word ?? row.term ?? "").trim();
}

function rowKind(row, text) {
  const kind = String(row.kind ?? "").trim();
  if (kind === "char" || kind === "word") return kind;
  const listType = String(row.list_type ?? row.listType ?? "").trim();
  if (CHINESE_WORD_LIST_TYPES.has(listType)) return "word";
  if (CHINESE_CHAR_LIST_TYPES.has(listType) && [...text].length === 1) {
    return "char";
  }
  return [...text].length === 1 ? "char" : "word";
}

function isChineseWordRow(row) {
  const text = rowText(row);
  const listType = String(row.list_type ?? row.listType ?? "").trim();
  return (
    rowKind(row, text) === "word" ||
    CHINESE_WORD_LIST_TYPES.has(listType)
  );
}

function unitScopeKey(row) {
  const textbookId = row.textbook_id ?? row.textbookId ?? "";
  const unitId = row.unit_id ?? row.unitId ?? "";
  return `${textbookId}:${unitId}`;
}

function defaultPinyin(row, text) {
  const candidates = [
    row.dictation_pinyin,
    row.dictationPinyin,
    row.pinyin_in_book,
    row.pinyinInBook,
    row.occurrence_pinyin,
    row.occurrencePinyin,
    row.pinyin_primary,
    row.pinyin
  ];
  const pinyin = candidates
    .map((value) => String(value ?? "").trim())
    .find(Boolean);
  return pinyin || text;
}

function fixedGroupForRow(row, target) {
  const raw =
    String(row.dictation_word ?? row.dictationWord ?? "").trim() || target;
  const characters = [...raw];
  const validGroup =
    raw !== target &&
    characters.length >= 2 &&
    characters.length <= 8 &&
    characters.includes(target);
  if (!validGroup) {
    return {
      target,
      word: target,
      pinyin: defaultPinyin(row, target),
      display: target,
      grouped: false
    };
  }
  return {
    target,
    word: raw,
    pinyin: defaultPinyin(row, raw),
    display: `${target}（${raw}）`,
    grouped: true
  };
}

/**
 * Apply the Chinese dictation rule without mutating catalog rows.
 *
 * - Coverage is evaluated per textbook + unit. A word occurrence in another
 *   unit never suppresses a character.
 * - A covered character is returned as a skipped classification and omitted
 *   from `planned`.
 * - An uncovered character uses its fixed dictationWord. Missing or invalid
 *   mappings fail closed to the original character, never to a random word.
 */
export function planChineseDictationRows(scopeRows, candidateRows = scopeRows) {
  const wordsByScope = new Map();
  for (const row of scopeRows || []) {
    if (!isChineseWordRow(row)) continue;
    const word = rowText(row);
    if (!word) continue;
    const key = unitScopeKey(row);
    if (!wordsByScope.has(key)) wordsByScope.set(key, new Set());
    wordsByScope.get(key).add(word);
  }

  const classifications = [];
  const planned = [];
  const byOccurrenceId = new Map();
  const firstByTermId = new Map();

  for (const row of candidateRows || []) {
    const target = rowText(row);
    const kind = rowKind(row, target);
    const scopeWords = wordsByScope.get(unitScopeKey(row)) || new Set();
    const covered =
      kind === "char" &&
      [...scopeWords].some((word) => [...word].includes(target));
    let classification;
    if (covered) {
      classification = {
        ...row,
        dictationTarget: target,
        dictationWord: target,
        dictationPinyin: defaultPinyin(row, target),
        dictationDisplay: target,
        dictationGrouped: false,
        dictationSkipped: true,
        dictationSkipReason: "covered_by_unit_word"
      };
    } else {
      const group =
        kind === "char"
          ? fixedGroupForRow(row, target)
          : {
              target,
              word: target,
              pinyin: defaultPinyin(row, target),
              display: target,
              grouped: false
            };
      classification = {
        ...row,
        dictationTarget: target,
        dictationWord: group.word,
        dictationPinyin: group.pinyin,
        dictationDisplay: group.display,
        dictationGrouped: group.grouped,
        dictationSkipped: false,
        dictationSkipReason: null
      };
      planned.push(classification);
    }
    classifications.push(classification);
    const occurrenceId = rowOccurrenceId(row);
    if (occurrenceId) byOccurrenceId.set(occurrenceId, classification);
    const termId = rowTermId(row);
    if (termId && !firstByTermId.has(termId)) {
      firstByTermId.set(termId, classification);
    }
  }

  return {
    classifications,
    planned,
    byOccurrenceId,
    firstByTermId
  };
}

export function loadChineseOccurrenceRows(db, textbookId) {
  if (!textbookId) return [];
  return db
    .prepare(
      `SELECT o.id AS occurrence_id, o.term_id, o.textbook_id, o.unit_id,
              o.lesson_id, o.list_type, o.position, o.pinyin_in_book,
              o.dictation_word, o.dictation_pinyin,
              z.word, z.kind, z.pinyin_primary, z.meaning,
              u.title AS unit_name, u.position AS unit_position,
              l.title AS lesson_name, l.position AS lesson_position
       FROM zh_occurrences o
       JOIN zh_terms z ON z.id = o.term_id
       LEFT JOIN textbook_units u ON u.id = o.unit_id
       LEFT JOIN textbook_lessons l ON l.id = o.lesson_id
       WHERE o.textbook_id = ?
       ORDER BY u.position, o.unit_id, l.position, o.lesson_id,
                o.position, o.id`
    )
    .all(textbookId);
}

