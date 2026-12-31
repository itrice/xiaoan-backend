import { randomUUID } from "node:crypto";
import { shanghaiDayBounds } from "../feedback-calendar.js";
import {
  applyVocabReview,
  addDays,
  buildDailyReviewQueue,
  parseDateKey,
  resolveDictationPrompt,
  scheduleNewItem,
  toDateKey
} from "./schedule.js";
import {
  loadChineseOccurrenceRows,
  planChineseDictationRows
} from "./chinese-dictation.js";

const nowIso = () => new Date().toISOString();

export class VocabStoreError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ITEM_SELECT = `
  SELECT i.id, i.student_id, i.subject, i.term_id, i.interval_index,
         i.due_at, i.status, i.consecutive_correct, i.lapses,
         i.source_occurrence_id, i.last_reviewed_at, i.created_at,
         i.updated_at,
         z.word AS zh_word, z.kind AS zh_kind,
         z.pinyin_primary AS zh_pinyin, z.meaning AS zh_meaning,
         e.term AS en_term, e.phonetic AS en_phonetic, e.pos AS en_pos,
         e.meaning_zh AS en_meaning,
         o.pinyin_in_book AS occurrence_pinyin,
         o.dictation_word AS occurrence_dictation_word,
         o.dictation_pinyin AS occurrence_dictation_pinyin
  FROM vocab_items i
  LEFT JOIN zh_terms z ON z.id = i.term_id AND i.subject = 'chinese'
  LEFT JOIN en_terms e ON e.id = i.term_id AND i.subject = 'english'
  LEFT JOIN zh_occurrences o
    ON o.id = i.source_occurrence_id AND i.subject = 'chinese'
`;

const LEARNED_ITEM_SQL = `(
  i.last_reviewed_at IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM vocab_review_events learned_event
    WHERE learned_event.item_id = i.id
  )
)`;

function mapItem(row) {
  const chinese = row.subject === "chinese";
  return {
    id: row.id,
    studentId: row.student_id,
    subject: row.subject,
    termId: row.term_id,
    term: chinese ? row.zh_word : row.en_term,
    kind: chinese ? row.zh_kind : null,
    pinyin: chinese ? row.zh_pinyin || null : null,
    phonetic: chinese ? null : row.en_phonetic || null,
    pos: chinese ? null : row.en_pos || null,
    meaning: (chinese ? row.zh_meaning : row.en_meaning) || "",
    intervalIndex: row.interval_index,
    dueAt: row.due_at,
    status: row.status,
    consecutiveCorrect: row.consecutive_correct,
    lapses: row.lapses,
    sourceOccurrenceId: row.source_occurrence_id,
    lastReviewedAt: row.last_reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    occurrencePinyin: row.occurrence_pinyin || null,
    occurrenceDictationWord: row.occurrence_dictation_word || null,
    occurrenceDictationPinyin: row.occurrence_dictation_pinyin || null
  };
}

function localDayBounds(dateKey) {
  const { from, to } = shanghaiDayBounds(dateKey);
  return { start: from, end: to };
}

function dateKeyDistance(fromDateKey, toDateKey) {
  const from = parseDateKey(fromDateKey);
  const to = parseDateKey(toDateKey);
  if (!from || !to) return 0;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  return Math.round(
    (Date.UTC(toYear, toMonth - 1, toDay) -
      Date.UTC(fromYear, fromMonth - 1, fromDay)) /
      86400000
  );
}

function dailyPlanDaysRemaining(
  remainingNewWords,
  completedNewWordsToday,
  dailyNewTarget
) {
  const remainingToday = Math.max(0, dailyNewTarget - completedNewWordsToday);
  const remainingAfterToday = Math.max(0, remainingNewWords - remainingToday);
  return Math.max(
    1,
    1 + Math.ceil(remainingAfterToday / dailyNewTarget)
  );
}

function occurrenceTable(subject) {
  return subject === "chinese" ? "zh_occurrences" : "en_occurrences";
}

function mapAttribution(row) {
  return {
    occurrenceId: row.occurrence_id,
    unitId: row.unit_id,
    unitName: row.unit_name ?? null,
    unitPosition: row.unit_position ?? null,
    lessonId: row.lesson_id,
    lessonName: row.lesson_name ?? null,
    lessonPosition: row.lesson_position ?? null,
    listType: row.list_type,
    position: row.position,
    dictationWord: row.dictation_word ?? null,
    dictationPinyin: row.dictation_pinyin ?? null
  };
}

export function createVocabStore(db) {
  const selectItemById = db.prepare(`${ITEM_SELECT} WHERE i.id = ?`);

  function itemRow(studentId, itemId) {
    const row = selectItemById.get(itemId);
    if (!row || row.student_id !== studentId) return null;
    return row;
  }

  function requireItem(studentId, itemId) {
    const row = itemRow(studentId, itemId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_ITEM_NOT_FOUND",
        "没有找到这个字词条目"
      );
    }
    return row;
  }

  function getSettings(studentId) {
    const row = db
      .prepare(
        `SELECT daily_limit, english_mode, chinese_textbook_id,
                english_textbook_id, english_auto_wait_seconds,
                chinese_auto_wait_seconds, updated_at
         FROM vocab_settings WHERE student_id = ?`
      )
      .get(studentId);
    if (row) {
      return {
        dailyLimit: row.daily_limit,
        englishMode: row.english_mode,
        englishAutoWaitSeconds: row.english_auto_wait_seconds,
        chineseAutoWaitSeconds: row.chinese_auto_wait_seconds,
        textbooks: {
          chinese: row.chinese_textbook_id ?? null,
          english: row.english_textbook_id ?? null
        },
        updatedAt: row.updated_at
      };
    }
    db.prepare(
      `INSERT INTO vocab_settings (student_id, daily_limit, english_mode, updated_at)
       VALUES (?, 25, 'zh_to_en', ?)
       ON CONFLICT(student_id) DO NOTHING`
    ).run(studentId, nowIso());
    return getSettings(studentId);
  }

  function textbookRows(subject) {
    return db
      .prepare(
        `SELECT t.id, t.display_name AS name, t.grade, t.semester, t.source_key,
                t.subject
         FROM textbooks t
         WHERE t.subject = ?
           AND (
             t.source_key LIKE 'vocab-wordbook:%'
             OR EXISTS (
               SELECT 1 FROM ${occurrenceTable(subject)} o
               WHERE o.textbook_id = t.id
             )
           )
         ORDER BY CASE WHEN t.source_key LIKE 'vocab-wordbook:%' THEN 1 ELSE 0 END,
                  t.grade, t.semester, t.id`
      )
      .all(subject);
  }

  function mapTextbookSummary(textbook) {
    const isWordbook = String(textbook.source_key || "").startsWith(
      "vocab-wordbook:"
    );
    const hasNoGrade = isWordbook && textbook.grade === 0;
    return {
      id: Number(textbook.id),
      name: textbook.name,
      kind: isWordbook ? "wordbook" : "textbook",
      subject: textbook.subject,
      grade: hasNoGrade ? null : textbook.grade,
      semester: hasNoGrade ? null : textbook.semester
    };
  }

  function resolveTextbook(studentId, subject) {
    const textbooks = textbookRows(subject);
    if (!textbooks.length) {
      return { textbookId: null, isDefault: true, textbooks };
    }
    const explicit = getSettings(studentId).textbooks[subject];
    const current = textbooks.find((textbook) => textbook.id === explicit);
    return {
      textbookId: current ? current.id : textbooks[0].id,
      isDefault: !current,
      textbooks
    };
  }

  function chineseDictationPlanForStudent(studentId) {
    const resolved = resolveTextbook(studentId, "chinese");
    if (!resolved.textbookId) {
      return {
        textbookId: null,
        rows: [],
        planned: [],
        classifications: [],
        byOccurrenceId: new Map(),
        firstByTermId: new Map()
      };
    }
    const rows = loadChineseOccurrenceRows(db, resolved.textbookId);
    return {
      textbookId: resolved.textbookId,
      rows,
      ...planChineseDictationRows(rows)
    };
  }

  function dictationDefaults(item) {
    return {
      dictationTarget: item.term,
      dictationWord: item.term,
      dictationPinyin: item.occurrencePinyin || item.pinyin || item.term,
      dictationDisplay: item.term,
      dictationGrouped: false
    };
  }

  function withChineseDictationDisplay(item) {
    if (item.subject !== "chinese") return item;
    const display = item.dictationDisplay || item.word || item.term;
    return {
      ...item,
      word: display,
      targetTerm: item.dictationTarget || item.term,
      pinyin: item.dictationPinyin || item.pinyin,
      dictationTarget: item.dictationTarget || item.term,
      dictationWord: item.dictationWord || item.term,
      dictationPinyin: item.dictationPinyin || item.pinyin,
      dictationDisplay: display,
      dictationGrouped: item.dictationGrouped === true
    };
  }

  function applyChineseDictationToItems(studentId, items) {
    const plan = chineseDictationPlanForStudent(studentId);
    return items.flatMap((item) => {
      const classification =
        (item.sourceOccurrenceId &&
          plan.byOccurrenceId.get(Number(item.sourceOccurrenceId))) ||
        plan.firstByTermId.get(Number(item.termId));
      if (!classification) {
        return [{ ...item, ...dictationDefaults(item) }];
      }
      if (classification.dictationSkipped) return [];
      return [
        {
          ...item,
          dictationTarget: classification.dictationTarget,
          dictationWord: classification.dictationWord,
          dictationPinyin: classification.dictationPinyin,
          dictationDisplay: classification.dictationDisplay,
          dictationGrouped: classification.dictationGrouped,
          dictationOccurrenceId: classification.occurrence_id
        }
      ];
    });
  }

  function listTextbooks({ studentId, subject }) {
    const resolved = resolveTextbook(studentId, subject);
    return {
      currentTextbookId: resolved.textbookId,
      isDefault: resolved.isDefault,
      textbooks: resolved.textbooks.map(mapTextbookSummary)
    };
  }

  function attributionFor(studentId, subject, textbookId) {
    if (!textbookId) return null;
    const table = occurrenceTable(subject);
    const baseSelect = `
      SELECT i.id AS item_id, o.id AS occurrence_id, o.unit_id, o.lesson_id,
             o.list_type, o.position,
             u.title AS unit_name, u.position AS unit_position,
             l.title AS lesson_name, l.position AS lesson_position`;
    const joins = `
      LEFT JOIN textbook_units u ON u.id = o.unit_id
      LEFT JOIN textbook_lessons l ON l.id = o.lesson_id
      WHERE i.student_id = ? AND i.subject = ?`;
    const bySource = db
      .prepare(
        `${baseSelect}
         FROM vocab_items i
         JOIN ${table} o
           ON o.id = i.source_occurrence_id AND o.textbook_id = ?
         ${joins}`
      )
      .all(textbookId, studentId, subject);
    const byTerm = db
      .prepare(
        `SELECT item_id, occurrence_id, unit_id, lesson_id, list_type,
                position, unit_name, unit_position, lesson_name, lesson_position
         FROM (
           ${baseSelect},
                  ROW_NUMBER() OVER (
                    PARTITION BY i.id ORDER BY o.position, o.id
                  ) AS rn
           FROM vocab_items i
           JOIN ${table} o ON o.term_id = i.term_id AND o.textbook_id = ?
           ${joins}
         ) WHERE rn = 1`
      )
      .all(textbookId, studentId, subject);
    const map = new Map();
    for (const row of byTerm) map.set(row.item_id, mapAttribution(row));
    for (const row of bySource) map.set(row.item_id, mapAttribution(row));
    return map;
  }

  function attributedItemIds(studentId, subject) {
    const resolved = resolveTextbook(studentId, subject);
    if (!resolved.textbookId) return null;
    return new Set(
      attributionFor(studentId, subject, resolved.textbookId).keys()
    );
  }

  function filterByTextbook(studentId, subject, items) {
    const ids = attributedItemIds(studentId, subject);
    if (!ids) return items;
    return items.filter((item) => ids.has(item.id));
  }

  function explicitTextbookId(studentId, subject) {
    return getSettings(studentId).textbooks[subject] ?? null;
  }

  function subjectBookWords(studentId, subject, textbookId) {
    if (!textbookId) return [];
    const itemsByTerm = new Map(
      db
        .prepare(
          `${ITEM_SELECT}
           WHERE i.student_id = ? AND i.subject = ?
           ORDER BY i.id`
        )
        .all(studentId, subject)
        .map(mapItem)
        .map((item) => [item.termId, item])
    );
    const seen = new Set();
    const words = [];
    for (const row of occurrenceRows({ subject, textbookId })) {
      if (seen.has(row.term_id)) continue;
      seen.add(row.term_id);
      words.push({
        subject,
        row,
        item: itemsByTerm.get(row.term_id) || null,
        location: {
          occurrenceId: row.occurrence_id,
          unitId: row.unit_id,
          unitName: row.unit_name ?? null,
          lessonId: row.lesson_id,
          lessonName: row.lesson_name ?? null,
          listType: row.list_type,
          unitPosition: row.unit_position,
          lessonPosition: row.lesson_position,
          position: row.position
        }
      });
    }
    return words;
  }

  function learnedItemIds(studentId, subject = null) {
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject ? [studentId, subject] : [studentId];
    return new Set(
      db
        .prepare(
          `SELECT i.id
           FROM vocab_items i
           WHERE i.student_id = ?
             ${subjectClause}
             AND ${LEARNED_ITEM_SQL}`
        )
        .all(...params)
        .map((row) => row.id)
    );
  }

  function mapBookWord({ subject, row, item, location }) {
    const chinese = subject === "chinese";
    const itemId = item?.id ?? null;
    return {
      itemId,
      id: itemId,
      studentId: item?.studentId ?? null,
      subject,
      termId: row.term_id,
      term: item?.term || row.word,
      kind: chinese ? item?.kind || row.kind || null : null,
      pinyin: chinese
        ? item?.occurrencePinyin ||
          item?.pinyin ||
          row.pinyin_in_book ||
          row.pinyin_primary ||
          null
        : null,
      phonetic: chinese
        ? null
        : item?.phonetic || row.occurrence_phonetic || row.phonetic || null,
      pos: chinese
        ? null
        : item?.pos || row.occurrence_pos || row.pos || null,
      meaning: chinese
        ? item?.meaning || row.meaning || ""
        : item?.meaning ||
          row.occurrence_meaning_zh ||
          row.meaning_zh ||
          "",
      intervalIndex: item?.intervalIndex ?? 0,
      dueAt: item?.dueAt ?? null,
      status: item?.status ?? "active",
      consecutiveCorrect: item?.consecutiveCorrect ?? 0,
      lapses: item?.lapses ?? 0,
      sourceOccurrenceId: item?.sourceOccurrenceId ?? row.occurrence_id,
      lastReviewedAt: item?.lastReviewedAt ?? null,
      createdAt: item?.createdAt ?? null,
      updatedAt: item?.updatedAt ?? null,
      occurrencePinyin: chinese
        ? row.pinyin_in_book || row.pinyin_primary || null
        : null,
      unitId: location.unitId,
      unitName: location.unitName,
      lessonId: location.lessonId,
      lessonName: location.lessonName,
      listType: location.listType,
      dictationTarget: row.dictationTarget || null,
      dictationWord: row.dictationWord || null,
      dictationPinyin: row.dictationPinyin || null,
      dictationDisplay: row.dictationDisplay || null,
      dictationGrouped: row.dictationGrouped === true
    };
  }

  function matchesSubjectStatus(candidate, status) {
    if (!status) return true;
    const current = candidate.item?.status;
    if (status === "active") {
      return !candidate.item || current === "active" || current === "unknown";
    }
    return current === status;
  }

  function paginateRows(rows, page, pageSize) {
    const total = rows.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pageCount);
    const offset = (safePage - 1) * pageSize;
    return {
      page: safePage,
      pageSize,
      total,
      hasNext: offset + pageSize < total,
      rows: rows.slice(offset, offset + pageSize)
    };
  }

  function assertTextbookSelectable(subject, textbookId) {
    if (textbookId === null) return;
    const exists = textbookRows(subject).some(
      (textbook) => textbook.id === textbookId
    );
    if (!exists) {
      throw new VocabStoreError(
        400,
        "VOCAB_TEXTBOOK_INVALID",
        "所选教材不存在、学科不匹配或没有字词"
      );
    }
  }

  function updateSettings(
    studentId,
    {
      dailyLimit,
      englishMode,
      englishAutoWaitSeconds,
      chineseAutoWaitSeconds,
      chineseTextbookId,
      englishTextbookId
    }
  ) {
    if (chineseTextbookId !== undefined) {
      assertTextbookSelectable("chinese", chineseTextbookId);
    }
    if (englishTextbookId !== undefined) {
      assertTextbookSelectable("english", englishTextbookId);
    }
    const current = getSettings(studentId);
    db.prepare(
      `UPDATE vocab_settings
       SET daily_limit = ?, english_mode = ?, english_auto_wait_seconds = ?,
           chinese_auto_wait_seconds = ?, chinese_textbook_id = ?,
           english_textbook_id = ?, updated_at = ?
       WHERE student_id = ?`
    ).run(
      dailyLimit ?? current.dailyLimit,
      englishMode ?? current.englishMode,
      englishAutoWaitSeconds ?? current.englishAutoWaitSeconds,
      chineseAutoWaitSeconds ?? current.chineseAutoWaitSeconds,
      chineseTextbookId === undefined
        ? current.textbooks.chinese
        : chineseTextbookId,
      englishTextbookId === undefined
        ? current.textbooks.english
        : englishTextbookId,
      nowIso(),
      studentId
    );
    return getSettings(studentId);
  }

  function listItems({
    studentId,
    subject = null,
    status = null,
    scope = null,
    includeUnstarted = false,
    learned = false,
    due = false,
    todayKey = toDateKey(),
    paginate = false,
    page = 1,
    pageSize = 20
  }) {
    if (learned && includeUnstarted) {
      throw new VocabStoreError(
        400,
        "VOCAB_LEARNED_UNSTARTED_CONFLICT",
        "learned=true 不能与 includeUnstarted=true 同时使用"
      );
    }
    if (learned && subject !== "chinese" && subject !== "english") {
      throw new VocabStoreError(
        400,
        "VOCAB_LEARNED_SUBJECT_INVALID",
        "已学条目查询只支持语文或英语"
      );
    }
    if (due && includeUnstarted) {
      throw new VocabStoreError(
        400,
        "VOCAB_DUE_UNSTARTED_CONFLICT",
        "due=true 不能与 includeUnstarted=true 同时使用"
      );
    }
    if (due && status && status !== "active") {
      throw new VocabStoreError(
        400,
        "VOCAB_DUE_STATUS_INVALID",
        "due=true 只能配合 status=active 使用"
      );
    }
    const dueDateKey = due ? parseDateKey(todayKey) : null;
    if (due && !dueDateKey) {
      throw new VocabStoreError(
        400,
        "VOCAB_DUE_DATE_INVALID",
        "今日到期筛选日期无效"
      );
    }
    if (includeUnstarted) {
      if (subject !== "chinese" && subject !== "english") {
        throw new VocabStoreError(
          400,
          "VOCAB_UNSTARTED_SUBJECT_INVALID",
          "包含未开始词的查询只支持语文或英语"
        );
      }
      const textbookId = explicitTextbookId(studentId, subject);
      const rows = subjectBookWords(studentId, subject, textbookId).filter(
        (entry) => matchesSubjectStatus(entry, status)
      );
      const result = paginateRows(rows, page, pageSize);
      return {
        items: result.rows.map(mapBookWord),
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        hasNext: result.hasNext
      };
    }
    const clauses = ["i.student_id = ?"];
    const params = [studentId];
    if (subject) {
      clauses.push("i.subject = ?");
      params.push(subject);
    }
    if (status) {
      clauses.push("i.status = ?");
      params.push(status);
    }
    if (learned || due) {
      clauses.push(LEARNED_ITEM_SQL);
    }
    if (due) {
      clauses.push("i.status = 'active'");
      clauses.push("i.due_at IS NOT NULL");
      clauses.push("i.due_at <= ?");
      params.push(dueDateKey);
    }
    const items = db
      .prepare(
        `${ITEM_SELECT} WHERE ${clauses.join(" AND ")}
         ORDER BY i.subject, i.due_at, i.id`
      )
      .all(...params)
      .map(mapItem);
    if (scope !== "textbook") {
      if (!paginate) return items;
      const result = paginateRows(items, page, pageSize);
      return {
        items: result.rows,
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        hasNext: result.hasNext
      };
    }
    if (!subject) {
      throw new VocabStoreError(
        400,
        "VOCAB_SCOPE_SUBJECT_REQUIRED",
        "按教材过滤时必须指定学科"
      );
    }
    const resolved = resolveTextbook(studentId, subject);
    const attribution = resolved.textbookId
      ? attributionFor(studentId, subject, resolved.textbookId)
      : null;
    const scoped = attribution
      ? items.filter((item) => attribution.has(item.id))
      : items;
    const plannedScoped =
      subject === "chinese"
        ? applyChineseDictationToItems(studentId, scoped)
        : scoped;
    const compare = (left, right, key) => {
      if (left[key] === right[key]) return 0;
      if (left[key] === null) return 1;
      if (right[key] === null) return -1;
      return left[key] - right[key];
    };
    const ordered = plannedScoped
      .map((item) => ({
        item,
        location: attribution?.get(item.id) || null
      }))
      .sort(
        (left, right) =>
          compare(left.location || {}, right.location || {}, "unitPosition") ||
          compare(
            left.location || {},
            right.location || {},
            "lessonPosition"
          ) ||
          compare(left.location || {}, right.location || {}, "position") ||
          left.item.id - right.item.id
      )
      .map(({ item, location }) =>
        withChineseDictationDisplay({
          ...item,
          unitId: location?.unitId ?? null,
          unitName: location?.unitName ?? null,
          lessonId: location?.lessonId ?? null,
          lessonName: location?.lessonName ?? null,
          listType: location?.listType ?? null
        })
      );
    if (!paginate) return ordered;
    const result = paginateRows(ordered, page, pageSize);
    return {
      items: result.rows,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      hasNext: result.hasNext
    };
  }

  function plannedBookWords(studentId, subject, textbookId) {
    const rawWords = subjectBookWords(studentId, subject, textbookId);
    if (subject !== "chinese") return rawWords;
    const occurrenceRowsForBook = loadChineseOccurrenceRows(db, textbookId);
    const plan = planChineseDictationRows(occurrenceRowsForBook);
    return rawWords.flatMap((candidate) => {
      const classification = plan.byOccurrenceId.get(
        Number(candidate.row.occurrence_id)
      );
      if (classification?.dictationSkipped) return [];
      return [
        {
          ...candidate,
          row: { ...candidate.row, ...(classification || {}) },
          dictation: classification || null
        }
      ];
    });
  }

  function trainingPlanData({
    studentId,
    subject = "english",
    textbookId,
    todayKey = toDateKey()
  }) {
    const textbook = textbookRows(subject).find(
      (entry) => entry.id === textbookId
    );
    if (!textbook) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        subject === "chinese"
          ? "没有找到这本语文教材"
          : "没有找到这本英语词书"
      );
    }

    const words = plannedBookWords(studentId, subject, textbookId);
    const allItems = words.map(({ item }) => item).filter(Boolean);
    const oldLearnedIds = learnedItemIds(studentId, subject);
    const newEvidenceItemIds = new Set(
      db
        .prepare(
          `SELECT DISTINCT content_id
           FROM learning_evidence
           WHERE student_id = ? AND subject = ?
             AND content_type = 'vocabulary'`
        )
        .all(studentId, subject)
        .map((row) => Number(row.content_id))
    );
    const learnedIds = new Set([...oldLearnedIds, ...newEvidenceItemIds]);
    const newItems = words.filter(
      ({ item }) =>
        !item || (item.status === "active" && !learnedIds.has(item.id))
    );
    const settings = getSettings(studentId);
    const savedPlan = db
      .prepare(
        `SELECT started_on, duration_days, plan_mode, daily_new_count
         FROM vocab_training_plans
         WHERE student_id = ? AND textbook_id = ?`
      )
      .get(studentId, textbookId);
    const attributedIds = new Set(allItems.map((item) => item.id));
    const bounds = localDayBounds(todayKey);
    const firstReviews = db
      .prepare(
        `SELECT i.id, MIN(e.reviewed_at) AS first_reviewed_at
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ? AND i.subject = ?
         GROUP BY i.id`
      )
      .all(studentId, subject);
    const firstReviewById = new Map(
      firstReviews.map((row) => [Number(row.id), row.first_reviewed_at])
    );
    const completedNewIds = new Set();
    for (const row of firstReviews) {
      if (
        attributedIds.has(Number(row.id)) &&
        row.first_reviewed_at >= bounds.start &&
        row.first_reviewed_at < bounds.end
      ) {
        completedNewIds.add(Number(row.id));
      }
    }
    const newEvidenceToday = db
      .prepare(
        `SELECT DISTINCT content_id
         FROM learning_evidence
         WHERE student_id = ? AND subject = ?
           AND content_type = 'vocabulary'
           AND received_at >= ? AND received_at < ?`
      )
      .all(studentId, subject, bounds.start, bounds.end);
    for (const row of newEvidenceToday) {
      const id = Number(row.content_id);
      const firstReview = firstReviewById.get(id) || null;
      if (
        attributedIds.has(id) &&
        (!firstReview ||
          (firstReview >= bounds.start && firstReview < bounds.end))
      ) {
        completedNewIds.add(id);
      }
    }
    const newWordsCompletedToday = completedNewIds.size;
    const savedPlanMode = savedPlan
      ? savedPlan.plan_mode === "daily" &&
        Number.isInteger(Number(savedPlan.daily_new_count))
        ? "daily"
        : "duration"
      : null;
    let durationDays = savedPlan?.duration_days ?? null;
    let targetDate = null;
    let daysRemaining = null;
    let dailyNewTarget = 0;

    if (savedPlan) {
      if (savedPlanMode === "daily") {
        dailyNewTarget = Math.min(
          settings.dailyLimit,
          Number(savedPlan.daily_new_count)
        );
        const daysFromToday = dailyPlanDaysRemaining(
          newItems.length,
          newWordsCompletedToday,
          dailyNewTarget
        );
        const elapsedDays = Math.max(
          0,
          dateKeyDistance(savedPlan.started_on, todayKey)
        );
        durationDays = elapsedDays + daysFromToday;
        targetDate = addDays(savedPlan.started_on, durationDays - 1);
        daysRemaining = daysFromToday;
      } else {
        targetDate = addDays(
          savedPlan.started_on,
          savedPlan.duration_days - 1
        );
        daysRemaining = Math.max(
          1,
          dateKeyDistance(todayKey, targetDate) + 1
        );
        dailyNewTarget = Math.min(
          settings.dailyLimit,
          Math.ceil(
            (newItems.length + newWordsCompletedToday) / daysRemaining
          )
        );
      }
    }
    const todayNewCount = Math.max(
      0,
      dailyNewTarget - newWordsCompletedToday
    );
    const todayItems = newItems.slice(0, todayNewCount);
    const dueItems = allItems
      .filter(
        (item) =>
          attributedIds.has(item.id) &&
          item.status === "active" &&
          oldLearnedIds.has(item.id) &&
          item.dueAt &&
          item.dueAt <= todayKey
      )
      .sort((left, right) =>
        left.dueAt === right.dueAt
          ? left.id - right.id
          : left.dueAt < right.dueAt
            ? -1
            : 1
      );
    const reviewQueue = buildDailyReviewQueue({
      items: dueItems,
      todayKey,
      dailyLimit: settings.dailyLimit
    });

    const mapTrainingItem = (candidate) => {
      const mapped = mapBookWord(candidate);
      const display = mapped.dictationDisplay || mapped.word || mapped.term;
      return {
        ...mapped,
        word: display,
        targetTerm: mapped.dictationTarget || mapped.term,
        dictationWord: mapped.dictationWord || mapped.term,
        dictationDisplay: display,
        pinyin: mapped.dictationPinyin || mapped.pinyin || "",
        phonetic: mapped.phonetic || "",
        meaning: mapped.meaning || ""
      };
    };
    const activeReviewCount = words.filter(
      ({ item }) =>
        item && learnedIds.has(item.id) && item.status !== "mastered"
    ).length;
    const masteredReviewCount = words.filter(
      ({ item }) =>
        item && learnedIds.has(item.id) && item.status === "mastered"
    ).length;

    return {
      subject,
      textbookId,
      textbookName: textbook.name,
      totalWords: words.length,
      remainingNewWords: newItems.length,
      planMode: savedPlanMode,
      durationDays,
      startedOn: savedPlan?.started_on ?? null,
      targetDate,
      daysRemaining,
      recommendedDays: Math.max(
        1,
        Math.ceil(newItems.length / settings.dailyLimit)
      ),
      dailyLimit: settings.dailyLimit,
      dailyNewCount: savedPlan ? dailyNewTarget : null,
      todayNewCount: todayItems.length,
      todayNewWords: todayItems.map(mapTrainingItem),
      dueReviewCount: reviewQueue.dueCount,
      todayReviewCount: reviewQueue.items.length,
      deferredReviewCount: reviewQueue.deferredCount,
      activeReviewCount,
      masteredReviewCount,
      todayItems,
      newWordsCompletedToday
    };
  }

  function getTrainingPlan({
    studentId,
    subject = "english",
    textbookId,
    todayKey = toDateKey()
  }) {
    const {
      todayItems,
      newWordsCompletedToday: _newWordsCompletedToday,
      ...plan
    } = trainingPlanData({
      studentId,
      subject,
      textbookId,
      todayKey
    });
    return plan;
  }

  function listDictationItems({
    studentId,
    subject,
    textbookId = null,
    limit = null
  }) {
    const resolvedTextbookId =
      textbookId || resolveTextbook(studentId, subject).textbookId || null;
    if (!resolvedTextbookId) {
      return listItems({ studentId, subject });
    }
    const items = plannedBookWords(
      studentId,
      subject,
      resolvedTextbookId
    ).map(({ row, item, location }) =>
      mapBookWord({
        subject,
        row,
        item,
        location
      })
    );
    if (limit === null || limit === undefined) return items;
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 100));
    return items.slice(0, safeLimit);
  }

  function saveTrainingPlan({
    studentId,
    subject = "english",
    textbookId,
    durationDays,
    dailyNewCount,
    todayKey = toDateKey()
  }) {
    const hasDurationInput =
      durationDays !== undefined && durationDays !== null;
    const hasDailyNewCountInput =
      dailyNewCount !== undefined && dailyNewCount !== null;
    if (hasDurationInput === hasDailyNewCountInput) {
      throw new VocabStoreError(
        400,
        "VOCAB_TRAINING_PLAN_INPUT_INVALID",
        "durationDays 和 dailyNewCount 必须且只能提供一个"
      );
    }
    if (
      hasDurationInput &&
      (!Number.isInteger(durationDays) ||
        durationDays < 1 ||
        durationDays > 3650)
    ) {
      throw new VocabStoreError(
        400,
        "VOCAB_TRAINING_DURATION_INVALID",
        "背诵天数必须是 1～3650 的整数"
      );
    }
    if (
      hasDailyNewCountInput &&
      (!Number.isInteger(dailyNewCount) ||
        dailyNewCount < 1 ||
        dailyNewCount > 100)
    ) {
      throw new VocabStoreError(
        400,
        "VOCAB_TRAINING_DAILY_NEW_COUNT_INVALID",
        "每日新词数必须是 1～100 的整数"
      );
    }
    if (!textbookRows(subject).some((entry) => entry.id === textbookId)) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        subject === "chinese"
          ? "没有找到这本语文教材"
          : "没有找到这本英语词书"
      );
    }

    let resolvedDurationDays = durationDays;
    let resolvedDailyNewCount = null;
    let planMode = "duration";
    if (hasDailyNewCountInput) {
      const currentPlan = trainingPlanData({
        studentId,
        subject,
        textbookId,
        todayKey
      });
      if (currentPlan.remainingNewWords === 0) {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_NO_REMAINING_NEW_WORDS",
          "这本教材已经没有剩余新词，无需按每日新词数设置计划"
        );
      }
      if (dailyNewCount > currentPlan.dailyLimit) {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_DAILY_NEW_COUNT_EXCEEDS_LIMIT",
          `每日新词数不能超过每日上限 ${currentPlan.dailyLimit} 个`
        );
      }
      const daysFromToday = dailyPlanDaysRemaining(
        currentPlan.remainingNewWords,
        currentPlan.newWordsCompletedToday,
        dailyNewCount
      );
      const elapsedDays = currentPlan.startedOn
        ? Math.max(0, dateKeyDistance(currentPlan.startedOn, todayKey))
        : 0;
      resolvedDurationDays = elapsedDays + daysFromToday;
      if (resolvedDurationDays > 3650) {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_DURATION_INVALID",
          "按该每日新词数计算，计划总天数将超过 3650 天"
        );
      }
      resolvedDailyNewCount = dailyNewCount;
      planMode = "daily";
    }
    const timestamp = nowIso();
    db.prepare(
      `INSERT INTO vocab_training_plans
         (student_id, textbook_id, started_on, duration_days, plan_mode,
          daily_new_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(student_id, textbook_id) DO UPDATE SET
         duration_days = excluded.duration_days,
         plan_mode = excluded.plan_mode,
         daily_new_count = excluded.daily_new_count,
         updated_at = excluded.updated_at`
    ).run(
      studentId,
      textbookId,
      todayKey,
      resolvedDurationDays,
      planMode,
      resolvedDailyNewCount,
      timestamp,
      timestamp
    );
    return getTrainingPlan({ studentId, subject, textbookId, todayKey });
  }

  function getItem(studentId, itemId) {
    return mapItem(requireItem(studentId, itemId));
  }

  function findOrCreateZhTerm({ word, kind, pinyin = "", meaning = "" }) {
    const existing = db
      .prepare("SELECT id, pinyin_primary, meaning FROM zh_terms WHERE word = ?")
      .get(word);
    if (existing) {
      if (pinyin && !existing.pinyin_primary) {
        db.prepare(
          "UPDATE zh_terms SET pinyin_primary = ?, updated_at = ? WHERE id = ?"
        ).run(pinyin, nowIso(), existing.id);
      }
      if (meaning && !existing.meaning) {
        db.prepare("UPDATE zh_terms SET meaning = ?, updated_at = ? WHERE id = ?")
          .run(meaning, nowIso(), existing.id);
      }
      return existing.id;
    }
    const timestamp = nowIso();
    return Number(
      db.prepare(
        `INSERT INTO zh_terms (word, kind, pinyin_primary, meaning, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(word, kind, pinyin, meaning, timestamp, timestamp).lastInsertRowid
    );
  }

  function findOrCreateEnTerm({
    term,
    phonetic = "",
    pos = "",
    meaning = "",
    exampleEn = "",
    exampleZh = ""
  }) {
    const existing = db
      .prepare(
        `SELECT id, phonetic, pos, meaning_zh, example_en, example_zh
         FROM en_terms WHERE term = ?`
      )
      .get(term);
    if (existing) {
      const fills = [
        ["phonetic", phonetic],
        ["pos", pos],
        ["meaning_zh", meaning],
        ["example_en", exampleEn],
        ["example_zh", exampleZh]
      ];
      const updates = [];
      const params = [];
      for (const [column, value] of fills) {
        if (value && !existing[column]) {
          updates.push(`${column} = ?`);
          params.push(value);
        }
      }
      if (updates.length) {
        db.prepare(
          `UPDATE en_terms SET ${updates.join(", ")}, updated_at = ? WHERE id = ?`
        ).run(...params, nowIso(), existing.id);
      }
      return existing.id;
    }
    const timestamp = nowIso();
    return Number(
      db.prepare(
        `INSERT INTO en_terms
         (term, phonetic, pos, meaning_zh, example_en, example_zh,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        term,
        phonetic,
        pos,
        meaning,
        exampleEn,
        exampleZh,
        timestamp,
        timestamp
      ).lastInsertRowid
    );
  }

  function requireUnit(subject, unitId) {
    const row = db
      .prepare(
        `SELECT u.id, u.textbook_id, u.title AS name, t.subject
         FROM textbook_units u
         JOIN textbooks t ON t.id = u.textbook_id
         WHERE u.id = ?`
      )
      .get(unitId);
    if (!row || row.subject !== subject) {
      throw new VocabStoreError(
        404,
        "VOCAB_UNIT_NOT_FOUND",
        "没有找到对应学科的教材单元"
      );
    }
    return row;
  }

  function requireLesson(subject, lessonId, unitId = null) {
    const row = db
      .prepare(
        `SELECT l.id, l.unit_id, l.textbook_id, t.subject
         FROM textbook_lessons l
         JOIN textbooks t ON t.id = l.textbook_id
         WHERE l.id = ?`
      )
      .get(lessonId);
    if (!row || row.subject !== subject || (unitId && row.unit_id !== unitId)) {
      throw new VocabStoreError(
        404,
        "VOCAB_LESSON_NOT_FOUND",
        "没有找到对应学科的课文"
      );
    }
    return row;
  }

  function requireTerm(subject, termId) {
    const table = subject === "chinese" ? "zh_terms" : "en_terms";
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(termId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_TERM_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return row;
  }

  function requireSourceOccurrence(subject, occurrenceId, termId) {
    const table = subject === "chinese" ? "zh_occurrences" : "en_occurrences";
    const row = db
      .prepare(`SELECT id, term_id FROM ${table} WHERE id = ?`)
      .get(occurrenceId);
    if (!row || row.term_id !== termId) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条出现位置"
      );
    }
    return row;
  }

  function upsertZhOccurrence({
    termId,
    textbookId,
    unitId,
    lessonId = null,
    listType,
    pinyinInBook = "",
    position = 0,
    dictationWord = undefined,
    dictationPinyin = undefined
  }) {
    const existing = db
      .prepare(
        `SELECT id FROM zh_occurrences
         WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
           AND lesson_id IS ? AND list_type = ?`
      )
      .get(termId, textbookId, unitId, lessonId, listType);
    const timestamp = nowIso();
    if (existing) {
      const updates = ["lesson_id = ?", "pinyin_in_book = ?", "position = ?"];
      const params = [lessonId, pinyinInBook, position];
      if (dictationWord !== undefined) {
        updates.push("dictation_word = ?");
        params.push(dictationWord);
      }
      if (dictationPinyin !== undefined) {
        updates.push("dictation_pinyin = ?");
        params.push(dictationPinyin);
      }
      db.prepare(
        `UPDATE zh_occurrences
         SET ${updates.join(", ")}, updated_at = ?
         WHERE id = ?`
      ).run(...params, timestamp, existing.id);
      return Number(existing.id);
    }
    return Number(
      db.prepare(
        `INSERT INTO zh_occurrences
         (term_id, textbook_id, unit_id, lesson_id, list_type, pinyin_in_book,
          position, dictation_word, dictation_pinyin, review_status, source_key,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', '', ?, ?)`
      ).run(
        termId,
        textbookId,
        unitId,
        lessonId,
        listType,
        pinyinInBook,
        position,
        dictationWord ?? "",
        dictationPinyin ?? "",
        timestamp,
        timestamp
      ).lastInsertRowid
    );
  }

  function upsertEnOccurrence({
    termId,
    textbookId,
    unitId,
    lessonId = null,
    listType,
    position = 0,
    meaning,
    phonetic,
    pos,
    exampleEn,
    exampleZh
  }) {
    const existing = db
      .prepare(
        `SELECT id FROM en_occurrences
         WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
           AND lesson_id IS ? AND list_type = ?`
      )
      .get(termId, textbookId, unitId, lessonId, listType);
    const timestamp = nowIso();
    if (existing) {
      const updates = ["lesson_id = ?", "position = ?"];
      const params = [lessonId, position];
      const fields = [
        ["meaning_zh", meaning],
        ["phonetic_in_book", phonetic],
        ["pos_in_book", pos],
        ["example_en_in_book", exampleEn],
        ["example_zh_in_book", exampleZh]
      ];
      for (const [column, value] of fields) {
        if (value !== undefined) {
          updates.push(`${column} = ?`);
          params.push(value);
        }
      }
      db.prepare(
        `UPDATE en_occurrences
         SET ${updates.join(", ")}, updated_at = ?
         WHERE id = ?`
      ).run(...params, timestamp, existing.id);
      return Number(existing.id);
    }
    return Number(
      db.prepare(
        `INSERT INTO en_occurrences
         (term_id, textbook_id, unit_id, lesson_id, list_type, position,
          meaning_zh, phonetic_in_book, pos_in_book, example_en_in_book,
          example_zh_in_book, review_status, source_key, created_at,
          updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', '', ?, ?)`
      ).run(
        termId,
        textbookId,
        unitId,
        lessonId,
        listType,
        position,
        meaning ?? "",
        phonetic ?? "",
        pos ?? "",
        exampleEn ?? "",
        exampleZh ?? "",
        timestamp,
        timestamp
      ).lastInsertRowid
    );
  }

  function findEnOccurrence({
    termId,
    textbookId,
    unitId,
    lessonId = null,
    listType
  }) {
    const row = db
      .prepare(
        `SELECT id FROM en_occurrences
         WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
           AND lesson_id IS ? AND list_type = ?`
      )
      .get(termId, textbookId, unitId, lessonId, listType);
    return row ? Number(row.id) : null;
  }

  function requireTextbook(subject, textbookId) {
    const row = db
      .prepare(
        `SELECT id, subject, display_name AS name, grade, semester
         FROM textbooks WHERE id = ?`
      )
      .get(textbookId);
    if (!row || row.subject !== subject) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本英语词书"
      );
    }
    return row;
  }

  function ensureTextbookUnit({ textbookId, title = "全书" }) {
    const first = db
      .prepare(
        `SELECT id, title AS name FROM textbook_units
         WHERE textbook_id = ? ORDER BY position, id LIMIT 1`
      )
      .get(textbookId);
    if (first) return { id: Number(first.id), name: first.name };
    const next = db
      .prepare(
        `SELECT COALESCE(MAX(unit_no), 0) AS unitNo,
                COALESCE(MAX(position), 0) AS position
         FROM textbook_units WHERE textbook_id = ?`
      )
      .get(textbookId);
    const timestamp = nowIso();
    const unitId = Number(
      db.prepare(
        `INSERT INTO textbook_units
         (textbook_id, unit_no, title, position, review_status, source_key,
          note, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'unreviewed', ?, '', ?, ?)`
      ).run(
        textbookId,
        Number(next.unitNo) + 1,
        title,
        Number(next.position) + 1,
        `vocab-wordbook:unit:${randomUUID()}`,
        timestamp,
        timestamp
      ).lastInsertRowid
    );
    return { id: unitId, name: title };
  }

  function createEnglishWordbook({ name, grade = null, semester = null }) {
    const suffix = randomUUID();
    const textbookKey = `vocab-wordbook:english:${suffix}`;
    const timestamp = nowIso();
    const storedGrade = grade ?? 0;
    const storedSemester = semester ?? "full";
    db.exec("BEGIN IMMEDIATE");
    try {
      const textbookId = Number(
        db.prepare(
          `INSERT INTO textbooks
           (textbook_key, edition_key, publisher, edition, grade, semester,
            display_name, selectable, review_status, source_key, subject,
            created_at, updated_at)
           VALUES (?, ?, '自建', '用户词书', ?, ?, ?, 1, 'unreviewed', ?, 'english', ?, ?)`
        ).run(
          textbookKey,
          `${textbookKey}:edition`,
          storedGrade,
          storedSemester,
          name,
          `vocab-wordbook:english:${suffix}`,
          timestamp,
          timestamp
        ).lastInsertRowid
      );
      const unitId = Number(
        db.prepare(
          `INSERT INTO textbook_units
           (textbook_id, unit_no, title, position, review_status, source_key,
            note, created_at, updated_at)
           VALUES (?, 1, '全书', 1, 'unreviewed', ?, '', ?, ?)`
        ).run(textbookId, `${textbookKey}:u1`, timestamp, timestamp)
          .lastInsertRowid
      );
      db.exec("COMMIT");
      return {
        id: textbookId,
        name,
        kind: "wordbook",
        subject: "english",
        grade: grade ?? null,
        semester: semester ?? null,
        unitId,
        unitName: "全书"
      };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function requireEditableEnglishWordbook(textbookId) {
    const row = db
      .prepare(
        `SELECT id, subject, display_name AS name, grade, semester, source_key
         FROM textbooks WHERE id = ?`
      )
      .get(textbookId);
    if (!row || row.subject !== "english") {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本英语词书"
      );
    }
    if (!String(row.source_key || "").startsWith("vocab-wordbook:")) {
      throw new VocabStoreError(
        409,
        "VOCAB_WORDBOOK_PROTECTED",
        "内置英语教材不能修改或删除"
      );
    }
    return row;
  }

  function updateEnglishWordbook({
    textbookId,
    name,
    grade,
    semester
  }) {
    requireEditableEnglishWordbook(textbookId);
    const updates = [];
    const params = [];
    if (name !== undefined) {
      const normalizedName = typeof name === "string" ? name.trim() : "";
      if (!normalizedName || normalizedName.length > 80) {
        throw new VocabStoreError(
          400,
          "VOCAB_WORDBOOK_NAME_INVALID",
          "词书名称必须是 1～80 个字符"
        );
      }
      updates.push("display_name = ?");
      params.push(normalizedName);
    }
    if (grade !== undefined) {
      const storedGrade = grade === null ? 0 : grade;
      if (
        typeof storedGrade !== "number" ||
        !Number.isInteger(storedGrade) ||
        (storedGrade !== 0 && (storedGrade < 1 || storedGrade > 12))
      ) {
        throw new VocabStoreError(
          400,
          "VOCAB_WORDBOOK_GRADE_INVALID",
          "年级必须是 1～12 的整数或 null"
        );
      }
      updates.push("grade = ?");
      params.push(storedGrade);
    }
    if (semester !== undefined) {
      const storedSemester = semester === null ? "full" : semester;
      if (
        typeof storedSemester !== "string" ||
        !["full", "upper", "lower"].includes(storedSemester)
      ) {
        throw new VocabStoreError(
          400,
          "VOCAB_WORDBOOK_SEMESTER_INVALID",
          "学期只能是 full、upper、lower 或 null"
        );
      }
      updates.push("semester = ?");
      params.push(storedSemester);
    }
    if (!updates.length) {
      throw new VocabStoreError(
        400,
        "VOCAB_WORDBOOK_UPDATE_EMPTY",
        "请提供要修改的词书字段"
      );
    }
    db.prepare(
      `UPDATE textbooks
       SET ${updates.join(", ")}, updated_at = ?
       WHERE id = ?`
    ).run(...params, nowIso(), textbookId);
    const updated = db
      .prepare(
        `SELECT id, subject, display_name AS name, grade, semester, source_key
         FROM textbooks WHERE id = ?`
      )
      .get(textbookId);
    return mapTextbookSummary(updated);
  }

  function deleteEnglishWordbook(textbookId) {
    requireEditableEnglishWordbook(textbookId);
    const linkedItems = db
      .prepare(
        `SELECT i.id, i.term_id, i.source_occurrence_id
         FROM vocab_items i
         JOIN en_occurrences o ON o.id = i.source_occurrence_id
         WHERE i.subject = 'english' AND o.textbook_id = ?`
      )
      .all(textbookId);
    const replacementForTerm = db.prepare(
      `SELECT id FROM en_occurrences
       WHERE term_id = ? AND textbook_id != ?
       ORDER BY textbook_id, unit_id, position, id
       LIMIT 1`
    );
    const moveItem = db.prepare(
      `UPDATE vocab_items
       SET source_occurrence_id = ?, updated_at = ?
       WHERE id = ?`
    );
    const removeItem = db.prepare("DELETE FROM vocab_items WHERE id = ?");
    const clearSelectedBook = db.prepare(
      `UPDATE vocab_settings
       SET english_textbook_id = NULL, updated_at = ?
       WHERE english_textbook_id = ?`
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      const timestamp = nowIso();
      for (const item of linkedItems) {
        const replacement = replacementForTerm.get(item.term_id, textbookId);
        if (replacement) {
          moveItem.run(replacement.id, timestamp, item.id);
        } else {
          removeItem.run(item.id);
        }
      }
      clearSelectedBook.run(timestamp, textbookId);
      db.prepare("DELETE FROM textbooks WHERE id = ?").run(textbookId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { deleted: true, textbookId };
  }

  function createItem({
    studentId,
    subject,
    termId,
    sourceOccurrenceId = null,
    dueAt = null,
    now = new Date()
  }) {
    const due = dueAt || scheduleNewItem({ now }).dueAt;
    const timestamp = nowIso();
    const result = db
      .prepare(
        `INSERT INTO vocab_items
         (student_id, subject, term_id, interval_index, due_at, status,
          consecutive_correct, lapses, source_occurrence_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, 'active', 0, 0, ?, ?, ?)
         ON CONFLICT(student_id, subject, term_id) DO NOTHING`
      )
      .run(studentId, subject, termId, due, sourceOccurrenceId, timestamp, timestamp);
    if (Number(result.changes) === 0) {
      const existing = db
        .prepare(
          `SELECT id FROM vocab_items
           WHERE student_id = ? AND subject = ? AND term_id = ?`
        )
        .get(studentId, subject, termId);
      return { item: mapItem(requireItem(studentId, existing.id)), created: false };
    }
    return {
      item: mapItem(requireItem(studentId, Number(result.lastInsertRowid))),
      created: true
    };
  }

  function updateItem({ studentId, itemId, status, dueAt, now = new Date() }) {
    const row = requireItem(studentId, itemId);
    const nextStatus = status ?? row.status;
    let nextDue;
    let nextInterval = row.interval_index;
    let nextConsecutive = row.consecutive_correct;
    if (nextStatus === "mastered") {
      nextDue = null;
    } else if (nextStatus === "unknown") {
      nextDue = row.due_at;
    } else if (row.status !== "active") {
      nextInterval = 0;
      nextConsecutive = 0;
      nextDue =
        dueAt === undefined
          ? row.due_at || scheduleNewItem({ now }).dueAt
          : dueAt;
    } else {
      nextDue = dueAt === undefined ? row.due_at : dueAt;
      if (!nextDue) nextDue = scheduleNewItem({ now }).dueAt;
    }
    db.prepare(
      `UPDATE vocab_items
       SET status = ?, due_at = ?, interval_index = ?, consecutive_correct = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, nextDue, nextInterval, nextConsecutive, nowIso(), itemId);
    return mapItem(requireItem(studentId, itemId));
  }

  function deleteItem(studentId, itemId) {
    requireItem(studentId, itemId);
    db.prepare("DELETE FROM vocab_items WHERE id = ?").run(itemId);
    return true;
  }

  function dueItemRows(studentId, todayKey, subject = null) {
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject
      ? [studentId, todayKey, subject]
      : [studentId, todayKey];
    const items = db
      .prepare(
        `${ITEM_SELECT}
         WHERE i.student_id = ? AND i.status = 'active'
           AND i.due_at IS NOT NULL AND i.due_at <= ?
           AND ${LEARNED_ITEM_SQL}
           ${subjectClause}
         ORDER BY i.due_at, i.id`
      )
      .all(...params)
      .map(mapItem);
    const trainingPlanBySubject = new Map();
    const hasTrainingPlan = (itemSubject) => {
      if (!trainingPlanBySubject.has(itemSubject)) {
        const textbookId = resolveTextbook(studentId, itemSubject).textbookId;
        const plan = textbookId
          ? db
              .prepare(
                `SELECT 1 FROM vocab_training_plans
                 WHERE student_id = ? AND textbook_id = ?`
              )
              .get(studentId, textbookId)
          : null;
        trainingPlanBySubject.set(itemSubject, Boolean(plan));
      }
      return trainingPlanBySubject.get(itemSubject);
    };
    if (subject) {
      const eligible = items.filter(
        (item) =>
          subject !== "english" ||
          !hasTrainingPlan(subject) ||
          Boolean(item.lastReviewedAt)
      );
      const filtered = filterByTextbook(studentId, subject, eligible);
      return subject === "chinese"
        ? applyChineseDictationToItems(studentId, filtered)
        : filtered;
    }
    const attributedBySubject = new Map();
    const filtered = items.filter((item) => {
      if (
        item.subject === "english" &&
        hasTrainingPlan("english") &&
        !item.lastReviewedAt
      ) {
        return false;
      }
      if (!attributedBySubject.has(item.subject)) {
        attributedBySubject.set(
          item.subject,
          attributedItemIds(studentId, item.subject)
        );
      }
      const attributed = attributedBySubject.get(item.subject);
      return !attributed || attributed.has(item.id);
    });
    const chineseById = new Map(
      applyChineseDictationToItems(
        studentId,
        filtered.filter((item) => item.subject === "chinese")
      ).map((item) => [item.id, item])
    );
    return filtered.flatMap((item) => {
      if (item.subject !== "chinese") return [item];
      return chineseById.has(item.id) ? [chineseById.get(item.id)] : [];
    });
  }

  function reviewedTodayCount(studentId, todayKey, subject = null) {
    const bounds = localDayBounds(todayKey);
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject
      ? [studentId, subject, bounds.start, bounds.end]
      : [studentId, bounds.start, bounds.end];
    const rows = db
      .prepare(
        `SELECT DISTINCT i.id, i.subject
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ?
           ${subjectClause}
           AND e.reviewed_at >= ? AND e.reviewed_at < ?`
      )
      .all(...params);
    const attributedBySubject = new Map();
    let count = 0;
    for (const row of rows) {
      if (!attributedBySubject.has(row.subject)) {
        attributedBySubject.set(
          row.subject,
          attributedItemIds(studentId, row.subject)
        );
      }
      const attributed = attributedBySubject.get(row.subject);
      if (!attributed || attributed.has(row.id)) count += 1;
    }
    return count;
  }

  function listReviewDays({ studentId, sinceDateKey }) {
    return db
      .prepare(
        `SELECT DISTINCT date(e.reviewed_at, '+8 hours') AS day
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ? AND date(e.reviewed_at, '+8 hours') >= ?
         ORDER BY day`
      )
      .all(studentId, sinceDateKey)
      .map((row) => row.day)
      .filter(Boolean);
  }

  function reviewPrompt(item, englishMode) {
    return resolveDictationPrompt({
      subject: item.subject,
      mode: item.subject === "english" ? englishMode : undefined,
      term:
        item.subject === "chinese"
          ? { pinyinPrimary: item.dictationPinyin || item.pinyin }
          : { term: item.term, meaningZh: item.meaning },
      occurrence:
        item.subject === "chinese"
          ? { pinyinInBook: item.occurrencePinyin }
          : undefined
    });
  }

  function reviewToday({ studentId, todayKey, englishMode, subject = null }) {
    const settings = getSettings(studentId);
    const due = dueItemRows(studentId, todayKey, subject);
    const queue = buildDailyReviewQueue({
      items: due,
      todayKey,
      dailyLimit: settings.dailyLimit
    });
    return {
      date: todayKey,
      dailyLimit: settings.dailyLimit,
      dueCount: queue.dueCount,
      deferredCount: queue.deferredCount,
      reviewedToday: reviewedTodayCount(studentId, todayKey, subject),
      items: queue.items.map((item) => ({
        itemId: item.id,
        subject: item.subject,
        prompt: reviewPrompt(item, englishMode || settings.englishMode).prompt,
        intervalIndex: item.intervalIndex,
        dueAt: item.dueAt
      }))
    };
  }

  function submitReviews({
    studentId,
    reviews,
    surface = "web",
    now = new Date()
  }) {
    const todayKey = toDateKey(now);
    const bounds = localDayBounds(todayKey);
    const ids = reviews.map((review) => review.itemId);
    const placeholders = ids.map(() => "?").join(", ");
    const owned = new Set(
      db
        .prepare(
          `SELECT id FROM vocab_items
           WHERE student_id = ? AND id IN (${placeholders})`
        )
        .all(studentId, ...ids)
        .map((row) => row.id)
    );
    const missing = ids.find((id) => !owned.has(id));
    if (missing !== undefined) {
      throw new VocabStoreError(
        404,
        "VOCAB_ITEM_NOT_FOUND",
        `没有找到字词条目 ${missing}`
      );
    }

    const selectTodayEvents = db.prepare(
      `SELECT result, interval_before FROM vocab_review_events
       WHERE item_id = ? AND reviewed_at >= ? AND reviewed_at < ?
       ORDER BY id`
    );
    const update = db.prepare(
      `UPDATE vocab_items
       SET interval_index = ?, due_at = ?, status = ?, consecutive_correct = ?,
           lapses = ?, last_reviewed_at = ?, updated_at = ?
       WHERE id = ?`
    );
    const insertEvent = db.prepare(
      `INSERT INTO vocab_review_events
       (item_id, result, surface, reviewed_at, interval_before, interval_after)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    const ownsTransaction = !db.isTransaction;
    if (ownsTransaction) db.exec("BEGIN IMMEDIATE");
    try {
      for (const review of reviews) {
        const row = requireItem(studentId, review.itemId);
        const todayEvents = selectTodayEvents.all(
          review.itemId,
          bounds.start,
          bounds.end
        );
        const baselineInterval =
          todayEvents.length > 0
            ? todayEvents[0].interval_before
            : row.interval_index;
        const earlierIncorrect = todayEvents.filter(
          (event) => event.result === "incorrect"
        ).length;
        const baselineLapses = Math.max(0, row.lapses - earlierIncorrect);
        const next = applyVocabReview({
          item: { intervalIndex: baselineInterval, lapses: baselineLapses },
          result: review.result,
          now
        });
        update.run(
          next.intervalIndex,
          next.dueAt,
          next.status,
          next.consecutiveCorrect,
          next.lapses,
          next.lastReviewedAt,
          nowIso(),
          review.itemId
        );
        insertEvent.run(
          review.itemId,
          review.result,
          review.surface || surface,
          next.lastReviewedAt,
          baselineInterval,
          next.intervalIndex
        );
      }
      if (ownsTransaction) db.exec("COMMIT");
    } catch (error) {
      if (ownsTransaction && db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }

    return {
      updated: reviews.map((review) => {
        const item = mapItem(requireItem(studentId, review.itemId));
        return {
          itemId: item.id,
          status: item.status,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt
        };
      })
    };
  }

  function occurrenceRows({
    subject,
    unitId = null,
    lessonId = null,
    textbookId = null,
    occurrenceId = null,
    query = ""
  }) {
    const chinese = subject === "chinese";
    const table = chinese ? "zh_occurrences" : "en_occurrences";
    const terms = chinese ? "zh_terms" : "en_terms";
    const termColumns = chinese
      ? `z.word, z.kind, z.pinyin_primary, z.meaning,
         NULL AS phonetic, NULL AS pos, NULL AS meaning_zh,
         NULL AS example_en, NULL AS example_zh,
         NULL AS occurrence_meaning_zh, NULL AS occurrence_phonetic,
         NULL AS occurrence_pos, NULL AS occurrence_example_en,
         NULL AS occurrence_example_zh`
      : `e.term AS word, NULL AS kind, NULL AS pinyin_primary,
         NULL AS meaning, e.phonetic, e.pos, e.meaning_zh,
         e.example_en, e.example_zh,
         o.meaning_zh AS occurrence_meaning_zh,
         o.phonetic_in_book AS occurrence_phonetic,
         o.pos_in_book AS occurrence_pos,
         o.example_en_in_book AS occurrence_example_en,
         o.example_zh_in_book AS occurrence_example_zh`;
    const pinyinColumn = chinese
      ? "o.pinyin_in_book"
      : "'' AS pinyin_in_book";
    const dictationColumns = chinese
      ? "o.dictation_word, o.dictation_pinyin"
      : "'' AS dictation_word, '' AS dictation_pinyin";
    const joinKey = chinese ? "z.id = o.term_id" : "e.id = o.term_id";
    const filters = [];
    const params = [];
    if (occurrenceId) {
      filters.push("o.id = ?");
      params.push(occurrenceId);
    } else if (lessonId) {
      filters.push("o.lesson_id = ?");
      params.push(lessonId);
    } else if (unitId) {
      filters.push("o.unit_id = ?");
      params.push(unitId);
    } else if (!textbookId) {
      return [];
    }
    if (textbookId) {
      filters.push("o.textbook_id = ?");
      params.push(textbookId);
    }
    const normalizedQuery = String(query ?? "").trim().toLowerCase();
    if (normalizedQuery) {
      const pattern = `%${normalizedQuery}%`;
      if (chinese) {
        filters.push("(LOWER(z.word) LIKE ? OR LOWER(z.meaning) LIKE ?)");
      } else {
        filters.push(
          "(LOWER(e.term) LIKE ? OR LOWER(COALESCE(NULLIF(o.meaning_zh, ''), e.meaning_zh)) LIKE ?)"
        );
      }
      params.push(pattern, pattern);
    }
    return db
      .prepare(
        `SELECT o.id AS occurrence_id, o.term_id, o.textbook_id, o.unit_id,
                o.lesson_id, o.list_type, o.position, ${pinyinColumn},
                ${dictationColumns}, ${termColumns},
                u.title AS unit_name, u.position AS unit_position,
                l.title AS lesson_name, l.position AS lesson_position
         FROM ${table} o
         JOIN ${terms} ${chinese ? "z" : "e"} ON ${joinKey}
         LEFT JOIN textbook_units u ON u.id = o.unit_id
         LEFT JOIN textbook_lessons l ON l.id = o.lesson_id
         WHERE ${filters.join(" AND ")}
         ORDER BY u.position, o.unit_id, l.position, o.lesson_id,
                  o.position, o.id`
      )
      .all(...params);
  }

  function itemIdForTerm({ studentId, subject, termId, occurrenceId }) {
    const byOccurrence = db
      .prepare(
        `SELECT id FROM vocab_items
         WHERE student_id = ? AND subject = ? AND term_id = ?
           AND source_occurrence_id = ?
         ORDER BY id LIMIT 1`
      )
      .get(studentId, subject, termId, occurrenceId);
    if (byOccurrence) return byOccurrence.id;
    const byTerm = db
      .prepare(
        `SELECT id FROM vocab_items
         WHERE student_id = ? AND subject = ? AND term_id = ?
         ORDER BY id LIMIT 1`
      )
      .get(studentId, subject, termId);
    return byTerm ? byTerm.id : null;
  }

  function catalog({ studentId, subject }) {
    const resolved = resolveTextbook(studentId, subject);
    if (!resolved.textbookId) return { textbooks: [] };
    const table = occurrenceTable(subject);
    const textbooks = resolved.textbooks.filter(
      (textbook) => textbook.id === resolved.textbookId
    );
    const units = db
      .prepare(
        `SELECT u.id, u.textbook_id, u.title AS name, u.position AS "order"
         FROM textbook_units u
         WHERE u.textbook_id = ?
           AND EXISTS (SELECT 1 FROM ${table} o WHERE o.unit_id = u.id)
         ORDER BY u.position, u.id`
      )
      .all(resolved.textbookId);
    const lessons = db
      .prepare(
        `SELECT l.id, l.unit_id, l.title AS name, l.lesson_no AS lessonNo
         FROM textbook_lessons l
         WHERE l.textbook_id = ?
           AND EXISTS (SELECT 1 FROM ${table} o WHERE o.lesson_id = l.id)
         ORDER BY l.position, l.id`
      )
      .all(resolved.textbookId);
    const lessonsByUnit = new Map();
    for (const lesson of lessons) {
      if (!lessonsByUnit.has(lesson.unit_id)) lessonsByUnit.set(lesson.unit_id, []);
      lessonsByUnit.get(lesson.unit_id).push({
        id: lesson.id,
        name: lesson.name,
        lessonNo: lesson.lessonNo
      });
    }
    const unitsByTextbook = new Map();
    for (const unit of units) {
      if (!unitsByTextbook.has(unit.textbook_id)) {
        unitsByTextbook.set(unit.textbook_id, []);
      }
      unitsByTextbook.get(unit.textbook_id).push({
        id: unit.id,
        name: unit.name,
        order: unit.order,
        lessons: lessonsByUnit.get(unit.id) || []
      });
    }
    return {
      textbooks: textbooks.map((textbook) => ({
        id: textbook.id,
        name: textbook.name,
        grade: textbook.grade,
        semester: textbook.semester,
        units: unitsByTextbook.get(textbook.id) || []
      }))
    };
  }

  function mapOccurrence(row, studentId, subject) {
    const english = subject === "english";
    return {
      occurrenceId: row.occurrence_id,
      termId: row.term_id,
      word: row.word,
      pinyin:
        subject === "chinese"
          ? row.pinyin_in_book || row.pinyin_primary
          : "",
      phonetic: english
        ? row.occurrence_phonetic || row.phonetic || ""
        : "",
      pos: english ? row.occurrence_pos || row.pos || "" : null,
      meaning: english
        ? row.occurrence_meaning_zh || row.meaning_zh || ""
        : row.meaning,
      mainMeaning: english ? row.meaning_zh || "" : row.meaning || "",
      exampleEn: english
        ? row.occurrence_example_en || row.example_en || ""
        : "",
      exampleZh: english
        ? row.occurrence_example_zh || row.example_zh || ""
        : "",
      usesOccurrenceMeaning: english
        ? Boolean(row.occurrence_meaning_zh)
        : false,
      listType: row.list_type,
      position: row.position,
      unitId: row.unit_id,
      unitName: row.unit_name ?? null,
      lessonId: row.lesson_id,
      lessonName: row.lesson_name ?? null,
      dictationWord: row.dictation_word || null,
      dictationPinyin: row.dictation_pinyin || null,
      itemId: itemIdForTerm({
        studentId,
        subject,
        termId: row.term_id,
        occurrenceId: row.occurrence_id
      })
    };
  }

  function listOccurrences({ studentId, subject, unitId = null, lessonId = null }) {
    const resolved = resolveTextbook(studentId, subject);
    const rows = occurrenceRows({
      subject,
      unitId,
      lessonId,
      textbookId: resolved.textbookId
    });
    return {
      items: rows.map((row) => mapOccurrence(row, studentId, subject))
    };
  }

  function listTextbookOccurrences({ studentId, textbookId }) {
    const book = db
      .prepare("SELECT id, subject FROM textbooks WHERE id = ?")
      .get(textbookId);
    if (!book || (book.subject !== "chinese" && book.subject !== "english")) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本字词教材"
      );
    }
    const rows = occurrenceRows({ subject: book.subject, textbookId });
    return {
      subject: book.subject,
      textbookId: book.id,
      items: rows.map((row) => mapOccurrence(row, studentId, book.subject))
    };
  }

  function listTextbookOccurrencesPage({
    studentId,
    textbookId,
    page = 1,
    pageSize = 20,
    query = ""
  }) {
    const book = db
      .prepare("SELECT id, subject FROM textbooks WHERE id = ?")
      .get(textbookId);
    if (!book || (book.subject !== "chinese" && book.subject !== "english")) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本字词教材"
      );
    }
    const rows = occurrenceRows({
      subject: book.subject,
      textbookId,
      query
    });
    const total = rows.length;
    const offset = (page - 1) * pageSize;
    const units = db
      .prepare(
        `SELECT id, title AS name FROM textbook_units
         WHERE textbook_id = ? ORDER BY position, id`
      )
      .all(textbookId)
      .map((unit) => ({ id: Number(unit.id), name: unit.name }));
    return {
      subject: book.subject,
      textbookId: book.id,
      page,
      pageSize,
      total,
      units,
      items: rows
        .slice(offset, offset + pageSize)
        .map((row) => mapOccurrence(row, studentId, book.subject))
    };
  }

  function requireOccurrenceRow(subject, occurrenceId) {
    const row = db
      .prepare(
        `SELECT id, term_id, textbook_id, unit_id, lesson_id, list_type
         FROM ${occurrenceTable(subject)} WHERE id = ?`
      )
      .get(occurrenceId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return row;
  }

  function getOccurrence({ studentId, subject, occurrenceId }) {
    const rows = occurrenceRows({ subject, occurrenceId });
    const [row] = rows;
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return mapOccurrence(row, studentId, subject);
  }

  function updateOccurrence({
    studentId,
    subject,
    occurrenceId,
    word,
    pinyin,
    phonetic,
    meaning,
    pos,
    exampleEn,
    exampleZh,
    listType,
    dictationWord,
    dictationPinyin,
    promoteMainMeaning = false
  }) {
    const chinese = subject === "chinese";
    if (chinese && promoteMainMeaning) {
      throw new VocabStoreError(
        400,
        "VOCAB_PROMOTE_UNSUPPORTED",
        "只有英语词条支持设为主释义"
      );
    }
    const occurrence = requireOccurrenceRow(subject, occurrenceId);
    const termTable = chinese ? "zh_terms" : "en_terms";
    const wordColumn = chinese ? "word" : "term";
    const termUpdates = [];
    const termParams = [];
    if (word !== undefined) {
      const clash = db
        .prepare(
          `SELECT id FROM ${termTable} WHERE ${wordColumn} = ? AND id != ?`
        )
        .get(word, occurrence.term_id);
      if (clash) {
        throw new VocabStoreError(
          400,
          "VOCAB_TERM_DUPLICATE",
          "该词条已存在"
        );
      }
      termUpdates.push(`${wordColumn} = ?`);
      termParams.push(word);
      if (chinese) {
        termUpdates.push("kind = ?");
        termParams.push([...word].length === 1 ? "char" : "word");
      }
    }
    if (chinese) {
      if (pinyin !== undefined) {
        termUpdates.push("pinyin_primary = ?");
        termParams.push(pinyin);
      }
      if (meaning !== undefined) {
        termUpdates.push("meaning = ?");
        termParams.push(meaning);
      }
    }
    const occurrenceUpdates = [];
    const occurrenceParams = [];
    if (chinese && pinyin !== undefined) {
      occurrenceUpdates.push("pinyin_in_book = ?");
      occurrenceParams.push(pinyin);
    }
    if (chinese && dictationWord !== undefined) {
      occurrenceUpdates.push("dictation_word = ?");
      occurrenceParams.push(dictationWord);
    }
    if (chinese && dictationPinyin !== undefined) {
      occurrenceUpdates.push("dictation_pinyin = ?");
      occurrenceParams.push(dictationPinyin);
    }
    if (!chinese) {
      const fields = [
        ["phonetic_in_book", phonetic ?? pinyin],
        ["meaning_zh", meaning],
        ["pos_in_book", pos],
        ["example_en_in_book", exampleEn],
        ["example_zh_in_book", exampleZh]
      ];
      for (const [column, value] of fields) {
        if (value !== undefined) {
          occurrenceUpdates.push(`${column} = ?`);
          occurrenceParams.push(value);
        }
      }
    }
    if (listType !== undefined && listType !== occurrence.list_type) {
      const clash = db
        .prepare(
          `SELECT id FROM ${occurrenceTable(subject)}
           WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
             AND lesson_id IS ? AND list_type = ? AND id != ?`
        )
        .get(
          occurrence.term_id,
          occurrence.textbook_id,
          occurrence.unit_id,
          occurrence.lesson_id,
          listType,
          occurrenceId
        );
      if (clash) {
        throw new VocabStoreError(
          400,
          "VOCAB_OCCURRENCE_DUPLICATE",
          "该类别下已有这个词条"
        );
      }
      occurrenceUpdates.push("list_type = ?");
      occurrenceParams.push(listType);
    }
    if (!chinese && promoteMainMeaning) {
      const current = db
        .prepare(
          `SELECT o.meaning_zh AS occurrence_meaning, e.meaning_zh AS main_meaning
           FROM en_occurrences o
           JOIN en_terms e ON e.id = o.term_id
           WHERE o.id = ?`
        )
        .get(occurrenceId);
      const nextMain =
        meaning !== undefined ? meaning : current?.occurrence_meaning || "";
      if (nextMain) {
        termUpdates.push("meaning_zh = ?");
        termParams.push(nextMain);
      }
    }
    const timestamp = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (termUpdates.length) {
        db.prepare(
          `UPDATE ${termTable} SET ${termUpdates.join(", ")}, updated_at = ?
           WHERE id = ?`
        ).run(...termParams, timestamp, occurrence.term_id);
      }
      if (occurrenceUpdates.length) {
        db.prepare(
          `UPDATE ${occurrenceTable(subject)}
           SET ${occurrenceUpdates.join(", ")}, updated_at = ? WHERE id = ?`
        ).run(...occurrenceParams, timestamp, occurrenceId);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return getOccurrence({ studentId, subject, occurrenceId });
  }

  function deleteOccurrence({ subject, occurrenceId }) {
    const occurrence = requireOccurrenceRow(subject, occurrenceId);
    const termTable = subject === "chinese" ? "zh_terms" : "en_terms";
    let removedItems = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `DELETE FROM ${occurrenceTable(subject)} WHERE id = ?`
      ).run(occurrenceId);
      const remaining = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${occurrenceTable(subject)}
           WHERE term_id = ?`
        )
        .get(occurrence.term_id).total;
      if (Number(remaining) === 0) {
        removedItems = Number(
          db
            .prepare(
              "DELETE FROM vocab_items WHERE subject = ? AND term_id = ?"
            )
            .run(subject, occurrence.term_id).changes
        );
        db.prepare(`DELETE FROM ${termTable} WHERE id = ?`).run(
          occurrence.term_id
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { deleted: true, removedItems };
  }

  function dictation({
    studentId,
    subject,
    mode,
    unitId = null,
    lessonId = null,
    scope = null,
    status = null,
    todayKey,
    englishMode
  }) {
    const settings = getSettings(studentId);
    const resolvedMode =
      subject === "chinese"
        ? "pinyin_to_hanzi"
        : mode || englishMode || settings.englishMode;
    const items = [];
    if (scope === "new") {
      if (subject !== "chinese" && subject !== "english") {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_SUBJECT_INVALID",
          "今日新词队列只支持语文或英语"
        );
      }
      const textbookId = explicitTextbookId(studentId, subject);
      if (!textbookId) {
        throw new VocabStoreError(
          400,
          "VOCAB_TEXTBOOK_REQUIRED",
          subject === "chinese"
            ? "家长尚未选择语文教材"
            : "家长尚未选择英语词书"
        );
      }
      const plan = trainingPlanData({
        studentId,
        subject,
        textbookId,
        todayKey
      });
      if (!plan.durationDays) {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_PLAN_REQUIRED",
          "请先设置这本教材的完成天数"
        );
      }
      for (const candidate of plan.todayItems) {
        const { row, location } = candidate;
        const item =
          candidate.item ||
          createItem({
            studentId,
            subject,
            termId: row.term_id,
            sourceOccurrenceId: row.occurrence_id
          }).item;
        const prompt = resolveDictationPrompt({
          subject,
          mode: resolvedMode,
          term:
            subject === "chinese"
              ? {
                  pinyinPrimary:
                    row.dictationPinyin ||
                    row.pinyin_in_book ||
                    row.pinyin_primary,
                  word: row.dictationWord || row.word
                }
              : {
                  term: row.word,
                  meaningZh: row.occurrence_meaning_zh || row.meaning_zh
                },
          occurrence:
            subject === "chinese"
              ? {
                  pinyinInBook:
                    row.dictationPinyin || row.pinyin_in_book
                }
              : undefined
        });
        const dictationWord =
          subject === "chinese" ? row.dictationWord || row.word : row.word;
        items.push({
          itemId: item.id,
          termId: item.termId,
          occurrenceId: location.occurrenceId,
          unitId: location.unitId,
          lessonId: location.lessonId,
          listType: location.listType,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt,
          prompt: prompt.prompt,
          answer: dictationWord,
          targetTerm:
            subject === "chinese"
              ? row.dictationTarget || row.word
              : row.word,
          display:
            subject === "chinese"
              ? row.dictationDisplay || row.word
              : row.word,
          grouped: subject === "chinese" && row.dictationGrouped === true,
          detail:
            subject === "chinese"
              ? row.dictationPinyin ||
                row.pinyin_in_book ||
                row.pinyin_primary ||
                ""
              : row.occurrence_phonetic || row.phonetic || "",
          meaning:
            subject === "chinese"
              ? row.meaning || ""
              : row.occurrence_meaning_zh || row.meaning_zh || ""
        });
      }
      return { subject, mode: resolvedMode, items };
    }
    if (scope === "review") {
      const reviewStatus = status || "active";
      const reviewItems = listItems({
        studentId,
        subject,
        status: reviewStatus,
        scope: "textbook",
        learned: true,
        due: reviewStatus === "active",
        todayKey
      });
      const plannedReviewItems =
        subject === "chinese"
          ? applyChineseDictationToItems(studentId, reviewItems)
          : reviewItems;
      for (const item of plannedReviewItems) {
        const dictationWord =
          subject === "chinese"
            ? item.dictationWord || item.term
            : item.term;
        items.push({
          itemId: item.id,
          termId: item.termId,
          occurrenceId: item.sourceOccurrenceId ?? null,
          unitId: item.unitId,
          lessonId: item.lessonId,
          listType: item.listType,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt,
          prompt: reviewPrompt(item, resolvedMode).prompt,
          answer: dictationWord || "",
          targetTerm:
            subject === "chinese"
              ? item.dictationTarget || item.term
              : item.term,
          display:
            subject === "chinese"
              ? item.dictationDisplay || item.term
              : item.term,
          grouped: subject === "chinese" && item.dictationGrouped === true,
          detail:
            subject === "chinese"
              ? item.dictationPinyin ||
                item.occurrencePinyin ||
                item.pinyin ||
                ""
              : item.phonetic || "",
          meaning: item.meaning || ""
        });
      }
      return { subject, mode: resolvedMode, status: reviewStatus, items };
    }
    if (unitId || lessonId) {
      const resolved = resolveTextbook(studentId, subject);
      const requestedRows = occurrenceRows({
        subject,
        unitId,
        lessonId,
        textbookId: resolved.textbookId
      });
      let rows = requestedRows;
      if (subject === "chinese") {
        const allRows = occurrenceRows({
          subject,
          textbookId: resolved.textbookId
        });
        const lesson = lessonId
          ? requireLesson(subject, lessonId, unitId)
          : null;
        const scopeRows = lesson
          ? allRows.filter((row) => row.unit_id === lesson.unit_id)
          : unitId
            ? allRows.filter((row) => row.unit_id === unitId)
            : allRows;
        const candidateRows = lessonId
          ? scopeRows.filter((row) => row.lesson_id === lessonId)
          : scopeRows;
        rows = planChineseDictationRows(scopeRows, candidateRows).planned;
      }
      for (const row of rows) {
        const term =
          subject === "chinese"
            ? {
                pinyinPrimary:
                  row.dictationPinyin ||
                  row.pinyin_in_book ||
                  row.pinyin_primary,
                word: row.dictationWord || row.word
              }
            : {
                term: row.word,
                meaningZh: row.meaning_zh
              };
        const prompt = resolveDictationPrompt({
          subject,
          mode: resolvedMode,
          term,
          occurrence:
            subject === "chinese"
              ? {
                  pinyinInBook:
                    row.dictationPinyin || row.pinyin_in_book
                }
              : undefined
        });
        items.push({
          itemId: itemIdForTerm({
            studentId,
            subject,
            termId: row.term_id,
            occurrenceId: row.occurrence_id
          }),
          occurrenceId: row.occurrence_id,
          termId: row.term_id,
          unitId: row.unit_id,
          lessonId: row.lesson_id,
          listType: row.list_type,
          position: row.position,
          prompt: prompt.prompt
        });
      }
      return { subject, mode: resolvedMode, items };
    }

    const due = dueItemRows(studentId, todayKey, subject);
    const queue = buildDailyReviewQueue({
      items: due,
      todayKey,
      dailyLimit: settings.dailyLimit
    });
    for (const item of queue.items) {
      const dictationWord =
        item.subject === "chinese"
          ? item.dictationWord || item.term
          : item.term;
      items.push({
        itemId: item.id,
        termId: item.termId,
        unitId: null,
        lessonId: null,
        intervalIndex: item.intervalIndex,
        dueAt: item.dueAt,
        prompt: reviewPrompt(item, resolvedMode).prompt,
        answer: dictationWord || "",
        targetTerm:
          item.subject === "chinese"
            ? item.dictationTarget || item.term
            : item.term,
        display:
          item.subject === "chinese"
            ? item.dictationDisplay || item.term
            : item.term,
        grouped: item.subject === "chinese" && item.dictationGrouped === true,
        detail:
          item.subject === "chinese"
            ? item.dictationPinyin ||
              item.occurrencePinyin ||
              item.pinyin ||
              ""
            : item.phonetic || "",
        meaning: item.meaning || ""
      });
    }
    return { subject, mode: resolvedMode, items };
  }

  function dictationAudioTerm(studentId, subject, itemId) {
    const item = mapItem(requireItem(studentId, itemId));
    if (
      subject !== "chinese" ||
      item.subject !== "chinese" ||
      item.kind !== "char"
    ) {
      return item.term;
    }
    const planned = applyChineseDictationToItems(studentId, [item])[0];
    return planned?.dictationWord || item.term;
  }

  return {
    getSettings,
    updateSettings,
    getTrainingPlan,
    saveTrainingPlan,
    listDictationItems,
    listTextbooks,
    listItems,
    getItem,
    findOrCreateZhTerm,
    findOrCreateEnTerm,
    findEnOccurrence,
    requireTextbook,
    ensureTextbookUnit,
    createEnglishWordbook,
    updateEnglishWordbook,
    deleteEnglishWordbook,
    requireUnit,
    requireLesson,
    requireTerm,
    requireSourceOccurrence,
    upsertZhOccurrence,
    upsertEnOccurrence,
    createItem,
    updateItem,
    deleteItem,
    reviewToday,
    listReviewDays,
    submitReviews,
    catalog,
    listOccurrences,
    listTextbookOccurrences,
    listTextbookOccurrencesPage,
    getOccurrence,
    updateOccurrence,
    deleteOccurrence,
    dictation,
    dictationAudioTerm
  };
}
