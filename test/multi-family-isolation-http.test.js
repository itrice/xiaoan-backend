import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  LearningRepository,
  runWithTenantContext
} from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import { startServer, stopServer, jsonBody } from "./helpers/http-fixture.js";

const TEST_PASSWORD_HASH =
  "scrypt$test$0123456789abcdef0123456789abcdef";

function contextFor(familyId, userId) {
  return createTenantContext({
    familyId,
    userId,
    role: "owner",
    source: "parent_session"
  });
}

function insertAttempt(repository, mistakeId, { at, correct = false }) {
  repository.db
    .prepare(
      `INSERT INTO attempts (
        mistake_id, answer, is_correct, feedback, created_at, outcome
      ) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      mistakeId,
      correct ? "正确答案" : "错误答案",
      correct ? 1 : 0,
      "隔离测试",
      at,
      correct ? "correct" : "incorrect"
    );
}

test("家庭 B 不能通过 ID 读取、删除或统计家庭 A 的孩子、错题、附件、报告和墨水屏队列", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-family-isolation-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  const attachmentsDirectory = path.join(directory, "attachments");
  fs.mkdirSync(attachmentsDirectory, { recursive: true });

  const fixture = new LearningRepository(databasePath, {
    attachmentDirectory: attachmentsDirectory
  });
  const familyA = fixture.createFamily({ name: "隔离家庭 A" });
  const familyB = fixture.createFamily({ name: "隔离家庭 B" });
  const userA = fixture.createFamilyUser({
    familyId: familyA.id,
    loginName: "isolation-a",
    passwordHash: TEST_PASSWORD_HASH
  });
  const userB = fixture.createFamilyUser({
    familyId: familyB.id,
    loginName: "isolation-b",
    passwordHash: TEST_PASSWORD_HASH
  });
  const studentA = fixture.createFamilyStudent({
    familyId: familyA.id,
    name: "孩子 A",
    grade: 5
  });
  const studentB = fixture.createFamilyStudent({
    familyId: familyB.id,
    name: "孩子 B",
    grade: 6
  });
  const sessionA = fixture.createFamilySession({
    familyId: familyA.id,
    userId: userA.id
  });
  const sessionB = fixture.createFamilySession({
    familyId: familyB.id,
    userId: userB.id
  });

  const attachmentA = runWithTenantContext(contextFor(familyA.id, userA.id), () =>
    fixture.insertAttachment({
      storageKey: `${randomUUID()}.jpg`,
      kind: "question",
      mimeType: "image/jpeg",
      byteSize: 4,
      width: 2,
      height: 2,
      sha256: "a".repeat(64),
      originalName: "A.jpg"
    })
  );
  const draftAttachmentA = runWithTenantContext(
    contextFor(familyA.id, userA.id),
    () =>
      fixture.insertAttachment({
        storageKey: `${randomUUID()}.jpg`,
        kind: "draft",
        mimeType: "image/jpeg",
        byteSize: 3,
        width: 2,
        height: 2,
        sha256: "b".repeat(64),
        originalName: "A-draft.jpg"
      })
  );
  const attachmentStorageKey = fixture.db
    .prepare("SELECT storage_key FROM attachments WHERE id = ?")
    .get(attachmentA.id).storage_key;
  fs.writeFileSync(
    path.join(attachmentsDirectory, attachmentStorageKey),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  );
  const draftStorageKey = fixture.db
    .prepare("SELECT storage_key FROM attachments WHERE id = ?")
    .get(draftAttachmentA.id).storage_key;
  fs.writeFileSync(
    path.join(attachmentsDirectory, draftStorageKey),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  );

  const mistakeA = runWithTenantContext(contextFor(familyA.id, userA.id), () =>
    fixture.createMistake({
      subject: "math",
      question: "家庭 A 的错题：240 元涨价 20% 后是多少？",
      studentAnswer: "240元",
      correctAnswer: "288元",
      knowledgePoint: "百分数",
      attachmentIds: [attachmentA.id]
    })
  );
  const mistakeB = runWithTenantContext(contextFor(familyB.id, userB.id), () =>
    fixture.createMistake({
      subject: "math",
      question: "家庭 B 的错题：半径 3 米的圆面积是多少？",
      studentAnswer: "18.84平方米",
      correctAnswer: "28.26平方米",
      knowledgePoint: "圆"
    })
  );
  insertAttempt(fixture, mistakeA.id, {
    at: "2026-06-15T00:10:00.000Z",
    correct: false
  });
  insertAttempt(fixture, mistakeA.id, {
    at: "2026-06-15T00:20:00.000Z",
    correct: true
  });
  insertAttempt(fixture, mistakeB.id, {
    at: "2026-06-15T00:30:00.000Z",
    correct: false
  });
  assert.equal(
    fixture.db
      .prepare("SELECT family_id FROM attachments WHERE id = ?")
      .get(attachmentA.id).family_id,
    familyA.id
  );
  assert.equal(
    fs.existsSync(
      path.join(
        attachmentsDirectory,
        fixture.db
          .prepare("SELECT storage_key FROM attachments WHERE id = ?")
          .get(attachmentA.id).storage_key
      )
    ),
    true
  );
  fixture.close();

  const server = await startServer({ directory });
  const { baseUrl } = server;
  try {
    const headersA = { "x-family-session": sessionA.token };
    const headersB = { "x-family-session": sessionB.token };

    const listA = await fetch(`${baseUrl}/api/mistakes?subject=math`, {
      headers: headersA
    });
    assert.equal(listA.status, 200);
    const mistakesA = await jsonBody(listA);
    assert.equal(mistakesA.length, 1);
    assert.equal(mistakesA[0].id, mistakeA.id);

    const listB = await fetch(`${baseUrl}/api/mistakes?subject=math`, {
      headers: headersB
    });
    const mistakesB = await jsonBody(listB);
    assert.equal(mistakesB.length, 1);
    assert.equal(mistakesB[0].id, mistakeB.id);

    const crossMistake = await fetch(
      `${baseUrl}/api/mistakes/${mistakeA.id}`,
      { headers: headersB }
    );
    assert.equal(crossMistake.status, 404);
    assert.match((await jsonBody(crossMistake)).error, /没有找到这道错题/);

    const crossEvidence = await fetch(
      `${baseUrl}/api/mistakes/${mistakeA.id}/evidence`,
      { headers: headersB }
    );
    assert.equal(crossEvidence.status, 404);

    const crossAttachment = await fetch(
      `${baseUrl}/api/attachments/${attachmentA.id}`,
      { headers: headersB }
    );
    assert.equal(crossAttachment.status, 404);
    const ownAttachment = await fetch(
      `${baseUrl}/api/attachments/${attachmentA.id}`,
      { headers: headersA }
    );
    const ownAttachmentBody = await ownAttachment.clone().text();
    assert.equal(ownAttachment.status, 200, ownAttachmentBody);

    const crossDraftDelete = await fetch(
      `${baseUrl}/api/attachments/${draftAttachmentA.id}`,
      { method: "DELETE", headers: headersB }
    );
    assert.equal(crossDraftDelete.status, 404);
    assert.equal(
      fs.existsSync(path.join(attachmentsDirectory, draftStorageKey)),
      true
    );
    const ownDraftDelete = await fetch(
      `${baseUrl}/api/attachments/${draftAttachmentA.id}`,
      { method: "DELETE", headers: headersA }
    );
    assert.equal(ownDraftDelete.status, 200);
    assert.equal(
      fs.existsSync(path.join(attachmentsDirectory, draftStorageKey)),
      false
    );

    const crossDelete = await fetch(
      `${baseUrl}/api/mistakes/${mistakeA.id}`,
      { method: "DELETE", headers: headersB }
    );
    assert.equal(crossDelete.status, 404);
    const checkDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(
        checkDb.prepare("SELECT COUNT(*) AS count FROM mistakes").get().count,
        2
      );
    } finally {
      checkDb.close();
    }

    const dashboardB = await fetch(`${baseUrl}/api/dashboard`, {
      headers: headersB
    });
    const dashboard = await jsonBody(dashboardB);
    assert.equal(dashboard.stats.total, 1);

    const reviewB = await fetch(
      `${baseUrl}/api/review/queue?subject=math&limit=20`,
      { headers: headersB }
    );
    const queue = await jsonBody(reviewB);
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0].id, mistakeB.id);

    const einkB = await fetch(`${baseUrl}/api/eink/queue?subject=math`, {
      headers: headersB
    });
    const eink = await jsonBody(einkB);
    assert.equal(eink.items.length, 1);
    assert.equal(eink.items[0].id, mistakeB.id);

    const crossAttempt = await fetch(
      `${baseUrl}/api/mistakes/${mistakeA.id}/attempts`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headersB },
        body: JSON.stringify({ answer: "288元" })
      }
    );
    assert.equal(crossAttempt.status, 404);
    const crossHint = await fetch(
      `${baseUrl}/api/review/${mistakeA.id}/hints`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "cross-family-hint",
          ...headersB
        },
        body: JSON.stringify({ level: 1 })
      }
    );
    assert.equal(crossHint.status, 404);
    const crossFollowUp = await fetch(
      `${baseUrl}/api/review/${mistakeA.id}/follow-up`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "cross-family-follow-up",
          ...headersB
        },
        body: JSON.stringify({ question: "为什么？" })
      }
    );
    assert.equal(crossFollowUp.status, 404);
    const crossEditSession = await fetch(
      `${baseUrl}/api/mistakes/${mistakeA.id}/edit-session`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headersB },
        body: JSON.stringify({ confirmed: true })
      }
    );
    assert.equal(crossEditSession.status, 404);
    const crossCurriculumResolve = await fetch(
      `${baseUrl}/api/curriculum/mistakes/${mistakeA.id}/resolve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "cross-family-curriculum",
          ...headersB
        },
        body: JSON.stringify({ targetCurriculumPointId: 1 })
      }
    );
    assert.equal(crossCurriculumResolve.status, 404);

    const dailyA = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/daily?date=2026-06-15`, {
        headers: headersA
      })
    );
    assert.equal(dailyA.totals.attempts, 2);
    const dailyB = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/daily?date=2026-06-15`, {
        headers: headersB
      })
    );
    assert.equal(dailyB.totals.attempts, 1);

    const weeklyA = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/weekly?end=2026-06-15`, {
        headers: headersA
      })
    );
    assert.equal(weeklyA.totals.attempts, 2);
    const weeklyB = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/weekly?end=2026-06-15`, {
        headers: headersB
      })
    );
    assert.equal(weeklyB.totals.attempts, 1);

    const calendarA = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/calendar?month=2026-06`, {
        headers: headersA
      })
    );
    const dayA = calendarA.days.find((day) => day.date === "2026-06-15");
    assert.equal(dayA.completedCount, 1);
    assert.equal(dayA.attemptCount, 2);
    assert.equal(dayA.correctCount, 1);
    const calendarB = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/calendar?month=2026-06`, {
        headers: headersB
      })
    );
    const dayB = calendarB.days.find((day) => day.date === "2026-06-15");
    assert.equal(dayB.completedCount, 1);
    assert.equal(dayB.attemptCount, 1);
    assert.equal(dayB.correctCount, 0);

    const detailA = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/day?date=2026-06-15`, {
        headers: headersA
      })
    );
    assert.equal(detailA.summary.attemptCount, 2);
    assert.equal(detailA.items.length, 1);
    assert.equal(detailA.items[0].mistakeId, mistakeA.id);
    const detailB = await jsonBody(
      await fetch(`${baseUrl}/api/feedback/day?date=2026-06-15`, {
        headers: headersB
      })
    );
    assert.equal(detailB.summary.attemptCount, 1);
    assert.equal(detailB.items.length, 1);
    assert.equal(detailB.items[0].mistakeId, mistakeB.id);

    const crossChild = await fetch(
      `${baseUrl}/api/family/students/${studentA.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...headersB },
        body: JSON.stringify({ name: "越权改名" })
      }
    );
    assert.equal(crossChild.status, 400);
    assert.equal((await jsonBody(crossChild)).code, "CHILD_INVALID");

    const children = await fetch(`${baseUrl}/api/family/students`, {
      headers: headersB
    });
    const childList = await jsonBody(children);
    assert.deepEqual(
      childList.map((item) => item.id),
      [studentB.id]
    );

    const deleteB = await fetch(`${baseUrl}/api/learning-data`, {
      method: "DELETE",
      headers: {
        "x-confirm-delete": "DELETE_ALL_LEARNING_DATA",
        ...headersB
      }
    });
    assert.equal(deleteB.status, 200);
    const deletion = await jsonBody(deleteB);
    assert.equal(deletion.familyId, familyB.id);
    assert.equal(deletion.deleted.mistakes, 1);
    assert.equal(deletion.deleted.student_question_items, 1);
    assert.equal(deletion.deleted.attachments, 0);

    const listAAfterDelete = await jsonBody(
      await fetch(`${baseUrl}/api/mistakes?subject=math`, {
        headers: headersA
      })
    );
    assert.equal(listAAfterDelete.length, 1);
    assert.equal(listAAfterDelete[0].id, mistakeA.id);
    const listBAfterDelete = await jsonBody(
      await fetch(`${baseUrl}/api/mistakes?subject=math`, {
        headers: headersB
      })
    );
    assert.equal(listBAfterDelete.length, 0);
    assert.equal(
      fs.existsSync(
        path.join(attachmentsDirectory, attachmentStorageKey)
      ),
      true
    );
  } finally {
    await stopServer(server.child);
  }
});
