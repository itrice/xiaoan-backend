import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LearningRepository } from "../src/database.js";
import {
  SCHEMA_MIGRATIONS,
  migrateDatabase
} from "../src/migrations.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

async function api(baseUrl, pathname, options = {}) {
  const body =
    options.body === undefined ? undefined : JSON.stringify(options.body);
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    body,
    headers:
      options.body === undefined
        ? options.headers
        : { "content-type": "application/json", ...(options.headers || {}) }
  });
  return { status: response.status, body: await response.json() };
}

test("v22 升级为 v23 时保留依赖数据且 subject 无默认值", () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "question-subject-migration-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  try {
    const legacy = new DatabaseSync(databasePath);
    legacy.exec("PRAGMA foreign_keys = ON");
    migrateDatabase(legacy, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 22)
    });
    const mistakeId = Number(
      legacy
        .prepare(
          `INSERT INTO mistakes (
            student_id, question, correct_answer, knowledge_point, error_type,
            hint, created_at, updated_at
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "旧版数学题",
          "42",
          "百分数",
          "不会做",
          "",
          "2026-12-04T00:00:00.000Z",
          "2026-12-04T00:00:00.000Z"
        ).lastInsertRowid
    );
    const partId = Number(
      legacy
        .prepare(
          `INSERT INTO mistake_parts (
            mistake_id, part_no, label, prompt, student_answer, answer_type,
            comparison_rule, knowledge_point, hint, explanation, active,
            created_at, updated_at
          ) VALUES (?, 1, '', ?, '', 'auto', 'auto', ?, '', '', 1, ?, ?)`
        )
        .run(
          mistakeId,
          "旧版数学题",
          "百分数",
          "2026-12-04T00:00:00.000Z",
          "2026-12-04T00:00:00.000Z"
        ).lastInsertRowid
    );
    legacy
      .prepare(
        `INSERT INTO question_tags
         (question_id, tag, normalized_tag, created_at)
         VALUES (?, '旧标签', '旧标签', ?)`
      )
      .run(mistakeId, "2026-12-04T00:00:00.000Z");
    legacy
      .prepare(
        `INSERT INTO accepted_answers
         (part_id, position, answer, variant_type, created_at)
         VALUES (?, 1, '42', 'expected', ?)`
      )
      .run(partId, "2026-12-04T00:00:00.000Z");
    legacy
      .prepare(
        `INSERT INTO review_schedule (
          mistake_id, next_review_at, interval_days, reason, rule_version,
          active, created_at
        ) VALUES (?, ?, 1, 'legacy', 'legacy', 1, ?)`
      )
      .run(
        mistakeId,
        "2026-12-05T00:00:00.000Z",
        "2026-12-04T00:00:00.000Z"
      );
    const scanTaskId = Number(
      legacy
        .prepare(
          `INSERT INTO question_scan_tasks (
            student_id, status, candidate_count, created_at, updated_at,
            expires_at
          ) VALUES (1, 'ready', 1, ?, ?, ?)`
        )
        .run(
          "2026-12-04T00:00:00.000Z",
          "2026-12-04T00:00:00.000Z",
          "2026-12-05T00:00:00.000Z"
        ).lastInsertRowid
    );
    legacy
      .prepare(
        `INSERT INTO question_scan_candidates (
          scan_task_id, candidate_no, created_at, updated_at
        ) VALUES (?, 1, ?, ?)`
      )
      .run(
        scanTaskId,
        "2026-12-04T00:00:00.000Z",
        "2026-12-04T00:00:00.000Z"
      );
    legacy.close();

    const repository = new LearningRepository(databasePath);
    try {
      assert.equal(repository.getSchemaVersion(), 40);
      const question = repository.getQuestion(mistakeId);
      assert.equal(question.subject, "math");
      assert.deepEqual(question.tags, ["旧标签"]);
      assert.equal(question.parts.length, 1);
      assert.equal(repository.getActiveReviewSchedule(mistakeId).intervalDays, 1);
      const scan = repository.getQuestionScan(scanTaskId);
      assert.equal(scan.subject, "math");
      assert.equal(scan.candidates.length, 1);
      for (const table of ["mistakes", "question_scan_tasks"]) {
        const subject = repository.db
          .prepare(`PRAGMA table_info("${table}")`)
          .all()
          .find((column) => column.name === "subject");
        assert.equal(subject.notnull, 1);
        assert.equal(subject.dflt_value, null);
      }
      assert.deepEqual(repository.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      repository.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("三科题目按学科隔离，数学统计和复习不串科", () => {
  const repository = new LearningRepository();
  try {
    const math = repository.createMistake({
      subject: "math",
      question: "1+1",
      correctAnswer: "2"
    });
    const chinese = repository.createMistake({
      subject: "chinese",
      question: "给“山”组词",
      correctAnswer: "高山"
    });
    const english = repository.createMistake({
      subject: "english",
      question: "apple",
      correctAnswer: "苹果"
    });
    repository.replaceQuestionTags(math.id, ["数学标签"]);
    repository.replaceQuestionTags(chinese.id, ["语文标签"]);
    repository.replaceQuestionTags(english.id, ["英语标签"]);

    assert.deepEqual(
      repository.listQuestions({ subject: "math" }).map((item) => item.id),
      [math.id]
    );
    assert.deepEqual(
      repository.listQuestions({ subject: "chinese" }).map((item) => item.id),
      [chinese.id]
    );
    assert.deepEqual(
      repository.listQuestions({ subject: "english" }).map((item) => item.id),
      [english.id]
    );
    assert.deepEqual(
      repository.listQuestionTagSuggestions({ subject: "chinese" }).tags.map(
        (tag) => tag.name
      ),
      ["语文标签"]
    );
    assert.equal(repository.getDashboard().stats.total, 1);
    assert.equal(repository.countDueReviews(), 1);
    assert.deepEqual(
      repository.getDueReviewQueue().items.map((item) => item.id),
      [math.id]
    );
    assert.throws(
      () =>
        repository.createMistake({
          subject: "chinese",
          question: "只能通用题型",
          correctAnswer: "答案",
          questionType: "single_choice"
        }),
      { code: "QUESTION_TYPE_INVALID" }
    );
    assert.throws(
      () => repository.updateMistake(math.id, { subject: "english" }),
      { code: "QUESTION_SUBJECT_IMMUTABLE" }
    );
  } finally {
    repository.close();
  }
});

test("HTTP 题库、扫描、题框、标签和复习接口强制显式学科", async () => {
  const server = await startServer({
    prefix: "question-subject-http-"
  });
  try {
    const requiredPaths = [
      "/api/questions",
      "/api/mistakes",
      "/api/question-tags",
      "/api/review/next",
      "/api/review/queue"
    ];
    for (const pathname of requiredPaths) {
      const response = await api(server.baseUrl, pathname);
      assert.equal(response.status, 400, pathname);
      assert.equal(response.body.code, "QUESTION_SUBJECT_REQUIRED", pathname);
    }

    const invalid = await api(server.baseUrl, "/api/questions?subject=history");
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "QUESTION_SUBJECT_INVALID");

    const missingCreate = await api(server.baseUrl, "/api/mistakes", {
      method: "POST",
      body: { question: "1+1", correctAnswer: "2" }
    });
    assert.equal(missingCreate.status, 400);
    assert.equal(missingCreate.body.code, "QUESTION_SUBJECT_REQUIRED");

    const missingScan = await api(server.baseUrl, "/api/questions/scans", {
      method: "POST",
      body: { attachmentIds: [1] }
    });
    assert.equal(missingScan.status, 400);
    assert.equal(missingScan.body.code, "QUESTION_SUBJECT_REQUIRED");

    const missingBoxes = await api(
      server.baseUrl,
      "/api/attachments/1/ocr-boxes",
      { method: "POST", body: {} }
    );
    assert.equal(missingBoxes.status, 400);
    assert.equal(missingBoxes.body.code, "QUESTION_SUBJECT_REQUIRED");

    const nonMathScan = await api(server.baseUrl, "/api/questions/scans", {
      method: "POST",
      body: { subject: "chinese", attachmentIds: [1] }
    });
    assert.equal(nonMathScan.status, 400);
    assert.equal(
      nonMathScan.body.code,
      "QUESTION_SUBJECT_ANALYSIS_UNSUPPORTED"
    );

    const nonMathBoxes = await api(
      server.baseUrl,
      "/api/attachments/1/ocr-boxes",
      { method: "POST", body: { subject: "english" } }
    );
    assert.equal(nonMathBoxes.status, 400);
    assert.equal(
      nonMathBoxes.body.code,
      "QUESTION_SUBJECT_ANALYSIS_UNSUPPORTED"
    );

    const chinese = await api(server.baseUrl, "/api/mistakes", {
      method: "POST",
      body: {
        subject: "chinese",
        question: "给“山”组词",
        correctAnswer: "高山"
      }
    });
    assert.equal(chinese.status, 201);
    assert.equal(chinese.body.subject, "chinese");

    const math = await api(server.baseUrl, "/api/mistakes", {
      method: "POST",
      body: {
        subject: "math",
        question: "1+1",
        correctAnswer: "2"
      }
    });
    assert.equal(math.status, 201);
    assert.equal(math.body.subject, "math");

    const hint = await api(
      server.baseUrl,
      `/api/review/${chinese.body.id}/hints`,
      {
        method: "POST",
        headers: { "Idempotency-Key": "non-math-hint" },
        body: { level: 1 }
      }
    );
    assert.equal(hint.status, 400);
    assert.equal(hint.body.code, "QUESTION_SUBJECT_MATH_ONLY");
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});
