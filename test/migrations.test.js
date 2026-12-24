import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LearningRepository } from "../src/database.js";
import {
  BASELINE_SCHEMA_SQL,
  SCHEMA_MIGRATIONS,
  getSchemaVersion,
  migrateDatabase
} from "../src/migrations.js";

function withTemporaryDirectory(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-migrations-")
  );
  try {
    return callback(directory);
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      // Windows 上未关闭的 SQLite 句柄会阻止清理；保留原始断言错误。
    }
  }
}

function createLegacyDatabase(filePath) {
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(BASELINE_SCHEMA_SQL);
  db.prepare(
    "INSERT INTO students (name, grade, created_at) VALUES (?, ?, ?)"
  ).run("旧版学生", 6, "2026-01-01T00:00:00.000Z");
  db.prepare(
    "INSERT INTO knowledge_points (name, position) VALUES (?, ?)"
  ).run("百分数", 0);
  db.prepare(
    `INSERT INTO mistakes (
      student_id, question, student_answer, correct_answer, analysis,
      knowledge_point, error_type, hint, method_steps, common_errors,
      diagnosis, status, consecutive_correct, attempt_count, due_at,
      last_reviewed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    1,
    "一件商品原价 100 元，涨价 20% 后是多少元？",
    "100元",
    "120元",
    "",
    "百分数",
    "单位“1”找错",
    "先求涨价部分",
    '["步骤一","步骤二","步骤三"]',
    '["单位“1”找错"]',
    "旧版诊断",
    "practicing",
    1,
    2,
    null,
    null,
    "2026-01-01T00:00:00.000Z",
    "2026-01-02T00:00:00.000Z"
  );
  db.prepare(
    `INSERT INTO attempts
     (mistake_id, answer, is_correct, feedback, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    1,
    "100元",
    0,
    "需要先计算涨价部分",
    "2026-01-02T00:00:00.000Z"
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mistake_id INTEGER REFERENCES mistakes(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('question', 'part', 'draft', 'answer')),
      storage_key TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK (byte_size > 0),
      width INTEGER NOT NULL CHECK (width > 0),
      height INTEGER NOT NULL CHECK (height > 0),
      sha256 TEXT NOT NULL,
      original_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
  const insertAttachment = db.prepare(
    `INSERT INTO attachments (
      mistake_id, kind, storage_key, mime_type, byte_size, width, height,
      sha256, original_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertAttachment.run(
    1,
    "question",
    "legacy-bound.jpg",
    "image/jpeg",
    4,
    2,
    2,
    "a".repeat(64),
    "旧题图.jpg",
    "2026-01-02T00:00:00.000Z"
  );
  insertAttachment.run(
    null,
    "draft",
    "legacy-draft.jpg",
    "image/jpeg",
    3,
    2,
    2,
    "b".repeat(64),
    "旧草稿图.jpg",
    "2026-01-02T00:00:00.000Z"
  );
  db.close();
}

test("新数据库建立版本化迁移记录并初始化基线数据", () => {
  const repository = new LearningRepository();

  assert.equal(repository.getSchemaVersion(), 42);
  assert.equal(repository.lastBackupPath, null);
  assert.equal(repository.getStudent().name, "六年级同学");
  assert.equal(repository.getDefaultFamily().name, "我的家庭");
  assert.equal(repository.getStudent().familyId, repository.getDefaultFamily().id);
  assert.equal(repository.getKnowledgePoints().length, 12);

  const migrations = repository.db
    .prepare(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version"
    )
    .all();
  assert.deepEqual(
    migrations.map((migration) => migration.name),
    [
      "baseline_learning_schema",
      "agent_learning_records",
      "tooling_contract",
      "mistake_editing",
      "multi_part_questions",
      "attempt_evaluations",
      "knowledge_base",
      "mastery_evidence_and_spaced_review",
      "legacy_mastery_evidence_backfill",
      "image_attachments",
      "image_crops",
      "textbook_switching",
      "curriculum_unit_numbering",
      "question_bank_compatibility",
      "ocr_scan_candidates",
      "multi_question_scan",
      "vocab_dictation_schedule",
      "vocab_textbook_settings",
      "vocab_wordbook_import",
      "vocab_wordbook_training_plan",
      "vocab_item_unknown_status",
      "question_tags_normalized_index",
      "question_multisubject_subject",
      "question_intake_ocr_agent",
      "question_scan_async",
      "question_basic_types_and_groups",
      "multi_family_tenant_foundation",
      "family_auth_management",
      "m11_acceptance_fixes",
      "m11_import_idempotency_scope",
      "m11_device_binding",
      "m11_child_context",
      "m1_learning_core",
      "m1_learning_pages",
      "m2_companion_memories",
      "zh_dictation_groups",
      "m1_math_flow_and_device_claims",
      "m1_result_pages",
      "platform_operator_controls",
      "device_cache_epoch",
      "vocab_training_plan_modes",
      "m1_dictation_flow"
    ]
  );
  assert.equal(migrations[0].checksum.length, 64);
  assert.equal(migrations[1].checksum.length, 64);
  assert.equal(migrations[2].checksum.length, 64);
  assert.equal(migrations[3].checksum.length, 64);
  assert.equal(migrations[4].checksum.length, 64);
  assert.equal(migrations[5].checksum.length, 64);
  assert.equal(migrations[6].checksum.length, 64);
  assert.equal(migrations[7].checksum.length, 64);
  assert.equal(migrations[8].checksum.length, 64);
  assert.equal(migrations[9].checksum.length, 64);
  assert.equal(migrations[10].checksum.length, 64);
  assert.equal(migrations[11].checksum.length, 64);
  assert.equal(migrations[12].checksum.length, 64);
  assert.equal(migrations[13].checksum.length, 64);
  assert.equal(migrations[14].checksum.length, 64);
  assert.equal(migrations[15].checksum.length, 64);
  assert.equal(migrations[16].checksum.length, 64);
  assert.equal(migrations[17].checksum.length, 64);
  assert.equal(migrations[18].checksum.length, 64);
  assert.equal(migrations[19].checksum.length, 64);
  assert.equal(migrations[20].checksum.length, 64);
  assert.equal(migrations[21].checksum.length, 64);
  assert.equal(migrations[22].checksum.length, 64);
  assert.equal(migrations[23].checksum.length, 64);
  assert.equal(migrations[24].checksum.length, 64);
  assert.equal(migrations[25].checksum.length, 64);
  assert.equal(migrations[26].checksum.length, 64);
  assert.equal(migrations[27].checksum.length, 64);
  assert.equal(migrations[28].checksum.length, 64);
  assert.equal(migrations[29].checksum.length, 64);
  assert.equal(migrations[30].checksum.length, 64);
  assert.equal(migrations[31].checksum.length, 64);
  assert.equal(migrations[32].checksum.length, 64);
  assert.equal(migrations[33].checksum.length, 64);
  assert.equal(migrations[34].checksum.length, 64);
  assert.equal(migrations[35].checksum.length, 64);
  assert.equal(migrations[36].checksum.length, 64);
  assert.equal(migrations[37].checksum.length, 64);
  assert.equal(migrations[38].checksum.length, 64);
  assert.equal(migrations[39].checksum.length, 64);
  assert.equal(migrations[40].checksum.length, 64);
  assert.equal(
    Number(repository.db.prepare("PRAGMA user_version").get().user_version),
    42
  );

  for (const table of [
    "agent_runs",
    "diagnoses",
    "hint_events",
    "review_schedule",
    "mastery_evidence",
    "tool_calls",
    "llm_calls",
    "mistake_drafts",
    "mistake_edits",
    "mistake_parts",
    "accepted_answers",
    "attempt_part_results",
    "attempt_evaluations",
    "knowledge_sources",
    "knowledge_chunks",
    "knowledge_reviews",
    "attachment_crops",
    "vocab_training_plans",
    "learning_page_grants"
  ]) {
    assert.ok(
      repository.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
        )
        .get(table),
      `缺少 ${table} 表`
    );
  }

  const attemptColumns = new Set(
    repository.db
      .prepare('PRAGMA table_info("attempts")')
      .all()
      .map((column) => column.name)
  );
  for (const column of [
    "outcome",
    "hint_level",
    "independent",
    "evaluation_source",
    "agent_run_id"
  ]) {
    assert.ok(attemptColumns.has(column), `attempts 缺少 ${column}`);
  }

  const vocabSettingsColumns = new Set(
    repository.db
      .prepare('PRAGMA table_info("vocab_settings")')
      .all()
      .map((column) => column.name)
  );
  for (const column of ["chinese_textbook_id", "english_textbook_id"]) {
    assert.ok(
      vocabSettingsColumns.has(column),
      `vocab_settings 缺少 ${column}`
    );
  }
  const enOccurrenceColumns = new Set(
    repository.db
      .prepare('PRAGMA table_info("en_occurrences")')
      .all()
      .map((column) => column.name)
  );
  for (const column of [
    "meaning_zh",
    "phonetic_in_book",
    "pos_in_book",
    "example_en_in_book",
    "example_zh_in_book"
  ]) {
    assert.ok(enOccurrenceColumns.has(column), `en_occurrences 缺少 ${column}`);
  }
  const enTermColumns = new Set(
    repository.db
      .prepare('PRAGMA table_info("en_terms")')
      .all()
      .map((column) => column.name)
  );
  for (const column of ["example_en", "example_zh"]) {
    assert.ok(enTermColumns.has(column), `en_terms 缺少 ${column}`);
  }
  repository.close();
});

test("旧数据库自动升级、创建校验备份并保留学习记录", () => {
  withTemporaryDirectory((directory) => {
    const databasePath = path.join(directory, "learning.sqlite");
    createLegacyDatabase(databasePath);

    const repository = new LearningRepository(databasePath);
    assert.equal(repository.getSchemaVersion(), 42);
    assert.ok(repository.lastBackupPath);
    assert.equal(fs.existsSync(repository.lastBackupPath), true);
    assert.equal(repository.getDefaultFamily().name, "我的家庭");
    assert.equal(repository.getStudent().familyId, repository.getDefaultFamily().id);
    assert.equal(fs.existsSync(`${repository.lastBackupPath}-wal`), false);
    assert.equal(fs.existsSync(`${repository.lastBackupPath}-shm`), false);

    const mistakes = repository.listMistakes();
    assert.equal(mistakes.length, 1);
    assert.equal(mistakes[0].status, "practicing");
    assert.equal(mistakes[0].consecutiveCorrect, 1);
    const migratedMistake = repository.getMistake(mistakes[0].id, {
      includeSolution: true
    });
    assert.equal(migratedMistake.questionType, "general");
    assert.equal(migratedMistake.calculationLayout, null);
    assert.equal(migratedMistake.parts.length, 1);
    assert.deepEqual(migratedMistake.parts[0].acceptedAnswers, ["120元"]);
    assert.equal(
      repository.db
        .prepare("SELECT COUNT(*) AS count FROM attempt_part_results")
        .get().count,
      1
    );
    const migratedAttempt = repository.db
      .prepare(
        "SELECT outcome, hint_level, independent, evaluation_source FROM attempts"
      )
      .get();
    assert.equal(migratedAttempt.outcome, "incorrect");
    assert.equal(migratedAttempt.hint_level, null);
    assert.equal(migratedAttempt.independent, null);
    assert.equal(migratedAttempt.evaluation_source, "legacy_rule");

    const backup = new DatabaseSync(repository.lastBackupPath, {
      readOnly: true
    });
    try {
      assert.equal(
        backup.prepare("SELECT COUNT(*) AS count FROM mistakes").get().count,
        1
      );
      assert.equal(backup.prepare("PRAGMA quick_check").get().quick_check, "ok");
    } finally {
      backup.close();
    }

    repository.close();
    const reopened = new LearningRepository(databasePath);
    assert.equal(reopened.lastBackupPath, null);
    assert.equal(reopened.getSchemaVersion(), 42);
    assert.equal(reopened.listMistakes().length, 1);
    assert.equal(
      reopened.db
        .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
        .get().count,
      42
    );

    try {
      const defaultFamilyId = reopened.getDefaultFamily().id;
    const attachments = reopened.db
      .prepare("SELECT id, mistake_id, family_id FROM attachments ORDER BY id")
      .all();
    assert.equal(attachments.length, 2);
    assert.equal(
      attachments.filter((item) => item.family_id === defaultFamilyId).length,
      2
    );
    assert.equal(
      attachments.find((item) => item.mistake_id !== null)?.mistake_id,
      1
    );

    const questions = reopened.db
      .prepare(
        `SELECT id, scope, owner_family_id, status, current_version_id
         FROM questions ORDER BY id`
      )
      .all();
    assert.equal(questions.length, 1);
    assert.equal(questions[0].scope, "family");
    assert.equal(questions[0].owner_family_id, defaultFamilyId);
    assert.equal(questions[0].status, "published");
    assert.ok(questions[0].current_version_id);

    const versions = reopened.db
      .prepare(
        `SELECT question_id, version_no, content_json, source_json
         FROM question_versions ORDER BY version_no`
      )
      .all();
    assert.equal(versions.length, 1);
    assert.equal(versions[0].question_id, questions[0].id);
    assert.equal(versions[0].version_no, 1);
    assert.match(versions[0].content_json, /涨价 20%/);
    assert.equal(versions[0].source_json, "{}");

    const items = reopened.db
      .prepare(
        `SELECT family_id, student_id, question_id, question_version_id
         FROM student_question_items`
      )
      .all();
    assert.equal(items.length, 1);
    assert.equal(items[0].family_id, defaultFamilyId);
    assert.equal(items[0].student_id, reopened.getStudent().id);
    assert.equal(items[0].question_id, questions[0].id);
    assert.equal(items[0].question_version_id, questions[0].current_version_id);

      const mistakeLink = reopened.db
        .prepare(
          "SELECT question_id, question_version_id FROM mistakes WHERE id = 1"
        )
        .get();
      assert.equal(mistakeLink.question_id, questions[0].id);
      assert.equal(
        mistakeLink.question_version_id,
        questions[0].current_version_id
      );
    } finally {
      reopened.close();
    }
  });
});

test("已有 v1 数据库可以增量升级到最新版本", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: [SCHEMA_MIGRATIONS[0]] });
  assert.equal(getSchemaVersion(db), 1);

  const result = migrateDatabase(db);
  assert.equal(result.fromVersion, 1);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("agent_runs").name,
    "agent_runs"
  );
  db.close();
});

test("已有训练计划升级到 v41 后默认保留按完成天数模式", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = OFF;");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 40) });
  const timestamp = "2026-12-18T00:00:00.000Z";
  db.prepare(
    `INSERT INTO vocab_training_plans (
       student_id, textbook_id, started_on, duration_days, created_at, updated_at
     ) VALUES (1, 1, '2026-12-18', 30, ?, ?)`
  ).run(timestamp, timestamp);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  const plan = db
    .prepare(
      `SELECT plan_mode, daily_new_count, duration_days
       FROM vocab_training_plans`
    )
    .get();
  assert.equal(plan.plan_mode, "duration");
  assert.equal(plan.daily_new_count, null);
  assert.equal(plan.duration_days, 30);
  db.close();
});

test("已有 v2 数据库可以增量升级到最新数据模型", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 2) });
  assert.equal(getSchemaVersion(db), 2);

  const result = migrateDatabase(db);
  assert.equal(result.fromVersion, 2);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  const toolColumns = new Set(
    db
      .prepare('PRAGMA table_info("tool_calls")')
      .all()
      .map((column) => column.name)
  );
  assert.ok(toolColumns.has("idempotency_key"));
  assert.ok(toolColumns.has("updated_at"));
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("mistake_drafts").name,
    "mistake_drafts"
  );
  db.close();
});

test("已有 v3 数据库可以增量升级到最新数据模型", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 3) });
  assert.equal(getSchemaVersion(db), 3);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  const mistakeColumns = new Set(
    db
      .prepare('PRAGMA table_info("mistakes")')
      .all()
      .map((column) => column.name)
  );
  assert.ok(mistakeColumns.has("revision"));
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("mistake_edits").name,
    "mistake_edits"
  );
  db.close();
});

test("已有 v4 数据库可以增量升级到最新模型", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 4) });
  assert.equal(getSchemaVersion(db), 4);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("mistake_parts").name,
    "mistake_parts"
  );
  db.close();
});

test("已有 v5 数据库可以增量升级到最新模型", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 5) });
  assert.equal(getSchemaVersion(db), 5);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("attempt_evaluations").name,
    "attempt_evaluations"
  );
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("knowledge_chunks").name,
    "knowledge_chunks"
  );
  db.close();
});

test("已有 v6 数据库可以增量升级到 v9 掌握证据模型", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 6) });
  assert.equal(getSchemaVersion(db), 6);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  assert.deepEqual(result.appliedVersions, [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("knowledge_sources").name,
    "knowledge_sources"
  );
  db.close();
});

test("v7 零作答旧题升级后补齐掌握证据且不重复回填", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 7) });
  assert.equal(getSchemaVersion(db), 7);

  let studentId = db.prepare("SELECT id FROM students LIMIT 1").get()?.id;
  if (!studentId) {
    studentId = Number(
      db
        .prepare(
          "INSERT INTO students (name, grade, created_at) VALUES (?, ?, ?)"
        )
        .run("迁移学生", 6, "2026-01-01T00:00:00.000Z").lastInsertRowid
    );
  }
  let knowledgePoint = db
    .prepare("SELECT name FROM knowledge_points LIMIT 1")
    .get()?.name;
  if (!knowledgePoint) {
    knowledgePoint = "百分数";
    db.prepare(
      "INSERT INTO knowledge_points (name, position) VALUES (?, ?)"
    ).run(knowledgePoint, 0);
  }

  const insertMistake = db.prepare(
    `INSERT INTO mistakes (
      student_id, question, student_answer, correct_answer, analysis,
      knowledge_point, error_type, hint, method_steps, common_errors,
      diagnosis, status, consecutive_correct, attempt_count, due_at,
      last_reviewed_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const zeroAttemptId = Number(
    insertMistake.run(
      studentId,
      "从未作答的旧题",
      "",
      "120元",
      "",
      knowledgePoint,
      "单位“1”找错",
      "先找单位“1”",
      "[]",
      "[]",
      "旧诊断",
      "new",
      0,
      0,
      null,
      null,
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z"
    ).lastInsertRowid
  );
  const attemptedId = Number(
    insertMistake.run(
      studentId,
      "有历史作答的旧题",
      "100元",
      "120元",
      "",
      knowledgePoint,
      "单位“1”找错",
      "先找单位“1”",
      "[]",
      "[]",
      "旧诊断",
      "practicing",
      1,
      1,
      null,
      null,
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z"
    ).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO attempts
     (mistake_id, answer, is_correct, feedback, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    attemptedId,
    "100元",
    0,
    "需要先计算涨价部分",
    "2026-01-02T00:00:00.000Z"
  );

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  const zeroEvidence = db
    .prepare(
      `SELECT evidence_type, attempt_id, previous_status, next_status
       FROM mastery_evidence WHERE mistake_id = ? ORDER BY id`
    )
    .all(zeroAttemptId);
  assert.equal(zeroEvidence.length, 1);
  assert.equal(zeroEvidence[0].evidence_type, "legacy_seed");
  assert.equal(zeroEvidence[0].attempt_id, null);
  assert.equal(zeroEvidence[0].previous_status, "");
  assert.equal(zeroEvidence[0].next_status, "new");

  const attemptedEvidence = db
    .prepare(
      `SELECT evidence_type, attempt_id FROM mastery_evidence
       WHERE mistake_id = ? ORDER BY id`
    )
    .all(attemptedId);
  assert.equal(attemptedEvidence.length, 1);
  assert.equal(attemptedEvidence[0].evidence_type, "legacy_backfill");
  assert.ok(attemptedEvidence[0].attempt_id);
  assert.equal(
    db
      .prepare(
        `SELECT COUNT(DISTINCT mistake_id) AS count FROM mastery_evidence`
      )
      .get().count,
    2
  );

  const rerun = migrateDatabase(db);
  assert.deepEqual(rerun.appliedVersions, []);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM mastery_evidence")
      .get().count,
    2
  );
  db.close();
});

test("迁移失败会回滚数据变更且不记录版本", () => {
  const db = new DatabaseSync(":memory:");
  const failingMigrations = [
    {
      version: 1,
      name: "failing_migration",
      checksumSource: "failing_migration_v1",
      up(database) {
        database.exec("CREATE TABLE partial_change (id INTEGER PRIMARY KEY);");
        throw new Error("模拟迁移失败");
      }
    }
  ];

  assert.throws(
    () => migrateDatabase(db, { migrations: failingMigrations }),
    /执行失败/
  );
  assert.equal(getSchemaVersion(db), 0);
  assert.equal(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get("partial_change"),
    undefined
  );
  db.close();
});

test("检测已执行迁移被修改和未知的未来版本", () => {
  const db = new DatabaseSync(":memory:");
  migrateDatabase(db);
  db.prepare(
    "UPDATE schema_migrations SET checksum = ? WHERE version = 1"
  ).run("tampered");
  assert.throws(() => migrateDatabase(db), /已执行内容被修改/);
  db.close();

  const futureDb = new DatabaseSync(":memory:");
  futureDb.exec("PRAGMA user_version = 99;");
  assert.throws(
    () => migrateDatabase(futureDb),
    /高于当前程序支持的版本/
  );
  futureDb.close();
});

test("v30 回填旧导入批次的家庭与孩子归属，并按孩子隔离幂等键", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 29) });

  const timestamp = "2026-12-14T00:00:00.000Z";
  const familyA = Number(
    db
      .prepare(
        `INSERT INTO families (name, status, timezone, created_at, updated_at)
         VALUES ('回填家庭 A', 'active', 'Asia/Shanghai', ?, ?)`
      )
      .run(timestamp, timestamp).lastInsertRowid
  );
  const familyB = Number(
    db
      .prepare(
        `INSERT INTO families (name, status, timezone, created_at, updated_at)
         VALUES ('回填家庭 B', 'active', 'Asia/Shanghai', ?, ?)`
      )
      .run(timestamp, timestamp).lastInsertRowid
  );
  const studentA = Number(
    db
      .prepare(
        `INSERT INTO students (name, grade, created_at, family_id)
         VALUES ('回填孩子 A', 5, ?, ?)`
      )
      .run(timestamp, familyA).lastInsertRowid
  );
  const studentB = Number(
    db
      .prepare(
        `INSERT INTO students (name, grade, created_at, family_id)
         VALUES ('回填孩子 B', 6, ?, ?)`
      )
      .run(timestamp, familyB).lastInsertRowid
  );
  const scanA = Number(
    db
      .prepare(
        `INSERT INTO question_scan_tasks (
          student_id, subject, status, stage, created_at, updated_at,
          expires_at
        ) VALUES (?, 'math', 'ready', 'complete', ?, ?, ?)`
      )
      .run(studentA, timestamp, timestamp, "2027-01-01T00:00:00.000Z")
      .lastInsertRowid
  );
  db.prepare(
    `INSERT INTO question_scan_import_batches (
      scan_task_id, idempotency_key, request_json, response_json, status,
      created_at, updated_at, completed_at
    ) VALUES (?, 'legacy-import-key', '{"candidateIds":[1]}', '{}',
      'in_progress', ?, ?, NULL)`
  ).run(scanA, timestamp, timestamp);

  const result = migrateDatabase(db);
  assert.equal(result.toVersion, 42);
  const batch = db
    .prepare(
      `SELECT family_id, student_id FROM question_scan_import_batches
       WHERE idempotency_key = 'legacy-import-key'`
    )
    .get();
  assert.equal(batch.family_id, familyA);
  assert.equal(batch.student_id, studentA);

  const scanB = Number(
    db
      .prepare(
        `INSERT INTO question_scan_tasks (
          student_id, subject, status, stage, created_at, updated_at,
          expires_at
        ) VALUES (?, 'math', 'ready', 'complete', ?, ?, ?)`
      )
      .run(studentB, timestamp, timestamp, "2027-01-01T00:00:00.000Z")
      .lastInsertRowid
  );
  db.prepare(
    `INSERT INTO question_scan_import_batches (
      scan_task_id, family_id, student_id, idempotency_key, request_json,
      response_json, status, created_at, updated_at, completed_at
    ) VALUES (?, ?, ?, 'legacy-import-key', '{"candidateIds":[2]}', '{}',
      'in_progress', ?, ?, NULL)`
  ).run(scanB, familyB, studentB, timestamp, timestamp);
  assert.equal(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM question_scan_import_batches
         WHERE idempotency_key = 'legacy-import-key'`
      )
      .get().count,
    2
  );
  db.close();
});
