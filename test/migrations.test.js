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

    assert.equal(repository.getSchemaVersion(), 49);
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
      "m1_dictation_flow",
      "m1_daily_learning_detail",
      "mistake_part_calculation_layout",
      "vocab_english_auto_wait_seconds",
      "vocab_chinese_auto_wait_seconds",
      "question_attachment_asset_roles",
      "m1_session_records_and_verification",
      "vocab_audio_generation"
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
  assert.equal(migrations[41].checksum.length, 64);
  assert.equal(migrations[42].checksum.length, 64);
  assert.equal(migrations[43].checksum.length, 64);
  assert.equal(migrations[44].checksum.length, 64);
  assert.equal(migrations[45].checksum.length, 64);
  assert.equal(migrations[46].checksum.length, 64);
  assert.equal(migrations[47].checksum.length, 64);
  assert.equal(
    Number(repository.db.prepare("PRAGMA user_version").get().user_version),
    49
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
    "learning_page_grants",
    "learning_task_snapshots",
    "learning_snapshot_assets",
    "learning_submitted_records",
    "learning_submitted_record_corrections",
    "learning_review_instances",
    "learning_cursor_revisions",
    "learning_session_records",
    "learning_session_record_items",
    "learning_session_verification_receipts",
    "vocab_audio_assets",
    "vocab_audio_jobs"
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
    assert.equal(repository.getSchemaVersion(), 49);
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
    assert.equal(reopened.getSchemaVersion(), 49);
    assert.equal(reopened.listMistakes().length, 1);
    assert.equal(
      reopened.db
        .prepare("SELECT COUNT(*) AS count FROM schema_migrations")
        .get().count,
      49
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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

test("已有训练计划升级到最新版本后默认保留按完成天数模式", () => {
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
  assert.equal(result.toVersion, 49);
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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
  assert.equal(result.toVersion, 49);
  assert.deepEqual(result.appliedVersions, [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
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
  assert.equal(result.toVersion, 49);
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
  assert.equal(result.toVersion, 49);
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

test("v42 旧证据升级到 v43 时按家庭时区补建缺失快照的已提交明细", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 42) });
  assert.equal(getSchemaVersion(db), 42);

  const familyId = Number(
    db.prepare("SELECT id FROM families ORDER BY id LIMIT 1").get().id
  );
  const studentId = Number(
    db
      .prepare(
        "SELECT id FROM students WHERE family_id = ? ORDER BY id LIMIT 1"
      )
      .get(familyId).id
  );
  db.prepare("UPDATE families SET timezone = ? WHERE id = ?").run(
    "America/Los_Angeles",
    familyId
  );
  const createdAt = "2026-12-17T00:00:00.000Z";
  const sessionId = "ses_legacy_daily_migration";
  const taskId = "task_legacy_daily_migration";
  db.prepare(
    `INSERT INTO learning_sessions (
      id, family_id, student_id, kind, subject, status, time_budget_seconds,
      current_task_id, policy_version, request_id, created_by_source,
      created_by_user_id, created_at, updated_at, expires_at, completed_at,
      focus_json
    ) VALUES (?, ?, ?, 'dictation', 'english', 'completed', 900, NULL,
      'm1-v2.0', 'legacy-daily-migration', 'web', NULL, ?, ?, ?, ?, '{}')`
  ).run(
    sessionId,
    familyId,
    studentId,
    createdAt,
    createdAt,
    "2026-12-19T00:00:00.000Z",
    createdAt
  );
  db.prepare(
    `INSERT INTO learning_tasks (
      id, session_id, family_id, student_id, position, task_kind,
      content_type, content_id, status, hint_level, answer_revealed,
      attempts_count, created_at, presented_at, completed_at,
      learning_phase, knowledge_point
    ) VALUES (?, ?, ?, ?, 0, 'dictation_review', 'vocabulary', 17,
      'completed', 0, 0, 1, ?, ?, ?, 'practice', '')`
  ).run(taskId, sessionId, familyId, studentId, createdAt, createdAt, createdAt);

  const insertEvidence = db.prepare(
    `INSERT INTO learning_evidence (
      event_id, session_id, task_id, family_id, student_id, subject,
      track_key, content_type, content_id, evidence_kind,
      submitted_answer, answer_mode, source, correct, independent,
      confidence, hint_level, answer_revealed, is_transfer, is_retention,
      error_category, previous_stage, next_stage, interval_days,
      policy_version, occurred_at, received_at
    ) VALUES (?, ?, ?, ?, ?, 'english', 'vocab:english:17',
      'vocabulary', 17, 'answer', '', ?, 'web', 1, 0, 'self_reported',
      0, 0, 0, 0, '', 'GUIDED', 'GUIDED', 1, 'm1-v2.0', ?, ?)`
  );
  insertEvidence.run(
    "evt_legacy_daily_before_midnight",
    sessionId,
    taskId,
    familyId,
    studentId,
    "paper_self_check",
    "2026-12-18T07:30:00.000Z",
    "2026-12-18T07:30:00.000Z"
  );
  insertEvidence.run(
    "evt_legacy_daily_after_midnight",
    sessionId,
    taskId,
    familyId,
    studentId,
    "trusted_review",
    "2026-12-18T08:30:00.000Z",
    "2026-12-18T08:30:00.000Z"
  );

  const result = migrateDatabase(db, {
    migrations: SCHEMA_MIGRATIONS.slice(0, 43)
  });
  assert.equal(result.fromVersion, 42);
  assert.equal(result.toVersion, 43);
  assert.deepEqual(result.appliedVersions, [43]);
  assert.equal(getSchemaVersion(db), 43);
  const evidenceColumns = new Set(
    db
      .prepare('PRAGMA table_info("learning_evidence")')
      .all()
      .map((column) => column.name)
  );
  for (const column of [
    "verification",
    "assistance",
    "operator_role",
    "operator_user_id"
  ]) {
    assert.equal(evidenceColumns.has(column), true);
  }

  const records = db
    .prepare(
      `SELECT record_id, source_event_id, learning_date, time_zone,
              submitted_at, snapshot_task_id, snapshot_status,
              verification, answer_mode, task_source
       FROM learning_submitted_records
       WHERE family_id = ? AND student_id = ?
       ORDER BY submitted_at`
    )
    .all(familyId, studentId);
  assert.equal(records.length, 2);
  assert.deepEqual(
    records.map((record) => record.learning_date),
    ["2026-12-17", "2026-12-18"]
  );
  assert.deepEqual(
    records.map((record) => record.time_zone),
    ["America/Los_Angeles", "America/Los_Angeles"]
  );
  assert.ok(records.every((record) => record.snapshot_task_id === null));
  assert.ok(records.every((record) => record.snapshot_status === "unavailable"));
  assert.deepEqual(
    records.map((record) => record.verification),
    ["legacy_paper_self_check", "legacy_trusted_review"]
  );
  assert.ok(records.every((record) => record.task_source === "review"));
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM learning_task_snapshots WHERE task_id = ?"
      )
      .get(taskId).count,
    0,
    "迁移不能从当前题库或任务补造历史题面"
  );

  const rerun = migrateDatabase(db, {
    migrations: SCHEMA_MIGRATIONS.slice(0, 43)
  });
  assert.deepEqual(rerun.appliedVersions, []);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) AS count FROM learning_submitted_records")
      .get().count,
    2
  );
  db.close();
});

test("v43 旧小问升级到 v44 只增加可选计算形式且不回填旧数据", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, { migrations: SCHEMA_MIGRATIONS.slice(0, 43) });
    assert.equal(getSchemaVersion(db), 43);

    const timestamp = "2026-12-18T00:00:00.000Z";
    const studentId = Number(
      db.prepare("SELECT id FROM students ORDER BY id LIMIT 1").get().id
    );
    const mistakeId = Number(
      db
        .prepare(
          `INSERT INTO mistakes (
            student_id, subject, question, correct_answer, knowledge_point,
            error_type, hint, question_type, calculation_layout,
            created_at, updated_at
          ) VALUES (?, 'math', ?, ?, ?, ?, ?, 'calculation', 'vertical', ?, ?)`
        )
        .run(
          studentId,
          "计算下面各题",
          "（1）24；（2）63",
          "整数乘除法",
          "计算错误",
          "",
          timestamp,
          timestamp
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO mistake_parts (
        mistake_id, part_no, label, prompt, knowledge_point,
        created_at, updated_at
      ) VALUES (?, 1, '（1）', '356 + 128', '整数加法', ?, ?)`
    ).run(mistakeId, timestamp, timestamp);

    const result = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 44)
    });
    assert.equal(result.fromVersion, 43);
    assert.equal(result.toVersion, 44);
    assert.deepEqual(result.appliedVersions, [44]);
    assert.equal(getSchemaVersion(db), 44);

    const columns = new Set(
      db
        .prepare('PRAGMA table_info("mistake_parts")')
        .all()
        .map((column) => column.name)
    );
    assert.equal(columns.has("calculation_layout"), true);
    assert.equal(
      db
        .prepare(
          "SELECT calculation_layout FROM mistake_parts WHERE mistake_id = ?"
        )
        .get(mistakeId).calculation_layout,
      null,
      "迁移不得根据题目级计算形式回填旧小问"
    );
    assert.equal(
      db
        .prepare("SELECT calculation_layout FROM mistakes WHERE id = ?")
        .get(mistakeId).calculation_layout,
      "vertical",
      "旧题目级默认值保持原样"
    );

    assert.doesNotThrow(() =>
      db
        .prepare(
          "UPDATE mistake_parts SET calculation_layout = 'horizontal' WHERE mistake_id = ?"
        )
        .run(mistakeId)
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE mistake_parts SET calculation_layout = 'diagonal' WHERE mistake_id = ?"
          )
          .run(mistakeId),
      /CHECK constraint failed/
    );
    const rerun = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 44)
    });
    assert.deepEqual(rerun.appliedVersions, []);
  } finally {
    db.close();
  }
});

test("v44 旧字词设置升级到 v45 默认英语自动等待 10 秒并保留原值", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 44)
    });
    assert.equal(getSchemaVersion(db), 44);

    const timestamp = "2026-12-24T00:00:00.000Z";
    const studentId = Number(
      db.prepare("SELECT id FROM students ORDER BY id LIMIT 1").get().id
    );
    db.prepare(
      `INSERT INTO vocab_settings (
        student_id, daily_limit, english_mode,
        chinese_textbook_id, english_textbook_id, updated_at
      ) VALUES (?, 10, 'en_to_zh', NULL, NULL, ?)`
    ).run(studentId, timestamp);

    const result = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 45)
    });
    assert.equal(result.fromVersion, 44);
    assert.equal(result.toVersion, 45);
    assert.deepEqual(result.appliedVersions, [45]);
    assert.equal(getSchemaVersion(db), 45);

    const columns = new Set(
      db
        .prepare('PRAGMA table_info("vocab_settings")')
        .all()
        .map((column) => column.name)
    );
    assert.equal(columns.has("english_auto_wait_seconds"), true);
    const migrated = db
      .prepare(
        `SELECT daily_limit, english_mode, english_auto_wait_seconds,
                updated_at
         FROM vocab_settings WHERE student_id = ?`
      )
      .get(studentId);
    assert.equal(migrated.daily_limit, 10);
    assert.equal(migrated.english_mode, "en_to_zh");
    assert.equal(migrated.english_auto_wait_seconds, 10);
    assert.equal(migrated.updated_at, timestamp);

    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE vocab_settings SET english_auto_wait_seconds = 2 WHERE student_id = ?"
          )
          .run(studentId),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE vocab_settings SET english_auto_wait_seconds = 61 WHERE student_id = ?"
          )
          .run(studentId),
      /CHECK constraint failed/
    );
    assert.doesNotThrow(() =>
      db
        .prepare(
          "UPDATE vocab_settings SET english_auto_wait_seconds = 3 WHERE student_id = ?"
        )
        .run(studentId)
    );
    assert.doesNotThrow(() =>
      db
        .prepare(
          "UPDATE vocab_settings SET english_auto_wait_seconds = 60 WHERE student_id = ?"
        )
        .run(studentId)
    );

    const rerun = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 45)
    });
    assert.deepEqual(rerun.appliedVersions, []);
  } finally {
    db.close();
  }
});

test("v45 旧字词设置升级到 v46 默认语文自动等待 10 秒并保留英语配置", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 45)
    });
    assert.equal(getSchemaVersion(db), 45);

    const timestamp = "2026-12-25T00:00:00.000Z";
    const studentId = Number(
      db.prepare("SELECT id FROM students ORDER BY id LIMIT 1").get().id
    );
    db.prepare(
      `INSERT INTO vocab_settings (
        student_id, daily_limit, english_mode, english_auto_wait_seconds,
        chinese_textbook_id, english_textbook_id, updated_at
      ) VALUES (?, 10, 'en_to_zh', 18, NULL, NULL, ?)`
    ).run(studentId, timestamp);

    const result = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 46)
    });
    assert.equal(result.fromVersion, 45);
    assert.equal(result.toVersion, 46);
    assert.deepEqual(result.appliedVersions, [46]);
    assert.equal(getSchemaVersion(db), 46);

    const columns = new Set(
      db
        .prepare('PRAGMA table_info("vocab_settings")')
        .all()
        .map((column) => column.name)
    );
    assert.equal(columns.has("chinese_auto_wait_seconds"), true);
    const migrated = db
      .prepare(
        `SELECT daily_limit, english_mode, english_auto_wait_seconds,
                chinese_auto_wait_seconds, updated_at
         FROM vocab_settings WHERE student_id = ?`
      )
      .get(studentId);
    assert.equal(migrated.daily_limit, 10);
    assert.equal(migrated.english_mode, "en_to_zh");
    assert.equal(migrated.english_auto_wait_seconds, 18);
    assert.equal(migrated.chinese_auto_wait_seconds, 10);
    assert.equal(migrated.updated_at, timestamp);

    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE vocab_settings SET chinese_auto_wait_seconds = 2 WHERE student_id = ?"
          )
          .run(studentId),
      /CHECK constraint failed/
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE vocab_settings SET chinese_auto_wait_seconds = 61 WHERE student_id = ?"
          )
          .run(studentId),
      /CHECK constraint failed/
    );
    assert.doesNotThrow(() =>
      db
        .prepare(
          "UPDATE vocab_settings SET chinese_auto_wait_seconds = 3 WHERE student_id = ?"
        )
        .run(studentId)
    );
    assert.doesNotThrow(() =>
      db
        .prepare(
          "UPDATE vocab_settings SET chinese_auto_wait_seconds = 60 WHERE student_id = ?"
        )
        .run(studentId)
    );

    const rerun = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 46)
    });
    assert.deepEqual(rerun.appliedVersions, []);
  } finally {
    db.close();
  }
});

test("v46 旧扫描切图升级到 v47 时标记为 OCR 证据并保留历史快照", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 46)
    });
    assert.equal(getSchemaVersion(db), 46);

    const familyId = Number(
      db.prepare("SELECT id FROM families ORDER BY id LIMIT 1").get().id
    );
    const studentId = Number(
      db.prepare("SELECT id FROM students ORDER BY id LIMIT 1").get().id
    );
    const insertMistake = db.prepare(
      `INSERT INTO mistakes (
         student_id, subject, question, correct_answer, knowledge_point,
         error_type, hint, created_at, updated_at
       ) VALUES (?, 'math', ?, ?, '分数', '计算错误', '', ?, ?)`
    );
    const scannedMistakeId = Number(
      insertMistake.run(
        studentId,
        "1/2 + 1/2 等于多少？",
        "1",
        "2026-12-25T00:00:00.000Z",
        "2026-12-25T00:00:00.000Z"
      ).lastInsertRowid
    );
    const uploadedMistakeId = Number(
      insertMistake.run(
        studentId,
        "求下图阴影面积。",
        "8",
        "2026-12-25T00:00:00.000Z",
        "2026-12-25T00:00:00.000Z"
      ).lastInsertRowid
    );
    const scanTaskId = Number(
      db
        .prepare(
          `INSERT INTO question_scan_tasks (
             student_id, subject, created_at, updated_at, expires_at
           ) VALUES (?, 'math', ?, ?, ?)`
        )
        .run(
          studentId,
          "2026-12-25T00:00:00.000Z",
          "2026-12-25T00:02:00.000Z",
          "2026-12-26T00:00:00.000Z"
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO question_scan_candidates (
         scan_task_id, candidate_no, analysis_status, review_status,
         imported_question_id, imported_at, created_at, updated_at
       ) VALUES (?, 1, 'succeeded', 'confirmed', ?, ?, ?, ?)`
    ).run(
      scanTaskId,
      scannedMistakeId,
      "2026-12-25T00:02:00.000Z",
      "2026-12-25T00:00:00.000Z",
      "2026-12-25T00:02:00.000Z"
    );

    const insertAttachment = db.prepare(
      `INSERT INTO attachments (
         mistake_id, family_id, kind, storage_key, mime_type, byte_size,
         width, height, sha256, original_name, created_at
       ) VALUES (?, ?, ?, ?, 'image/png', 128, 20, 10, ?, ?, ?)`
    );
    const sha256 = "a".repeat(64);
    const insertImage = ({
      mistakeId,
      kind = "question",
      storageKey,
      name,
      createdAt = "2026-12-25T00:01:00.000Z"
    }) =>
      Number(
        insertAttachment.run(
          mistakeId,
          familyId,
          kind,
          storageKey,
          sha256,
          name,
          createdAt
        ).lastInsertRowid
      );
    const ocrQuestionAttachmentId = insertImage({
      mistakeId: scannedMistakeId,
      storageKey: "00000000-0000-4000-8000-000000000001.png",
      name: "scan-1.png"
    });
    const ocrAnswerAttachmentId = insertImage({
      mistakeId: scannedMistakeId,
      kind: "answer",
      storageKey: "00000000-0000-4000-8000-000000000002.png",
      name: "scan-1.png",
      createdAt: "2026-12-25T00:01:01.000Z"
    });
    const contentAttachmentId = insertImage({
      mistakeId: scannedMistakeId,
      storageKey: "00000000-0000-4000-8000-000000000003.png",
      name: "diagram.png"
    });
    const uploadedAttachmentId = insertImage({
      mistakeId: uploadedMistakeId,
      storageKey: "00000000-0000-4000-8000-000000000004.png",
      name: "photo.png"
    });
    const decoyAttachmentId = insertImage({
      mistakeId: uploadedMistakeId,
      storageKey: "00000000-0000-4000-8000-000000000005.png",
      name: "scan-1.png"
    });

    const insertDerivation = db.prepare(
      `INSERT INTO question_image_derivations (
         question_id, attachment_id, derivation_type, storage_key,
         region_json, created_at
       ) VALUES (?, ?, 'original', ?, '{}', ?)`
    );
    for (const [questionId, attachmentId, storageKey] of [
      [
        scannedMistakeId,
        ocrQuestionAttachmentId,
        "00000000-0000-4000-8000-000000000001.png"
      ],
      [
        scannedMistakeId,
        ocrAnswerAttachmentId,
        "00000000-0000-4000-8000-000000000002.png"
      ],
      [
        scannedMistakeId,
        contentAttachmentId,
        "00000000-0000-4000-8000-000000000003.png"
      ],
      [
        uploadedMistakeId,
        uploadedAttachmentId,
        "00000000-0000-4000-8000-000000000004.png"
      ]
    ]) {
      insertDerivation.run(
        questionId,
        attachmentId,
        storageKey,
        "2026-12-25T00:01:00.000Z"
      );
    }
    const insertUnit = db.prepare(
      `INSERT INTO question_content_units (
         question_id, position, unit_type, text_content, attachment_id,
         region_json, source, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, '{}', 'legacy', ?, ?)`
    );
    insertUnit.run(
      scannedMistakeId,
      1,
      "text",
      "1/2 + 1/2 等于多少？",
      null,
      "2026-12-25T00:00:00.000Z",
      "2026-12-25T00:00:00.000Z"
    );
    insertUnit.run(
      scannedMistakeId,
      2,
      "image",
      "",
      ocrQuestionAttachmentId,
      "2026-12-25T00:01:00.000Z",
      "2026-12-25T00:01:00.000Z"
    );
    insertUnit.run(
      scannedMistakeId,
      3,
      "image",
      "",
      contentAttachmentId,
      "2026-12-25T00:01:00.000Z",
      "2026-12-25T00:01:00.000Z"
    );

    db.prepare(
      `INSERT INTO learning_sessions (
         id, family_id, student_id, kind, subject, status, policy_version,
         created_by_source, created_at, updated_at, expires_at
       ) VALUES (
         'ses_migration_legacy', ?, ?, 'math', 'math', 'completed',
         'm1-v2.0', 'web', ?, ?, ?
       )`
    ).run(
      familyId,
      studentId,
      "2026-12-25T00:00:00.000Z",
      "2026-12-25T00:01:00.000Z",
      "2026-12-25T00:15:00.000Z"
    );
    db.prepare(
      `INSERT INTO learning_tasks (
         id, session_id, family_id, student_id, position, task_kind,
         content_type, content_id, status, created_at
       ) VALUES (
         'task_migration_legacy', 'ses_migration_legacy', ?, ?,
         0, 'math_repair', 'mistake', ?, 'completed', ?
       )`
    ).run(
      familyId,
      studentId,
      scannedMistakeId,
      "2026-12-25T00:00:00.000Z"
    );
    db.prepare(
      `INSERT INTO learning_task_snapshots (
         task_id, family_id, student_id, session_id, subject, task_kind,
         content_type, content_id, snapshot_status, snapshot_json, created_at
       ) VALUES (
         'task_migration_legacy', ?, ?, 'ses_migration_legacy', 'math',
         'math_repair', 'mistake', ?, 'available', ?, ?
       )`
    ).run(
      familyId,
      studentId,
      scannedMistakeId,
      JSON.stringify({ schemaVersion: 2 }),
      "2026-12-25T00:00:00.000Z"
    );
    db.prepare(
      `INSERT INTO learning_snapshot_assets (
         asset_ref, family_id, student_id, snapshot_task_id, storage_key,
         mime_type, alt_text, sort_order, created_at
       ) VALUES (?, ?, ?, 'task_migration_legacy', ?, 'image/png', ?, 1, ?)`
    ).run(
      "asset_migration_legacy",
      familyId,
      studentId,
      "00000000-0000-4000-8000-000000000001.png",
      "历史快照 1",
      "2026-12-25T00:00:00.000Z"
    );

    const result = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 47)
    });
    assert.equal(result.fromVersion, 46);
    assert.equal(result.toVersion, 47);
    assert.deepEqual(result.appliedVersions, [47]);
    assert.equal(getSchemaVersion(db), 47);

    const roles = new Map(
      db
        .prepare("SELECT id, asset_role FROM attachments")
        .all()
        .map((row) => [row.id, row.asset_role])
    );
    assert.equal(roles.get(ocrQuestionAttachmentId), "ocr_evidence");
    assert.equal(roles.get(ocrAnswerAttachmentId), "ocr_evidence");
    assert.equal(roles.get(contentAttachmentId), "content");
    assert.equal(roles.get(uploadedAttachmentId), "content");
    assert.equal(roles.get(decoyAttachmentId), "content");

    assert.equal(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM question_image_derivations
           WHERE attachment_id IN (?, ?)`
        )
        .get(ocrQuestionAttachmentId, ocrAnswerAttachmentId).count,
      0
    );
    assert.equal(
      db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM question_image_derivations
           WHERE attachment_id = ?`
        )
        .get(contentAttachmentId).count,
      1
    );
    assert.deepEqual(
      db
        .prepare(
          `SELECT position
           FROM question_content_units
           WHERE question_id = ?
           ORDER BY position`
        )
        .all(scannedMistakeId)
        .map((row) => row.position),
      [1, 3]
    );
    const historicalSnapshotAsset = db
      .prepare(
        `SELECT storage_key, alt_text
         FROM learning_snapshot_assets
         WHERE asset_ref = 'asset_migration_legacy'`
      )
      .get();
    assert.equal(
      historicalSnapshotAsset.storage_key,
      "00000000-0000-4000-8000-000000000001.png"
    );
    assert.equal(historicalSnapshotAsset.alt_text, "历史快照 1");
  } finally {
    db.close();
  }
});

test("v47 升级到 v48 回填听写场次记录且保持历史和迁移幂等", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 47)
    });
    assert.equal(getSchemaVersion(db), 47);

    const familyId = Number(
      db.prepare("SELECT id FROM families ORDER BY id LIMIT 1").get().id
    );
    const studentId = Number(
      db
        .prepare(
          "SELECT id FROM students WHERE family_id = ? ORDER BY id LIMIT 1"
        )
        .get(familyId).id
    );
    const timestamp = "2026-12-18T02:00:00.000Z";
    const sessionId = "ses_m48_backfill";
    const taskId = "task_m48_backfill";
    db.prepare(
      `INSERT INTO learning_sessions (
        id, family_id, student_id, kind, subject, status, time_budget_seconds,
        current_task_id, policy_version, request_id, created_by_source,
        created_by_user_id, created_at, updated_at, expires_at, completed_at,
        focus_json
      ) VALUES (?, ?, ?, 'dictation', 'english', 'completed', 900, NULL,
        'm1-v3.0', 'm48-backfill', 'parent_session', 42, ?, ?, ?, ?, '{}')`
    ).run(
      sessionId,
      familyId,
      studentId,
      timestamp,
      timestamp,
      "2026-12-19T02:00:00.000Z",
      timestamp
    );
    db.prepare(
      `INSERT INTO learning_tasks (
        id, session_id, family_id, student_id, position, task_kind,
        content_type, content_id, status, hint_level, answer_revealed,
        attempts_count, created_at, presented_at, completed_at,
        learning_phase, knowledge_point
      ) VALUES (?, ?, ?, ?, 0, 'dictation_new', 'vocabulary', 17,
        'completed', 0, 0, 1, ?, ?, ?, 'practice', '')`
    ).run(
      taskId,
      sessionId,
      familyId,
      studentId,
      timestamp,
      timestamp,
      timestamp
    );
    db.prepare(
      `INSERT INTO learning_task_snapshots (
        task_id, family_id, student_id, session_id, subject, task_kind,
        content_type, content_id, learning_phase, knowledge_point,
        snapshot_status, snapshot_json, content_version, created_at
      ) VALUES (?, ?, ?, ?, 'english', 'dictation_new', 'vocabulary', 17,
        'practice', '', 'available', ?, 'm1-vocab-17', ?)`
    ).run(
      taskId,
      familyId,
      studentId,
      sessionId,
      JSON.stringify({
        schemaVersion: 1,
        type: "dictation",
        display: "apple",
        clue: "苹果",
        phonetic: "/ˈæpəl/",
        meaning: "苹果",
        term: "apple",
        expectedAnswer: "apple"
      }),
      timestamp
    );
    const evidenceId = Number(
      db
        .prepare(
          `INSERT INTO learning_evidence (
            event_id, session_id, task_id, family_id, student_id, subject,
            track_key, content_type, content_id, evidence_kind,
            submitted_answer, answer_mode, source, correct, independent,
            confidence, hint_level, answer_revealed, is_transfer,
            is_retention, error_category, previous_stage, next_stage,
            interval_days, policy_version, occurred_at, received_at,
            verification, assistance, operator_role, operator_user_id
          ) VALUES (
            'evt_m48_backfill_0001', ?, ?, ?, ?, 'english',
            'vocab:english:17', 'vocabulary', 17, 'answer', '',
            'manual_check', 'web', 1, 0, 'self_reported', 0, 0, 0, 0, '',
            'GUIDED', 'GUIDED', 1, 'm1-v3.0', ?, ?, 'manual_check',
            'none', 'parent', 42
          )`
        )
        .run(
          sessionId,
          taskId,
          familyId,
          studentId,
          timestamp,
          timestamp
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO learning_submitted_records (
        record_id, family_id, student_id, session_id, task_id, evidence_id,
        snapshot_task_id, source_event_id, learning_date, time_zone,
        submitted_at, occurred_at, received_at, subject, session_kind,
        session_title, task_kind, task_source, learning_phase,
        knowledge_point, content_type, content_id, submitted_answer, result,
        correct, verification, answer_mode, confidence, assistance,
        operator_role, operator_user_id, hint_level, hint_used,
        answer_revealed, independent, error_category, previous_stage,
        next_stage, interval_days, policy_version, snapshot_status, created_at
      ) VALUES (
        'lrec_m48_backfill', ?, ?, ?, ?, ?, ?, 'evt_m48_backfill_0001',
        '2026-12-18', 'Asia/Shanghai', ?, ?, ?, 'english', 'dictation',
        '英语听写', 'dictation_new', 'new', 'practice', '',
        'vocabulary', 17, '', 'correct', 1, 'manual_check', 'manual_check',
        'self_reported', 'none', 'parent', 42, 0, 0, 0, 0, '',
        'GUIDED', 'GUIDED', 1, 'm1-v3.0', 'available', ?
      )`
    ).run(
      familyId,
      studentId,
      sessionId,
      taskId,
      evidenceId,
      taskId,
      timestamp,
      timestamp,
      timestamp,
      timestamp
    );

    const result = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 48)
    });
    assert.equal(result.fromVersion, 47);
    assert.equal(result.toVersion, 48);
    assert.deepEqual(result.appliedVersions, [48]);
    assert.equal(getSchemaVersion(db), 48);

    const records = db
      .prepare(
        `SELECT session_id, family_id, student_id, kind, subject, source,
                status, title, learning_date, time_zone, started_at,
                terminal_completed_at, completed_at, policy_version
         FROM learning_session_records`
      )
      .all();
    assert.equal(records.length, 1);
    assert.equal(records[0].session_id, sessionId);
    assert.equal(records[0].family_id, familyId);
    assert.equal(records[0].student_id, studentId);
    assert.equal(records[0].kind, "dictation");
    assert.equal(records[0].subject, "english");
    assert.equal(records[0].source, "web");
    assert.equal(records[0].status, "completed");
    assert.equal(records[0].title, "英语听写");
    assert.equal(records[0].learning_date, "2026-12-18");
    assert.equal(records[0].time_zone, "Asia/Shanghai");
    assert.equal(records[0].terminal_completed_at, null);
    assert.equal(records[0].completed_at, timestamp);

    const items = db
      .prepare(
        `SELECT session_id, task_id, item_type, task_kind, task_source,
                content_type, content_id, snapshot_status, result,
                verification, answer_mode, operator_role, operator_user_id,
                submitted_record_id
         FROM learning_session_record_items`
      )
      .all();
    assert.equal(items.length, 1);
    assert.equal(items[0].session_id, sessionId);
    assert.equal(items[0].task_id, taskId);
    assert.equal(items[0].item_type, "new");
    assert.equal(items[0].task_kind, "dictation_new");
    assert.equal(items[0].task_source, "new");
    assert.equal(items[0].content_type, "vocabulary");
    assert.equal(items[0].content_id, 17);
    assert.equal(items[0].snapshot_status, "available");
    assert.equal(items[0].result, "correct");
    assert.equal(items[0].verification, "manual_check");
    assert.equal(items[0].answer_mode, "manual_check");
    assert.equal(items[0].operator_role, "parent");
    assert.equal(items[0].operator_user_id, 42);
    assert.equal(items[0].submitted_record_id, "lrec_m48_backfill");

    const visible = db
      .prepare(
        `SELECT result, verification, session_source, session_completed_at,
                visible_seq
         FROM learning_daily_visible_records
         WHERE record_id = 'lrec_m48_backfill'`
      )
      .get();
    assert.equal(visible.result, "correct");
    assert.equal(visible.verification, "manual_check");
    assert.equal(visible.session_source, "web");
    assert.equal(visible.session_completed_at, timestamp);
    assert.ok(Number(visible.visible_seq) > 0);

    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE learning_session_records SET status = 'pending_verification' WHERE session_id = ?"
          )
          .run(sessionId),
      /completed learning session records are immutable/
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE learning_session_record_items SET result = 'incorrect' WHERE task_id = ?"
          )
          .run(taskId),
      /learning session record item result is immutable/
    );

    const rerun = migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 48)
    });
    assert.deepEqual(rerun.appliedVersions, []);
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM learning_session_record_items"
        )
        .get().count,
      1
    );
  } finally {
    db.close();
  }
});

test("v48 升级到 v49 只新增家庭词书音频当前资产和任务表", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    migrateDatabase(db, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 48)
    });
    assert.equal(getSchemaVersion(db), 48);

    const result = migrateDatabase(db);
    assert.equal(result.fromVersion, 48);
    assert.equal(result.toVersion, 49);
    assert.deepEqual(result.appliedVersions, [49]);

    for (const table of ["vocab_audio_assets", "vocab_audio_jobs"]) {
      assert.ok(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
          )
          .get(table),
        `缺少 ${table} 表`
      );
    }
    assert.deepEqual(
      db.prepare("PRAGMA table_info('vocab_audio_assets')").all().map(
        (column) => column.name
      ),
      [
        "family_id",
        "textbook_id",
        "subject",
        "term_key",
        "reading_text",
        "mp3_storage_key",
        "mp3_size",
        "ogg_storage_key",
        "ogg_size",
        "created_at",
        "updated_at"
      ]
    );
    const rerun = migrateDatabase(db);
    assert.deepEqual(rerun.appliedVersions, []);
  } finally {
    db.close();
  }
});
