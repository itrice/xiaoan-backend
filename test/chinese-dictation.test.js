import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LearningRepository } from "../src/database.js";
import { migrateDatabase } from "../src/migrations.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { createLearningService } from "../src/learning/service.js";
import {
  loadChineseOccurrenceRows,
  planChineseDictationRows
} from "../src/vocab/chinese-dictation.js";
import { createVocabStore } from "../src/vocab/store.js";
import { importVocabCatalog } from "../scripts/import-vocab-catalog.mjs";

const timestamp = "2026-12-01T00:00:00.000Z";

function catalogWithFixedGroups() {
  return {
    meta: { reviewStatus: "self_reviewed" },
    textbooks: [
      {
        textbookKey: "test-zh-dictation",
        editionKey: "test",
        publisher: "测试出版社",
        edition: "测试版",
        grade: 6,
        semester: "upper",
        displayName: "测试语文教材",
        sourceKey: "test-zh-dictation",
        subject: "chinese",
        units: [
          {
            unitNo: 1,
            title: "第一单元",
            lessons: [
              { lessonNo: 1, title: "第一课" },
              { lessonNo: 2, title: "第二课" }
            ],
            entries: [
              {
                term: "力",
                kind: "char",
                pinyin: "lì",
                listType: "会写",
                lessonNo: 1,
                position: 1,
                dictationWord: "力量",
                dictationPinyin: "lì liàng"
              },
              {
                term: "尽力",
                kind: "word",
                pinyin: "jìn lì",
                listType: "词语",
                lessonNo: 2,
                position: 1
              },
              {
                term: "拜",
                kind: "char",
                pinyin: "bài",
                listType: "会写",
                lessonNo: 2,
                position: 2,
                dictationWord: "拜访",
                dictationPinyin: "bài fǎng"
              }
            ]
          },
          {
            unitNo: 2,
            title: "第二单元",
            lessons: [{ lessonNo: 1, title: "第三课" }],
            entries: [
              {
                term: "力",
                kind: "char",
                pinyin: "lì",
                listType: "会写",
                lessonNo: 1,
                position: 1,
                dictationWord: "力量",
                dictationPinyin: "lì liàng"
              }
            ]
          }
        ]
      }
    ]
  };
}

function withRepository(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-zh-dictation-")
  );
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    return callback(repository, directory);
  } finally {
    repository.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function addItem(repository, studentId, termId, subject = "chinese") {
  return Number(
    repository.db
      .prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?)`
      )
      .run(
        studentId,
        subject,
        termId,
        "2026-12-18",
        timestamp,
        timestamp
      ).lastInsertRowid
  );
}

test("固定组词规则只在同一教材同一单元内判定覆盖", () => {
  const scopeRows = [
    {
      occurrence_id: 1,
      term_id: 1,
      textbook_id: 1,
      unit_id: 10,
      word: "力",
      kind: "char",
      list_type: "会写",
      pinyin_primary: "lì",
      dictation_word: "力量",
      dictation_pinyin: "lì liàng"
    },
    {
      occurrence_id: 2,
      term_id: 2,
      textbook_id: 1,
      unit_id: 10,
      word: "尽力",
      kind: "word",
      list_type: "词语",
      pinyin_primary: "jìn lì"
    },
    {
      occurrence_id: 3,
      term_id: 3,
      textbook_id: 1,
      unit_id: 10,
      word: "拜",
      kind: "char",
      list_type: "会写",
      pinyin_primary: "bài",
      dictation_word: "拜访",
      dictation_pinyin: "bài fǎng"
    },
    {
      occurrence_id: 4,
      term_id: 4,
      textbook_id: 1,
      unit_id: 20,
      word: "拜见",
      kind: "word",
      list_type: "词语",
      pinyin_primary: "bài jiàn"
    }
  ];
  const plan = planChineseDictationRows(scopeRows);
  assert.deepEqual(
    plan.classifications.map((row) => [
      row.word,
      row.dictationSkipped,
      row.dictationWord,
      row.dictationDisplay
    ]),
    [
      ["力", true, "力", "力"],
      ["尽力", false, "尽力", "尽力"],
      ["拜", false, "拜访", "拜（拜访）"],
      ["拜见", false, "拜见", "拜见"]
    ]
  );
  assert.deepEqual(
    plan.planned.map((row) => row.word),
    ["尽力", "拜", "拜见"]
  );
});

test("组词缺失或未包含生字时回退为原生字，不随机组词", () => {
  const plan = planChineseDictationRows([
    {
      occurrence_id: 1,
      term_id: 1,
      textbook_id: 1,
      unit_id: 1,
      word: "力",
      kind: "char",
      list_type: "会写",
      pinyin_primary: "lì",
      dictation_word: "跑步"
    },
    {
      occurrence_id: 2,
      term_id: 2,
      textbook_id: 1,
      unit_id: 1,
      word: "水",
      kind: "char",
      list_type: "会写",
      pinyin_primary: "shuǐ",
      dictation_word: "",
      dictation_pinyin: ""
    }
  ]);
  assert.equal(plan.planned[0].dictationWord, "力");
  assert.equal(plan.planned[0].dictationDisplay, "力");
  assert.equal(plan.planned[0].dictationGrouped, false);
  assert.equal(plan.planned[1].dictationWord, "水");
  assert.equal(plan.planned[1].dictationGrouped, false);
});

test("语文导入持久化固定组词并校验格式", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateDatabase(db);
    const stats = importVocabCatalog(db, catalogWithFixedGroups());
    assert.equal(stats.occurrences, 4);
    const rows = db
      .prepare(
        `SELECT z.word, z.kind, o.unit_id, o.dictation_word, o.dictation_pinyin
         FROM zh_occurrences o
         JOIN zh_terms z ON z.id = o.term_id
         ORDER BY o.unit_id, o.position`
      )
      .all();
    const forceUnit1 = rows.filter(
      (row, index) => index < 3 && row.word === "力"
    )[0];
    assert.equal(forceUnit1.dictation_word, "力量");
    assert.equal(forceUnit1.dictation_pinyin, "lì liàng");
    const forceUnit2 = rows.filter((row) => row.word === "力")[1];
    assert.equal(forceUnit2.dictation_word, "力量");

    const invalid = catalogWithFixedGroups();
    invalid.textbooks[0].units[0].entries[0].dictationWord = "跑步";
    invalid.textbooks[0].units[0].entries[0].dictationPinyin = "pǎo bù";
    assert.throws(
      () => importVocabCatalog(db, invalid),
      /固定组词必须包含该生字/
    );
  } finally {
    db.close();
  }
});

test("当前人教版六上所有未覆盖生字都有固定组词且覆盖生字会被跳过", () => {
  const catalog = JSON.parse(
    fs.readFileSync(
      path.resolve("data/vocab/pep-zh-6-upper.json"),
      "utf8"
    )
  );
  const entries = catalog.textbooks.flatMap((textbook) =>
    textbook.units.flatMap((unit) =>
      unit.entries.map((entry) => ({
        ...entry,
        textbookKey: textbook.textbookKey,
        unitNo: unit.unitNo
      }))
    )
  );
  const rows = entries.map((entry, index) => ({
    occurrence_id: index + 1,
    term_id: index + 1,
    textbook_id: 1,
    unit_id: Number(entry.unitNo),
    word: entry.term,
    kind: entry.kind,
    list_type: entry.listType,
    pinyin_primary: entry.pinyin,
    pinyin_in_book: entry.pinyinInBook,
    dictation_word: entry.dictationWord || "",
    dictation_pinyin: entry.dictationPinyin || ""
  }));
  const plan = planChineseDictationRows(rows);
  const charRows = rows.filter((row) => row.kind === "char");
  const covered = plan.classifications.filter(
    (row) => row.kind === "char" && row.dictationSkipped
  );
  const grouped = plan.planned.filter(
    (row) => row.kind === "char" && row.dictationGrouped
  );
  assert.equal(charRows.length, 180);
  assert.equal(covered.length, 82);
  assert.equal(grouped.length, 98);
  assert.ok(
    grouped.every(
      (row) =>
        row.dictationWord.includes(row.word) &&
        row.dictationDisplay === `${row.word}（${row.dictationWord}）` &&
        row.dictationPinyin
    )
  );
});

test("旧字词听写接口跳过同单元已覆盖生字并使用固定组词", () => {
  withRepository((repository) => {
    const student = repository.getStudent();
    importVocabCatalog(repository.db, catalogWithFixedGroups());
    const textbook = repository.db
      .prepare(
        "SELECT id FROM textbooks WHERE textbook_key = 'test-zh-dictation'"
      )
      .get();
    repository.db
      .prepare(
        "UPDATE vocab_settings SET chinese_textbook_id = ? WHERE student_id = ?"
      )
      .run(textbook.id, student.id);
    const unit = repository.db
      .prepare(
        "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = 1"
      )
      .get(textbook.id);
    const store = createVocabStore(repository.db);
    store.getSettings(student.id);

    const unitDictation = store.dictation({
      studentId: student.id,
      subject: "chinese",
      unitId: unit.id,
      todayKey: "2026-12-18"
    });
    assert.deepEqual(
      unitDictation.items.map((item) => item.prompt),
      ["jìn lì", "bài fǎng"]
    );
    assert.equal(JSON.stringify(unitDictation).includes("力"), false);

    const charTerm = repository.db
      .prepare("SELECT id FROM zh_terms WHERE word = '拜'")
      .get();
    const itemId = addItem(repository, student.id, charTerm.id);
    assert.equal(
      store.dictationAudioTerm(student.id, "chinese", itemId),
      "拜访"
    );
  });
});

test("已学字词查询返回固定组词展示并过滤同单元覆盖生字", () => {
  withRepository((repository) => {
    importVocabCatalog(repository.db, catalogWithFixedGroups());
    const student = repository.getStudent();
    const textbook = repository.db
      .prepare(
        "SELECT id FROM textbooks WHERE textbook_key = 'test-zh-dictation'"
      )
      .get();
    repository.db
      .prepare(
        "UPDATE vocab_settings SET chinese_textbook_id = ? WHERE student_id = ?"
      )
      .run(textbook.id, student.id);
    const terms = repository.db
      .prepare(
        "SELECT id, word FROM zh_terms WHERE word IN ('力', '尽力', '拜')"
      )
      .all();
    const byWord = new Map(terms.map((row) => [row.word, row.id]));
    for (const word of ["力", "尽力", "拜"]) {
      const itemId = addItem(repository, student.id, byWord.get(word));
      repository.db
        .prepare(
          "UPDATE vocab_items SET last_reviewed_at = ?, due_at = ? WHERE id = ?"
        )
        .run(timestamp, "2026-12-18", itemId);
    }

    const store = createVocabStore(repository.db);
    const learned = store.listItems({
      studentId: student.id,
      subject: "chinese",
      status: "active",
      scope: "textbook",
      learned: true,
      paginate: true,
      page: 1,
      pageSize: 20
    });
    assert.equal(learned.total, 2);
    assert.deepEqual(
      learned.items.map((item) => ({
        term: item.term,
        word: item.word,
        pinyin: item.pinyin,
        targetTerm: item.targetTerm,
        dictationWord: item.dictationWord,
        dictationDisplay: item.dictationDisplay,
        dictationGrouped: item.dictationGrouped
      })),
      [
        {
          term: "尽力",
          word: "尽力",
          pinyin: "jìn lì",
          targetTerm: "尽力",
          dictationWord: "尽力",
          dictationDisplay: "尽力",
          dictationGrouped: false
        },
        {
          term: "拜",
          word: "拜（拜访）",
          pinyin: "bài fǎng",
          targetTerm: "拜",
          dictationWord: "拜访",
          dictationDisplay: "拜（拜访）",
          dictationGrouped: true
        }
      ]
    );
  });
});

test("M1 语文听写会话过滤覆盖生字并用固定组词授权音频和判题", () => {
  withRepository((repository) => {
    importVocabCatalog(repository.db, catalogWithFixedGroups());
    const family = repository.getDefaultFamily();
    const student = repository.getStudent();
    const textbook = repository.db
      .prepare(
        "SELECT id FROM textbooks WHERE textbook_key = 'test-zh-dictation'"
      )
      .get();
    repository.db
      .prepare(
        `INSERT INTO vocab_settings (
          student_id, daily_limit, english_mode, chinese_textbook_id, updated_at
        ) VALUES (?, 25, 'zh_to_en', ?, ?)
        ON CONFLICT(student_id) DO UPDATE SET
          chinese_textbook_id = excluded.chinese_textbook_id`
      )
      .run(student.id, textbook.id, timestamp);
    const terms = repository.db
      .prepare(
        "SELECT id, word FROM zh_terms WHERE word IN ('力', '尽力', '拜')"
      )
      .all();
    const byWord = new Map(terms.map((row) => [row.word, row.id]));
    for (const word of ["力", "尽力", "拜"]) {
      addItem(repository, student.id, byWord.get(word));
    }
    const context = createTenantContext({
      familyId: family.id,
      studentId: student.id,
      role: "guardian",
      source: "parent_session",
      userId: null
    });
    const service = createLearningService({
      repository,
      clock: () => new Date("2026-12-18T02:00:00.000Z")
    });
    const created = service.createSession(context, {
      kind: "dictation",
      subject: "chinese",
      requestId: "zh-fixed-group-1"
    });
    assert.equal(created.progress.total, 2);
    assert.equal(created.task.taskKind, "dictation_new");
    assert.deepEqual(created.task.presentation.dictationCue, {
      type: "pinyin",
      text: "jìn lì"
    });
    assert.equal(Object.hasOwn(created.task.presentation, "answer"), false);
    const audio = service.authorizeAudio(
      context,
      created.task.presentation.audioId
    );
    assert.equal(audio.term, "尽力");

    const next = service.appendEvent(context, created.session.id, {
      eventId: "evt-zh-group-next-1",
      kind: "next_item"
    });
    assert.deepEqual(next.task.presentation.dictationCue, {
      type: "pinyin",
      text: "bài fǎng"
    });
    assert.equal(next.allowedActions.includes("submit_answer"), false);
    assert.throws(
      () =>
        service.appendEvent(context, created.session.id, {
          eventId: "evt-zh-group-reveal-before-complete",
          kind: "reveal_answer"
        }),
      (error) =>
        error.status === 409 &&
        error.code === "LEARNING_DICTATION_NOT_COMPLETED"
    );
    const grading = service.appendEvent(context, created.session.id, {
      eventId: "evt-zh-group-begin-grading",
      kind: "begin_grading"
    });
    assert.equal(next.task.presentation.audioId === audio.audioId, false);
    assert.equal(grading.task.presentation.answer, "尽力");
    assert.equal(grading.dictationFlow.currentIndex, 0);

    const corrected = service.appendEvent(context, created.session.id, {
      eventId: "evt-zh-group-submit-1",
      kind: "submit_answer",
      payload: {
        source: "device",
        answerMode: "typed",
        answer: "尽力",
        result: "correct"
      }
    });
    assert.equal(corrected.result.correct, true);
    assert.equal(corrected.result.confidence, "self_reported");
    assert.equal(corrected.task.contentType, "vocabulary");
    assert.equal(corrected.task.taskKind, "dictation_new");
    assert.equal(corrected.task.presentation.answer, "拜（拜访）");
    assert.equal(corrected.task.presentation.targetTerm, "拜");
    assert.equal(corrected.task.presentation.dictationWord, "拜访");
    assert.equal(corrected.task.presentation.phonetic, "bài fǎng");
    assert.equal(corrected.dictationFlow.phase, "grading");
    assert.equal(corrected.dictationFlow.pendingRetryCount, 0);

    const retry = service.appendEvent(context, created.session.id, {
      eventId: "evt-zh-group-submit-2",
      kind: "submit_answer",
      payload: {
        source: "device",
        answerMode: "typed",
        answer: "拜访",
        result: "incorrect"
      }
    });
    assert.equal(retry.result.correct, false);
    assert.equal(retry.task.taskKind, "dictation_repair");
    const repairAudio = service.authorizeAudio(
      context,
      retry.task.presentation.audioId
    );
    assert.equal(repairAudio.term, "拜访");
  });
});

test("加载教材 occurrence 时包含固定组词字段", () => {
  const db = new DatabaseSync(":memory:");
  try {
    migrateDatabase(db);
    importVocabCatalog(db, catalogWithFixedGroups());
    const textbook = db
      .prepare(
        "SELECT id FROM textbooks WHERE textbook_key = 'test-zh-dictation'"
      )
      .get();
    const rows = loadChineseOccurrenceRows(db, textbook.id);
    const force = rows.find((row) => row.word === "力");
    assert.equal(force.dictation_word, "力量");
    assert.equal(force.dictation_pinyin, "lì liàng");
  } finally {
    db.close();
  }
});

