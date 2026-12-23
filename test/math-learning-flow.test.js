import assert from "node:assert/strict";
import test from "node:test";
import { LearningRepository } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { createLearningService } from "../src/learning/service.js";

function createFixture() {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "数学闭环测试家庭" });
  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "小安",
    grade: 6
  });
  let current = new Date("2026-12-18T02:00:00.000Z");
  let sequence = 0;
  const service = createLearningService({
    repository,
    clock: () => new Date(current),
    idFactory: (prefix) => `${prefix}_${++sequence}`
  });
  const context = createTenantContext({
    familyId: family.id,
    studentId: student.id,
    role: "owner",
    source: "parent_session",
    userId: null
  });
  return {
    repository,
    family,
    student,
    service,
    context,
    setNow(value) {
      current = new Date(value);
    }
  };
}

function addMathQuestion(repository, student, question, answer, knowledgePoint) {
  return Number(
    repository.db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, created_at, updated_at
        ) VALUES (?, 'math', ?, ?, ?, ?, '计算错误', ?, '[]', '[]',
                  '先看清知识规则。', 'practicing', ?, ?, ?)`
      )
      .run(
        student.id,
        question,
        answer,
        "按步骤计算。",
        knowledgePoint,
        "先说出第一步。",
        "2026-12-18T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z"
      ).lastInsertRowid
  );
}

function submit(fixture, sessionId, eventId, answer) {
  return fixture.service.appendEvent(fixture.context, sessionId, {
    eventId,
    kind: "submit_answer",
    payload: { answer }
  });
}

test("数学按诊断、修补、独立、真实变式、延迟保持完成闭环", () => {
  const fixture = createFixture();
  try {
    addMathQuestion(
      fixture.repository,
      fixture.student,
      "3/4 + 1/4 等于多少？",
      "1",
      "分数乘除法"
    );
    addMathQuestion(
      fixture.repository,
      fixture.student,
      "5/8 + 3/8 等于多少？",
      "1",
      "分数乘除法"
    );

    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    assert.equal(created.task.phase, "diagnostic");
    assert.equal(created.task.presentation.question, "3/4 + 1/4 等于多少？");
    assert.equal(created.mathFlow.focus.selectedGap, "分数乘除法");
    assert.ok(created.mathFlow.focus.reason);
    assert.equal(created.isLastTask, false);

    const diagnosis = submit(
      fixture,
      created.session.id,
      "evt_flow_diagnosis",
      "2"
    );
    assert.equal(diagnosis.task.phase, "repair");
    assert.equal(diagnosis.result.nextStage, "GUIDED");
    assert.equal(diagnosis.isLastTask, false);

    const repaired = submit(
      fixture,
      created.session.id,
      "evt_flow_repair",
      "1"
    );
    assert.equal(repaired.task.phase, "independent");
    assert.equal(repaired.isLastTask, false);

    const independent = submit(
      fixture,
      created.session.id,
      "evt_flow_independent",
      "1"
    );
    assert.equal(independent.task.phase, "transfer");
    assert.equal(independent.task.taskKind, "math_transfer");
    assert.equal(independent.task.presentation.question, "5/8 + 3/8 等于多少？");
    assert.equal(independent.isLastTask, true);

    const transferred = submit(
      fixture,
      created.session.id,
      "evt_flow_transfer",
      "1"
    );
    assert.equal(transferred.completed, true);
    assert.equal(transferred.isLastTask, false);
    assert.equal(transferred.result.nextStage, "TRANSFER");
    assert.ok(transferred.result.nextReviewAt);

    const progress = fixture.service.getProgress(fixture.context);
    assert.equal(progress.summary.mathTracked, 1);
    assert.equal(progress.summary.mathMastered, 1);
    assert.equal(progress.knowledgePoints[0].stage, "TRANSFER");
    assert.equal(progress.reviewPlan.length, 1);

    const weekly = fixture.service.buildWeeklyReport(fixture.context, {
      from: "2026-12-15T00:00:00.000Z",
      to: "2026-12-21T23:59:59.999Z"
    });
    assert.equal(weekly.hasData, true);
    assert.equal(weekly.stableKnowledgePoints[0].knowledgePoint, "分数乘除法");
    assert.match(weekly.parentAction, /分数乘除法/);

    fixture.setNow("2027-01-02T02:00:00.000Z");
    const retention = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    assert.equal(retention.task.phase, "retention");
    assert.equal(retention.task.taskKind, "math_retention");
    assert.equal(retention.task.presentation.question, "5/8 + 3/8 等于多少？");
    assert.equal(retention.isLastTask, true);

    const retained = submit(
      fixture,
      retention.session.id,
      "evt_flow_retention",
      "1"
    );
    assert.equal(retained.completed, true);
    assert.equal(retained.result.nextStage, "RETAINED");
  } finally {
    fixture.repository.close();
  }
});
