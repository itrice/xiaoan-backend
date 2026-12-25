import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function authHeaders(token) {
  return {
    "x-family-session": token,
    "content-type": "application/json"
  };
}

async function requestJson(baseUrl, path, { token, method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: authHeaders(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function createMathMistake(baseUrl, token, { question, knowledgePoint }) {
  const { response, data } = await requestJson(baseUrl, "/api/mistakes", {
    token,
    method: "POST",
    body: {
      subject: "math",
      question,
      studentAnswer: "1",
      correctAnswer: "2",
      knowledgePoint,
      errorType: "不会做"
    }
  });
  assert.equal(response.status, 201);
  return data;
}

function buildMappingChoices(preview) {
  const choices = {};
  for (const item of preview.items) {
    const needsChoice =
      item.requiresConfirmation || item.conflict || item.unmapped;
    if (!needsChoice) continue;
    const targetId =
      item.candidateTargetPointIds[0] || preview.targetPoints[0]?.id;
    if (targetId) choices[item.resolutionKey] = targetId;
  }
  return choices;
}

async function createFamilyB(databasePath) {
  const db = new DatabaseSync(databasePath);
  const timestamp = new Date().toISOString();
  try {
    const family = db
      .prepare(
        `INSERT INTO families (name, status, timezone, created_at, updated_at)
         VALUES ('家庭 B', 'active', 'Asia/Shanghai', ?, ?)`
      )
      .run(timestamp, timestamp);
    const familyId = Number(family.lastInsertRowid);
    const user = db
      .prepare(
        `INSERT INTO family_users (
          family_id, login_name, password_hash, role, status, created_at, updated_at
        ) VALUES (?, 'family-b-parent', ?, 'owner', 'active', ?, ?)`
      )
      .run(
        familyId,
        "scrypt$test$0123456789abcdef0123456789abcdef",
        timestamp,
        timestamp
      );
    const userId = Number(user.lastInsertRowid);
    const student = db
      .prepare(
        `INSERT INTO students (family_id, name, grade, created_at, status)
         VALUES (?, '家庭 B 孩子', 4, ?, 'active')`
      )
      .run(familyId, timestamp);
    const studentId = Number(student.lastInsertRowid);
    const token = "family-b-session-token";
    db.prepare(
      `INSERT INTO family_sessions (
        family_id, user_id, token_hash, created_at, expires_at, current_student_id
      ) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      familyId,
      userId,
      createHash("sha256").update(token).digest("hex"),
      timestamp,
      new Date(Date.now() + 60_000).toISOString(),
      studentId
    );
    return { familyId, userId, studentId, token };
  } finally {
    db.close();
  }
}

test("家长可在家庭内切换当前孩子，学习数据与教材设置按孩子隔离", async () => {
  const server = await startServer({ prefix: "math-coach-child-context-" });
  const { baseUrl, databasePath } = server;
  const token = server.tenantToken();
  assert.ok(token);

  try {
    const familyB = await createFamilyB(databasePath);
    const current = await requestJson(baseUrl, "/api/family/current-student", {
      token
    });
    assert.equal(current.response.status, 200);
    const childA = current.data.currentStudent;

    const createChild = await requestJson(baseUrl, "/api/family/students", {
      token,
      method: "POST",
      body: { name: "孩子 A2", grade: 5 }
    });
    assert.equal(createChild.response.status, 201);
    const childA2 = createChild.data;

    const switchA2 = await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA2.id }
    });
    assert.equal(switchA2.response.status, 200);
    assert.equal(switchA2.data.currentStudentId, childA2.id);

    const bootstrapA2 = await requestJson(baseUrl, "/api/bootstrap", { token });
    assert.equal(bootstrapA2.data.student.id, childA2.id);

    const booksA2 = await requestJson(
      baseUrl,
      `/api/family/students/${childA2.id}/subject-books`,
      { token }
    );
    assert.equal(booksA2.response.status, 200);
    assert.equal(booksA2.data.subjects.math.currentTextbookId, null);

    const crossFamily = await requestJson(
      baseUrl,
      "/api/family/current-student",
      {
        token,
        method: "PUT",
        body: { studentId: familyB.studentId }
      }
    );
    assert.equal(crossFamily.response.status, 403);

    const booksB = await requestJson(
      baseUrl,
      `/api/family/students/${familyB.studentId}/subject-books`,
      { token }
    );
    assert.equal(booksB.response.status, 404);

    const a2Mistake = await createMathMistake(baseUrl, token, {
      question: "孩子 A2 的错题：圆的面积是多少？",
      knowledgePoint: "圆"
    });
    const a2List = await requestJson(
      baseUrl,
      "/api/mistakes?subject=math&status=all",
      { token }
    );
    assert.deepEqual(
      a2List.data.map((mistake) => mistake.id),
      [a2Mistake.id]
    );
    const a2Eink = await requestJson(baseUrl, "/api/eink/queue?limit=10", {
      token
    });
    assert.equal(a2Eink.data.count, 1);

    const switchA1 = await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA.id }
    });
    assert.equal(switchA1.response.status, 200);
    const a1Mistake = await createMathMistake(baseUrl, token, {
      question: "孩子 A1 的错题：百分数怎么算？",
      knowledgePoint: "百分数"
    });
    const a1List = await requestJson(
      baseUrl,
      "/api/mistakes?subject=math&status=all",
      { token }
    );
    assert.deepEqual(
      a1List.data.map((mistake) => mistake.id),
      [a1Mistake.id]
    );
    const a1Review = await requestJson(baseUrl, "/api/review/queue?subject=math&limit=10", {
      token
    });
    assert.ok(a1Review.data.items.every((item) => item.id !== a2Mistake.id));

    const audit = await requestJson(baseUrl, "/api/family/audit?limit=20", {
      token
    });
    assert.equal(audit.response.status, 200);
    assert.ok(
      audit.data.some((item) => item.action === "student.current_selected")
    );
  } finally {
    await stopServer(server.child);
  }
});

test("英语和语文自动听写等待时间按家庭和当前孩子隔离", async () => {
  const server = await startServer({ prefix: "math-coach-dictation-wait-" });
  const { baseUrl, databasePath } = server;
  const token = server.tenantToken();
  assert.ok(token);

  try {
    const familyB = await createFamilyB(databasePath);
    const current = await requestJson(baseUrl, "/api/family/current-student", {
      token
    });
    assert.equal(current.response.status, 200);
    const childA1 = current.data.currentStudent;
    const createChild = await requestJson(baseUrl, "/api/family/students", {
      token,
      method: "POST",
      body: { name: "孩子 A2", grade: 5 }
    });
    assert.equal(createChild.response.status, 201);
    const childA2 = createChild.data;

    const defaultsA1 = await requestJson(baseUrl, "/api/vocab/settings", {
      token
    });
    const defaultsB = await requestJson(baseUrl, "/api/vocab/settings", {
      token: familyB.token
    });
    assert.equal(defaultsA1.data.englishAutoWaitSeconds, 10);
    assert.equal(defaultsA1.data.chineseAutoWaitSeconds, 10);
    assert.equal(defaultsB.data.englishAutoWaitSeconds, 10);
    assert.equal(defaultsB.data.chineseAutoWaitSeconds, 10);

    const updatedA1 = await requestJson(baseUrl, "/api/vocab/settings", {
      token,
      method: "PUT",
      body: { englishAutoWaitSeconds: 7 }
    });
    assert.equal(updatedA1.response.status, 200);
    assert.equal(updatedA1.data.englishAutoWaitSeconds, 7);
    assert.equal(updatedA1.data.chineseAutoWaitSeconds, 10);
    const updatedChineseA1 = await requestJson(
      baseUrl,
      "/api/vocab/settings",
      {
        token,
        method: "PUT",
        body: { chineseAutoWaitSeconds: 9 }
      }
    );
    assert.equal(updatedChineseA1.response.status, 200);
    assert.equal(updatedChineseA1.data.englishAutoWaitSeconds, 7);
    assert.equal(updatedChineseA1.data.chineseAutoWaitSeconds, 9);

    await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA2.id }
    });
    const updatedA2 = await requestJson(baseUrl, "/api/vocab/settings", {
      token,
      method: "PUT",
      body: {
        englishAutoWaitSeconds: 15,
        chineseAutoWaitSeconds: 16
      }
    });
    assert.equal(updatedA2.response.status, 200);
    assert.equal(updatedA2.data.englishAutoWaitSeconds, 15);
    assert.equal(updatedA2.data.chineseAutoWaitSeconds, 16);

    const updatedB = await requestJson(baseUrl, "/api/vocab/settings", {
      token: familyB.token,
      method: "PUT",
      body: {
        englishAutoWaitSeconds: 30,
        chineseAutoWaitSeconds: 31
      }
    });
    assert.equal(updatedB.response.status, 200);
    assert.equal(updatedB.data.englishAutoWaitSeconds, 30);
    assert.equal(updatedB.data.chineseAutoWaitSeconds, 31);

    await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA1.id }
    });
    const rereadA1 = await requestJson(baseUrl, "/api/vocab/settings", {
      token
    });
    assert.equal(rereadA1.data.englishAutoWaitSeconds, 7);
    assert.equal(rereadA1.data.chineseAutoWaitSeconds, 9);

    const ignoredOtherStudent = await requestJson(
      baseUrl,
      "/api/vocab/settings",
      {
        token,
        method: "PUT",
        body: {
          studentId: familyB.studentId,
          englishAutoWaitSeconds: 5,
          chineseAutoWaitSeconds: 6
        }
      }
    );
    assert.equal(ignoredOtherStudent.response.status, 200);
    assert.equal(ignoredOtherStudent.data.englishAutoWaitSeconds, 5);
    assert.equal(ignoredOtherStudent.data.chineseAutoWaitSeconds, 6);
    const rereadB = await requestJson(baseUrl, "/api/vocab/settings", {
      token: familyB.token
    });
    assert.equal(rereadB.data.englishAutoWaitSeconds, 30);
    assert.equal(rereadB.data.chineseAutoWaitSeconds, 31);

    await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA2.id }
    });
    const rereadA2 = await requestJson(baseUrl, "/api/vocab/settings", {
      token
    });
    assert.equal(rereadA2.data.englishAutoWaitSeconds, 15);
    assert.equal(rereadA2.data.chineseAutoWaitSeconds, 16);
  } finally {
    await stopServer(server.child);
  }
});

test("孩子×学科教材、跨年级确认、切换只影响目标孩子并保留历史报告快照", async () => {
  const server = await startServer({ prefix: "math-coach-child-books-" });
  const { baseUrl, databasePath } = server;
  const token = server.tenantToken();
  assert.ok(token);

  try {
    const current = await requestJson(baseUrl, "/api/family/current-student", {
      token
    });
    const childA1 = current.data.currentStudent;
    const createChild = await requestJson(baseUrl, "/api/family/students", {
      token,
      method: "POST",
      body: { name: "孩子 A2", grade: 5 }
    });
    const childA2 = createChild.data;

    const curriculum = await requestJson(baseUrl, "/api/curriculum", { token });
    const renjiao = curriculum.data.textbooks.find(
      (textbook) => textbook.textbookKey === "renjiao-6-all"
    );
    const beishidaUpper = curriculum.data.textbooks.find(
      (textbook) => textbook.textbookKey === "beishida-2024-6-upper"
    );
    assert.ok(renjiao && beishidaUpper);

    const noConfirm = await requestJson(
      baseUrl,
      `/api/family/students/${childA2.id}/subject-books`,
      {
        token,
        method: "PUT",
        body: { subject: "math", textbookId: beishidaUpper.id }
      }
    );
    assert.equal(noConfirm.response.status, 400);

    const assign = await requestJson(
      baseUrl,
      `/api/family/students/${childA2.id}/subject-books`,
      {
        token,
        method: "PUT",
        body: {
          subject: "math",
          textbookId: beishidaUpper.id,
          confirmCrossGrade: true,
          gradeChangeReason: "家长确认跨年级使用"
        }
      }
    );
    assert.equal(assign.response.status, 200);
    assert.equal(assign.data.gradeChange.crossGrade, true);
    assert.equal(
      assign.data.subjects.math.currentTextbook.textbookKey,
      "beishida-2024-6-upper"
    );

    await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA1.id }
    });
    const a1Mistake = await createMathMistake(baseUrl, token, {
      question: "A1 的圆面积错题",
      knowledgePoint: "圆"
    });

    await requestJson(baseUrl, "/api/family/current-student", {
      token,
      method: "PUT",
      body: { studentId: childA2.id }
    });
    const a2Mistake = await createMathMistake(baseUrl, token, {
      question: "A2 的圆面积错题",
      knowledgePoint: "圆"
    });

    const bankA1 = await requestJson(
      baseUrl,
      `/api/question-bank?scope=family&studentId=${childA1.id}`,
      { token }
    );
    const bankA2 = await requestJson(
      baseUrl,
      `/api/question-bank?scope=family&studentId=${childA2.id}`,
      { token }
    );
    assert.equal(bankA1.response.status, 200);
    assert.equal(bankA2.response.status, 200);
    assert.equal(bankA1.data.length, 1);
    assert.equal(bankA2.data.length, 1);
    assert.notEqual(bankA1.data[0].id, bankA2.data[0].id);

    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE mistakes SET created_at = ? WHERE id = ?").run(
      "2026-12-10T02:00:00.000Z",
      a2Mistake.id
    );
    const a1Before = db
      .prepare("SELECT textbook_id, knowledge_point FROM mistakes WHERE id = ?")
      .get(a1Mistake.id);
    const a2Before = db
      .prepare("SELECT textbook_id, knowledge_point FROM mistakes WHERE id = ?")
      .get(a2Mistake.id);
    db.close();

    const preview = await requestJson(baseUrl, "/api/curriculum/switch/preview", {
      token,
      method: "POST",
      body: { studentId: childA2.id, targetTextbookId: renjiao.id }
    });
    assert.equal(preview.response.status, 200);
    assert.equal(preview.data.gradeChange.crossGrade, true);

    const mappingChoices = buildMappingChoices(preview.data);
    const noCrossConfirm = await fetch(
      `${baseUrl}/api/curriculum/switch/execute`,
      {
        method: "POST",
        headers: {
          ...authHeaders(token),
          "Idempotency-Key": "child-a2-switch-1"
        },
        body: JSON.stringify({
          studentId: childA2.id,
          targetTextbookId: renjiao.id,
          previewToken: preview.data.previewToken,
          mappingChoices,
          confirmUnmapped: true
        })
      }
    );
    assert.equal(noCrossConfirm.status, 409);
    assert.equal(
      (await noCrossConfirm.json()).code,
      "CROSS_GRADE_CONFIRMATION_REQUIRED"
    );

    const noReason = await fetch(`${baseUrl}/api/curriculum/switch/execute`, {
      method: "POST",
      headers: {
        ...authHeaders(token),
        "Idempotency-Key": "child-a2-switch-2"
      },
      body: JSON.stringify({
        studentId: childA2.id,
        targetTextbookId: renjiao.id,
        previewToken: preview.data.previewToken,
        mappingChoices,
        confirmUnmapped: true,
        confirmCrossGrade: true
      })
    });
    assert.equal(noReason.status, 400);
    assert.equal((await noReason.json()).code, "GRADE_CHANGE_REASON_REQUIRED");

    const switched = await fetch(`${baseUrl}/api/curriculum/switch/execute`, {
      method: "POST",
      headers: {
        ...authHeaders(token),
        "Idempotency-Key": "child-a2-switch-3"
      },
      body: JSON.stringify({
        studentId: childA2.id,
        targetTextbookId: renjiao.id,
        previewToken: preview.data.previewToken,
        mappingChoices,
        confirmUnmapped: true,
        confirmCrossGrade: true,
        gradeChangeReason: "升学期跨年级确认"
      })
    });
    assert.equal(switched.status, 200);
    const switchedLog = await switched.json();
    assert.equal(switchedLog.studentId, childA2.id);
    assert.equal(switchedLog.result.gradeChange.crossGrade, true);
    assert.equal(switchedLog.result.gradeChange.reason, "升学期跨年级确认");

    const db2 = new DatabaseSync(databasePath);
    const a1After = db2
      .prepare("SELECT textbook_id, knowledge_point FROM mistakes WHERE id = ?")
      .get(a1Mistake.id);
    const a1Student = db2
      .prepare("SELECT textbook_id FROM students WHERE id = ?")
      .get(childA1.id);
    assert.deepEqual(a1After, a1Before);
    assert.equal(a1Student.textbook_id, renjiao.id);
    const a2Student = db2
      .prepare("SELECT textbook_id FROM students WHERE id = ?")
      .get(childA2.id);
    assert.equal(a2Student.textbook_id, renjiao.id);
    const snapshots = db2
      .prepare(
        "SELECT student_id, report_type, period_key FROM report_snapshots ORDER BY id"
      )
      .all();
    assert.ok(snapshots.length > 0);
    assert.ok(snapshots.every((item) => item.student_id === childA2.id));
    assert.ok(
      snapshots.every(
        (item) =>
          item.report_type === "daily" || item.report_type === "weekly"
      )
    );
    db2.close();

    const a2Curriculum = await requestJson(baseUrl, "/api/curriculum", { token });
    assert.equal(a2Curriculum.data.student.id, childA2.id);
    assert.equal(a2Curriculum.data.currentTextbook.id, renjiao.id);

    const a1Books = await requestJson(
      baseUrl,
      `/api/family/students/${childA1.id}/subject-books`,
      { token }
    );
    assert.equal(a1Books.data.subjects.math.currentTextbook.textbookKey, "renjiao-6-all");

    const englishA2 = await requestJson(
      baseUrl,
      `/api/family/students/${childA2.id}/subject-books`,
      {
        token,
        method: "PUT",
        body: { subject: "english", textbookId: null }
      }
    );
    assert.equal(englishA2.response.status, 200);
    assert.equal(englishA2.data.subjects.english.currentTextbookId !== undefined, true);
  } finally {
    await stopServer(server.child);
  }
});
