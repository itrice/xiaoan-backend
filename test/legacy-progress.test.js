import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { createLearningService } from "../src/learning/service.js";

function createFixture() {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "旧数据展示测试家庭" });
  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "小安",
    grade: 6
  });
  const service = createLearningService({
    repository,
    clock: () => new Date("2026-12-23T08:00:00.000Z"),
    idFactory: (prefix) => `${prefix}_1`
  });
  const context = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "owner",
    source: "parent_session",
    userId: null
  });
  return { repository, service, context, student };
}

function insertMistake(repository, studentId, knowledgePoint, status, createdAt) {
  return Number(
    repository.db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, created_at, updated_at
        ) VALUES (?, 'math', ?, '1', '分析', ?, '计算错误', '提示', '[]', '[]',
                  '诊断', ?, ?, ?, ?)`
      )
      .run(
        studentId,
        `旧题-${knowledgePoint}-${status}`,
        knowledgePoint,
        status,
        createdAt,
        createdAt,
        createdAt
      ).lastInsertRowid
  );
}

test("learning v2 进度为空时返回可展示的旧版数学记录", () => {
  const fixture = createFixture();
  try {
    const first = insertMistake(
      fixture.repository,
      fixture.student.id,
      "圆",
      "practicing",
      "2026-11-10T07:00:00.000Z"
    );
    const second = insertMistake(
      fixture.repository,
      fixture.student.id,
      "分数除法",
      "mastered",
      "2026-11-12T07:00:00.000Z"
    );
    fixture.repository.db
      .prepare(
        `INSERT INTO attempts (mistake_id, answer, is_correct, feedback, created_at)
         VALUES (?, '1', 1, '答对了', ?)`
      )
      .run(first, "2026-11-11T08:00:00.000Z");
    fixture.repository.db
      .prepare(
        `INSERT INTO attempts (mistake_id, answer, is_correct, feedback, created_at)
         VALUES (?, '1', 1, '答对了', ?)`
      )
      .run(second, "2026-11-13T08:00:00.000Z");
    fixture.repository.db
      .prepare(
        `INSERT INTO report_snapshots (
          student_id, report_type, period_key, payload_json, created_at
        ) VALUES (?, 'weekly', '2026-11-16', '{}', ?)`
      )
      .run(fixture.student.id, "2026-11-16T09:00:00.000Z");

    const progress = fixture.service.getProgress(fixture.context);
    assert.equal(progress.summary.tracked, 0);
    assert.equal(progress.legacy.source, "legacy");
    assert.equal(progress.legacy.hasData, true);
    assert.equal(progress.legacy.totals.mistakes, 2);
    assert.equal(progress.legacy.totals.attempts, 2);
    assert.equal(progress.legacy.totals.masteredMistakes, 1);
    assert.equal(progress.legacy.totals.knowledgePoints, 2);
    assert.equal(progress.legacy.totals.reports, 1);
    assert.deepEqual(
      progress.legacy.knowledgePoints
        .map((item) => item.knowledgePoint)
        .sort(),
      ["分数除法", "圆"].sort()
    );
    assert.equal(progress.legacy.range.from, "2026-11-10T07:00:00.000Z");
    assert.equal(progress.legacy.range.to, "2026-11-13T08:00:00.000Z");

    const weekly = fixture.service.buildWeeklyReport(fixture.context, {
      from: "2026-12-22T00:00:00.000Z",
      to: "2026-12-23T23:59:59.999Z"
    });
    assert.equal(weekly.hasData, false);
    assert.equal(weekly.legacy.hasData, true);
    assert.equal(weekly.legacy.count, 1);
    assert.equal(weekly.legacy.items[0].reportType, "weekly");
    assert.equal(weekly.legacy.items[0].periodKey, "2026-11-16");
  } finally {
    fixture.repository.close();
  }
});
