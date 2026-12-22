import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { LearningRepository } from "../src/database.js";
import {
  SCHEMA_MIGRATIONS,
  migrateDatabase
} from "../src/migrations.js";
import { AttachmentStore } from "../src/attachments.js";
import { importQuestionScan } from "../src/question-bank/scan-service.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function createQuestion(repository, suffix) {
  return repository.createMistake({
    question: `标签测试题 ${suffix}`,
    studentAnswer: "错误答案",
    correctAnswer: "42",
    analysis: "",
    knowledgePoint: "百分数",
    errorType: "不会做"
  });
}

function setQuestionCategories(repository, questionId, categories) {
  repository.db
    .prepare("DELETE FROM question_categories WHERE question_id = ?")
    .run(questionId);
  const insert = repository.db.prepare(
    `INSERT INTO question_categories
     (question_id, category, source, created_at)
     VALUES (?, ?, 'test', ?)`
  );
  for (const category of categories) {
    insert.run(questionId, category, "2026-12-03T08:00:00.000Z");
  }
}

function withTemporaryDirectory(callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "question-tags-"));
  return Promise.resolve()
    .then(() => callback(directory))
    .finally(() => {
      try {
        fs.rmSync(directory, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 100
        });
      } catch {
        // Windows can retain a short-lived SQLite handle after process exit.
      }
    });
}

async function createScanFixture(directory, candidateCount = 1) {
  const databasePath = path.join(directory, "learning.sqlite");
  const repository = new LearningRepository(databasePath);
  const store = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  const buffer = await sharp({
    create: {
      width: 40,
      height: 24,
      channels: 3,
      background: { r: 245, g: 245, b: 245 }
    }
  })
    .png()
    .toBuffer();
  const saved = store.save(buffer, {
    declaredMime: "image/png",
    originalName: "tag-scan.png",
    kind: "question"
  });
  const attachment = repository.insertAttachment(saved);
  const candidates = Array.from({ length: candidateCount }, (_, index) => ({
    text: `${index + 1}. 标签扫描测试题`,
    completenessStatus: "complete",
    suspectedWrong: true,
    answerPending: false,
    suggestedAnswer: "42",
    reviewStatus: "confirmed",
    analysisStatus: "succeeded",
    region: {
      x: 0,
      y: index / candidateCount,
      width: 1,
      height: 1 / candidateCount
    }
  }));
  const scan = repository.createQuestionScanTask({
    attachmentIds: [attachment.id],
    scanner: {
      provider: "fixture",
      model: "fixture",
      promptVersion: "tags-v1"
    },
    candidates
  });
  repository.updateQuestionScanSelection(scan.id, { action: "select_all" });
  return { repository, store, scan };
}

test("标签完整替换、去重、筛选和聚合建议遵循统一规则", () => {
  const repository = new LearningRepository(":memory:");
  try {
    const first = createQuestion(repository, "一");
    const second = createQuestion(repository, "二");
    const third = createQuestion(repository, "三");
    setQuestionCategories(repository, second.id, ["normal"]);
    setQuestionCategories(repository, third.id, ["normal"]);

    const updated = repository.replaceQuestionTags(first.id, [
      " 期末　 复习 ",
      "MISTAKE",
      "mistake",
      "ＡＢＣ"
    ]);
    assert.deepEqual(updated.tags, ["期末 复习", "MISTAKE", "ABC"]);
    assert.deepEqual(repository.getQuestion(first.id).tags, updated.tags);

    repository.replaceQuestionTags(second.id, ["期末 复习", "重点"]);
    repository.replaceQuestionTags(third.id, ["重点"]);

    assert.deepEqual(
      repository
        .listQuestions({ tag: "期末　复习" })
        .map((question) => question.id)
        .sort((left, right) => left - right),
      [first.id, second.id].sort((left, right) => left - right)
    );
    assert.deepEqual(
      repository
        .listQuestions({ category: "mistake", tag: "期末 复习" })
        .map((question) => question.id),
      [first.id]
    );
    assert.deepEqual(
      repository
        .listQuestions({ category: "normal", tag: "重点" })
        .map((question) => question.id)
        .sort((left, right) => left - right),
      [second.id, third.id].sort((left, right) => left - right)
    );
    assert.deepEqual(
      repository.listQuestions().find((item) => item.id === third.id).tags,
      ["重点"]
    );

    const suggestions = repository.listQuestionTagSuggestions({
      query: "复习",
      limit: 20
    });
    assert.equal(suggestions.total, 1);
    assert.equal(suggestions.tags[0].name, "期末 复习");
    assert.equal(suggestions.tags[0].questionCount, 2);
    assert.match(suggestions.tags[0].lastUsedAt, /^\d{4}-\d{2}-\d{2}T/);
    const limitedSuggestions = repository.listQuestionTagSuggestions({
      limit: 1
    });
    assert.equal(limitedSuggestions.total, 4);
    assert.equal(limitedSuggestions.tags.length, 1);
    assert.equal(limitedSuggestions.tags[0].name, "期末 复习");

    repository.replaceQuestionTags(second.id, []);
    assert.deepEqual(repository.getQuestion(second.id).tags, []);
    assert.equal(
      repository.listQuestionTagSuggestions({ query: "复习" }).tags[0]
        .questionCount,
      1
    );
    repository.replaceQuestionTags(first.id, []);
    assert.deepEqual(
      repository.listQuestionTagSuggestions({ query: "复习" }),
      { total: 0, tags: [] }
    );

    const otherStudentId = Number(
      repository.db
        .prepare(
          "INSERT INTO students (name, grade, created_at) VALUES (?, ?, ?)"
        )
        .run("另一名学生", 6, "2026-12-03T08:00:00.000Z").lastInsertRowid
    );
    const otherQuestionId = Number(
      repository.db
        .prepare(
          `INSERT INTO mistakes (
            student_id, subject, question, correct_answer, knowledge_point, error_type,
            hint, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          otherStudentId,
          "math",
          "其他学生的题目",
          "42",
          "百分数",
          "不会做",
          "",
          "2026-12-03T08:00:00.000Z",
          "2026-12-03T08:00:00.000Z"
        ).lastInsertRowid
    );
    repository.db
      .prepare(
        `INSERT INTO question_tags
         (question_id, tag, normalized_tag, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        otherQuestionId,
        "其他学生",
        "其他学生",
        "2026-12-03T08:00:00.000Z"
      );
    assert.deepEqual(
      repository.listQuestionTagSuggestions({ query: "其他" }),
      { total: 0, tags: [] }
    );
  } finally {
    repository.close();
  }
});

test("非法标签整组失败且删除题目会级联清理标签", () => {
  const repository = new LearningRepository(":memory:");
  try {
    const question = createQuestion(repository, "校验");
    repository.replaceQuestionTags(question.id, ["保留"]);

    for (const tags of [
      [""],
      ["   "],
      ["第一行\n第二行"],
      ["控制\u0007字符"],
      ["一".repeat(21)],
      Array.from({ length: 11 }, (_, index) => `标签${index}`)
    ]) {
      assert.throws(
        () => repository.replaceQuestionTags(question.id, tags),
        (error) => error.status === 400
      );
      assert.deepEqual(repository.getQuestion(question.id).tags, ["保留"]);
    }
    assert.throws(
      () => repository.replaceQuestionTags(999999, []),
      (error) => error.status === 404
    );

    assert.ok(repository.deleteMistake(question.id));
    assert.equal(
      repository.db
        .prepare("SELECT COUNT(*) AS count FROM question_tags")
        .get().count,
      0
    );
  } finally {
    repository.close();
  }
});

test("标签 HTTP 接口支持写入、筛选、建议、错误和清空", async () => {
  await withTemporaryDirectory(async (directory) => {
    const databasePath = path.join(directory, "learning.sqlite");
    const setup = new LearningRepository(databasePath);
    const question = createQuestion(setup, "HTTP");
    setup.close();

    const { child, baseUrl } = await startServer({
      directory,
      prefix: "question-tags-http-"
    });
    try {
      const update = await fetch(`${baseUrl}/api/questions/${question.id}/tags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["期末　复习", "易错题"] })
      });
      assert.equal(update.status, 200);
      assert.deepEqual((await update.json()).tags, ["期末 复习", "易错题"]);

      const detail = await fetch(`${baseUrl}/api/questions/${question.id}`).then(
        (response) => response.json()
      );
      assert.deepEqual(detail.tags, ["期末 复习", "易错题"]);

      const filtered = await fetch(
        `${baseUrl}/api/questions?subject=math&category=mistake&tag=${encodeURIComponent(
          "期末 复习"
        )}`
      ).then((response) => response.json());
      assert.equal(filtered.total, 1);
      assert.equal(filtered.questions[0].id, question.id);
      assert.deepEqual(filtered.questions[0].tags, ["期末 复习", "易错题"]);

      const suggestions = await fetch(
        `${baseUrl}/api/question-tags?subject=math&query=${encodeURIComponent(
          "期末"
        )}&limit=1`
      ).then((response) => response.json());
      assert.equal(suggestions.total, 1);
      assert.equal(suggestions.tags[0].name, "期末 复习");
      assert.equal(suggestions.tags[0].questionCount, 1);

      const invalid = await fetch(`${baseUrl}/api/questions/${question.id}/tags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["合法", "非法\n标签"] })
      });
      assert.equal(invalid.status, 400);
      assert.deepEqual(
        await fetch(`${baseUrl}/api/questions/${question.id}`)
          .then((response) => response.json())
          .then((item) => item.tags),
        ["期末 复习", "易错题"]
      );

      const missing = await fetch(`${baseUrl}/api/questions/999999/tags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["不存在"] })
      });
      assert.equal(missing.status, 404);
      assert.equal(
        (await fetch(`${baseUrl}/api/question-tags?limit=51`)).status,
        400
      );

      const clear = await fetch(`${baseUrl}/api/questions/${question.id}/tags`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: [] })
      });
      assert.equal(clear.status, 200);
      assert.deepEqual((await clear.json()).tags, []);
      assert.deepEqual(
        await fetch(`${baseUrl}/api/question-tags?subject=math`).then((response) =>
          response.json()
        ),
        { total: 0, tags: [] }
      );
    } finally {
      await stopServer(child);
    }
  });
});

test("扫描导入统一校验标签，成功题目获标签且失败候选无残留", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, store, scan } = await createScanFixture(directory, 2);
    try {
      await assert.rejects(
        () =>
          importQuestionScan({
            repository,
            attachmentStore: store,
            scanId: scan.id,
            candidateIds: scan.candidates.map((candidate) => candidate.id),
            tags: ["一", "二", "三", "四", "五", "六"]
          }),
        (error) => error.status === 400
      );
      assert.equal(repository.listQuestions().length, 0);

      repository.db.exec(`
        CREATE TRIGGER fail_second_tag_import
        BEFORE UPDATE OF imported_question_id ON question_scan_candidates
        WHEN NEW.id = ${Number(scan.candidates[1].id)}
        BEGIN
          SELECT RAISE(ABORT, 'forced tag import failure');
        END;
      `);
      const result = await importQuestionScan({
        repository,
        attachmentStore: store,
        scanId: scan.id,
        candidateIds: scan.candidates.map((candidate) => candidate.id),
        tags: ["期末 复习", "期末　复习"]
      });
      assert.equal(result.successCount, 1);
      assert.equal(result.failedCount, 1);
      assert.equal(result.results[0].status, "imported");
      assert.deepEqual(result.results[0].tags, ["期末 复习"]);
      assert.deepEqual(result.results[1].tags, []);
      assert.equal(
        repository.db
          .prepare("SELECT COUNT(*) AS count FROM question_tags")
          .get().count,
        1
      );
      assert.equal(
        repository.db
          .prepare("SELECT COUNT(*) AS count FROM mistakes")
          .get().count,
        1
      );
    } finally {
      repository.close();
    }
  });
});

test("已导入扫描候选幂等合并标签且不重复建题", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, store, scan } = await createScanFixture(directory, 1);
    try {
      const candidateId = scan.candidates[0].id;
      const first = await importQuestionScan({
        repository,
        attachmentStore: store,
        scanId: scan.id,
        candidateIds: [candidateId],
        tags: ["Review"]
      });
      assert.equal(first.results[0].status, "imported");
      assert.deepEqual(first.results[0].tags, ["Review"]);

      const second = await importQuestionScan({
        repository,
        attachmentStore: store,
        scanId: scan.id,
        candidateIds: [candidateId],
        tags: ["review", "易错"]
      });
      assert.equal(second.results[0].status, "already_imported");
      assert.deepEqual(second.results[0].tags, ["Review", "易错"]);

      const third = await importQuestionScan({
        repository,
        attachmentStore: store,
        scanId: scan.id,
        candidateIds: [candidateId],
        tags: ["REVIEW", "易错"]
      });
      assert.equal(third.results[0].status, "already_imported");
      assert.deepEqual(third.results[0].tags, ["Review", "易错"]);
      assert.equal(repository.listQuestions().length, 1);
      assert.equal(
        repository.db
          .prepare("SELECT COUNT(*) AS count FROM question_tags")
          .get().count,
        2
      );
    } finally {
      repository.close();
    }
  });
});

test("题库索引迁移兼容已有数据库并保留现有标签", async () => {
  await withTemporaryDirectory(async (directory) => {
    const databasePath = path.join(directory, "learning.sqlite");
    const legacy = new DatabaseSync(databasePath);
    legacy.exec("PRAGMA foreign_keys = ON");
    migrateDatabase(legacy, {
      migrations: SCHEMA_MIGRATIONS.slice(0, 22)
    });
    const questionId = Number(
      legacy
        .prepare(
          `INSERT INTO mistakes (
            student_id, question, correct_answer, knowledge_point, error_type,
            hint, created_at, updated_at
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "迁移标签题",
          "42",
          "百分数",
          "不会做",
          "",
          "2026-12-03T08:00:00.000Z",
          "2026-12-03T08:00:00.000Z"
        ).lastInsertRowid
    );
    legacy
      .prepare(
        `INSERT INTO question_tags
         (question_id, tag, normalized_tag, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        questionId,
        "历史标签",
        "历史标签",
        "2026-12-03T08:00:00.000Z"
      );
    legacy.close();

    const migrated = new LearningRepository(databasePath);
    try {
      assert.equal(migrated.getSchemaVersion(), 36);
      assert.deepEqual(migrated.getQuestion(questionId).tags, ["历史标签"]);
      assert.equal(migrated.getQuestion(questionId).subject, "math");
      assert.ok(
        migrated.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_question_tags_normalized'"
          )
          .get()
      );
    } finally {
      migrated.close();
    }
  });
});
