import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  rawFetch,
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const AGENT_TOKEN = "session-record-http-agent-token";
const CURSOR_SECRET = "session-record-http-cursor-secret-2026";
const DEVICE_TOKEN = "session-record-http-device-token";
const DEVICE_PUBLIC_ID = "dev_session_records_http_0001";
const ADMIN_LOGIN = "session-record-admin";
const ADMIN_PASSWORD = "session-record-admin-pass-123";
const TIMESTAMP = "2026-12-01T00:00:00.000Z";

function withDatabase(databasePath, callback) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    return callback(db);
  } finally {
    db.close();
  }
}

function seedEnglishWord(databasePath, studentId, word, meaning) {
  return withDatabase(databasePath, (db) => {
    const termId = Number(
      db
        .prepare(
          `INSERT INTO en_terms (
            term, phonetic, pos, meaning_zh, example_en, example_zh,
            created_at, updated_at
          ) VALUES (?, ?, 'n.', ?, ?, ?, ?, ?)`
        )
        .run(
          word,
          `/${word}/`,
          meaning,
          `Example ${word}.`,
          `${meaning}的例句。`,
          TIMESTAMP,
          TIMESTAMP
        ).lastInsertRowid
    );
    return Number(
      db
        .prepare(
          `INSERT INTO vocab_items (
            student_id, subject, term_id, due_at, status, created_at, updated_at
          ) VALUES (?, 'english', ?, '2026-12-18', 'active', ?, ?)`
        )
        .run(studentId, termId, TIMESTAMP, TIMESTAMP).lastInsertRowid
    );
  });
}

function seedDevice(databasePath, { familyId, studentId }) {
  withDatabase(databasePath, (db) => {
    db.prepare(
      `INSERT INTO devices (
        family_id, public_id, name, kind, bound_student_id, status,
        token_hash, paired_at, created_at, updated_at, revoked_at
      ) VALUES (?, ?, '学习场次测试终端', 'eink', ?, 'active', ?, ?, ?, ?, NULL)`
    ).run(
      familyId,
      DEVICE_PUBLIC_ID,
      studentId,
      createHash("sha256").update(DEVICE_TOKEN).digest("hex"),
      TIMESTAMP,
      TIMESTAMP,
      TIMESTAMP
    );
  });
}

async function requestJson(
  url,
  { method = "GET", headers = {}, body } = {}
) {
  const response = await rawFetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const payload = await response.json();
  return { response, payload };
}

function assertPrivateJson(response, status) {
  assert.equal(response.status, status);
  assert.equal(
    response.headers.get("cache-control"),
    "private, no-store"
  );
  assert.equal(
    response.headers.get("x-content-type-options"),
    "nosniff"
  );
}

function familyHeaders(token) {
  return { "x-family-session": token };
}

function internalHeaders(familyId, studentId) {
  return {
    authorization: `Bearer ${AGENT_TOKEN}`,
    "x-xiaoan-family-id": String(familyId),
    "x-xiaoan-child-id": String(studentId),
    "x-xiaoan-device-id": DEVICE_PUBLIC_ID
  };
}

async function getDefaultFamily(baseUrl, token) {
  const result = await requestJson(`${baseUrl}/api/family`, {
    headers: familyHeaders(token)
  });
  assert.equal(result.response.status, 200);
  return {
    familyId: result.payload.family.id,
    studentId: result.payload.students[0].id
  };
}

async function createWebRecord({
  baseUrl,
  databasePath,
  token,
  studentId,
  word,
  meaning,
  eventId
}) {
  seedEnglishWord(databasePath, studentId, word, meaning);
  const created = await requestJson(
    `${baseUrl}/api/learning/v2/sessions`,
    {
      method: "POST",
      headers: familyHeaders(token),
      body: { kind: "dictation", subject: "english" }
    }
  );
  assert.equal(created.response.status, 201);
  assertPrivateJson(created.response, 201);
  const submitted = await requestJson(
    `${baseUrl}/api/learning/v2/sessions/${created.payload.session.id}/events`,
    {
      method: "POST",
      headers: familyHeaders(token),
      body: {
        eventId,
        kind: "submit_manual_check",
        payload: { result: "correct" }
      }
    }
  );
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.payload.completed, true);
  return created.payload.session.id;
}

async function createTerminalPendingRecord({
  baseUrl,
  familyId,
  studentId,
  requestId,
  eventSuffix,
  advanceOnce = false
}) {
  const headers = internalHeaders(familyId, studentId);
  const created = await requestJson(
    `${baseUrl}/internal/v1/learning/sessions`,
    {
      method: "POST",
      headers,
      body: {
        kind: "dictation",
        subject: "english",
        request_id: requestId
      }
    }
  );
  assert.equal(created.response.status, 201);
  const sessionId = created.payload.session_id;
  if (advanceOnce) {
    const advanced = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
      {
        method: "POST",
        headers,
        body: {
          event_id: `evt_http_next_${eventSuffix}`,
          name: "next_item"
        }
      }
    );
    assert.equal(advanced.response.status, 200);
  }
  const completed = await requestJson(
    `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
    {
      method: "POST",
      headers,
      body: {
        event_id: `evt_http_complete_${eventSuffix}`,
        name: "complete_session"
      }
    }
  );
  assert.equal(completed.response.status, 200);
  assert.equal(completed.payload.session.state, "completed");
  return sessionId;
}

async function listAllDailySessions(
  baseUrl,
  token,
  studentId,
  date
) {
  let cursor = null;
  const sessions = [];
  for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
    const query = new URLSearchParams({
      date,
      limit: "50"
    });
    if (cursor) query.set("cursor", cursor);
    const result = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning?${query}`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(result.response, 200);
    for (const section of result.payload.sections) {
      sessions.push(...section.sessions);
    }
    cursor = result.payload.page.nextCursor;
    if (!cursor) return sessions;
  }
  assert.fail("每日学习明细分页未在 20 页内结束");
}

async function loginPlatformAdmin(baseUrl) {
  const login = await requestJson(`${baseUrl}/api/admin/login`, {
    method: "POST",
    body: {
      loginName: ADMIN_LOGIN,
      password: ADMIN_PASSWORD
    }
  });
  assert.equal(login.response.status, 200);
  return login.payload.token;
}

async function registerSecondFamily(baseUrl, adminToken) {
  const invite = await requestJson(
    `${baseUrl}/api/admin/invite-codes`,
    {
      method: "POST",
      headers: { "x-platform-session": adminToken },
      body: { maxUses: 1, ttlDays: 1 }
    }
  );
  assert.equal(invite.response.status, 201);
  const registration = await requestJson(
    `${baseUrl}/api/auth/register`,
    {
      method: "POST",
      body: {
        inviteCode: invite.payload.code,
        familyName: "场次记录隔离家庭",
        loginName: "session-record-other-parent",
        password: "session-record-other-pass-123",
        childName: "隔离孩子",
        childGrade: 5
      }
    }
  );
  assert.equal(registration.response.status, 201);
  const token = registration.payload.token;
  const family = await getDefaultFamily(baseUrl, token);
  return { token, ...family };
}

test("M1 场次记录 HTTP 主流程保持唯一场次、幂等核对和历史日期", async () => {
  const server = await startServer({
    prefix: "xiaoan-session-records-http-",
    env: {
      LEARNING_CURSOR_SECRET: CURSOR_SECRET,
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: ADMIN_LOGIN,
      PLATFORM_ADMIN_PASSWORD: ADMIN_PASSWORD
    }
  });
  try {
    const token = server.tenantToken();
    assert.ok(token);
    const { baseUrl, databasePath } = server;
    const { familyId, studentId } = await getDefaultFamily(baseUrl, token);

    const webSessionId = await createWebRecord({
      baseUrl,
      databasePath,
      token,
      studentId,
      word: "webflow",
      meaning: "网页听写",
      eventId: "evt_http_web_complete_0001"
    });

    const legacyItemId = seedEnglishWord(
      databasePath,
      studentId,
      "legacyflow",
      "旧接口听写"
    );
    const legacy = await requestJson(
      `${baseUrl}/api/vocab/reviews`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: {
          studentId,
          reviews: [
            {
              itemId: legacyItemId,
              result: "correct",
              surface: "web"
            }
          ]
        }
      }
    );
    assert.equal(legacy.response.status, 200);
    assert.deepEqual(Object.keys(legacy.payload), ["updated"]);

    seedDevice(databasePath, { familyId, studentId });
    seedEnglishWord(
      databasePath,
      studentId,
      "terminalok",
      "终端正确词"
    );
    seedEnglishWord(
      databasePath,
      studentId,
      "terminalunchecked",
      "终端未核对词"
    );
    const pendingSessionId = await createTerminalPendingRecord({
      baseUrl,
      familyId,
      studentId,
      requestId: "http-session-record-terminal-0001",
      eventSuffix: "terminal_0001",
      advanceOnce: true
    });

    const completedList = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions?status=completed`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(completedList.response, 200);
    assert.deepEqual(
      completedList.payload.records
        .map((record) => record.source)
        .sort(),
      ["web", "web"]
    );
    assert.equal(completedList.payload.pendingVerificationCount, 1);

    const pendingList = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions?status=pending_verification`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(pendingList.response, 200);
    assert.equal(pendingList.payload.records.length, 1);
    const pending = pendingList.payload.records[0];
    assert.equal(pending.sessionId, pendingSessionId);
    assert.equal(pending.source, "esp32_terminal");
    assert.equal(pending.status, "pending_verification");
    assert.deepEqual(pending.summary, {
      total: 2,
      judged: 0,
      correct: 0,
      incorrect: 0,
      unchecked: 0,
      pending: 2
    });

    const pendingDetail = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(pendingDetail.response, 200);
    assert.equal(pendingDetail.payload.record.items.length, 2);
    assert.ok(
      pendingDetail.payload.record.items.every(
        (item) => item.result === null && item.verification === null
      )
    );
    assert.equal(
      JSON.stringify(pendingDetail.payload).includes("expectedAnswer"),
      false
    );

    const parentPending = await requestJson(
      `${baseUrl}/api/parent/learning-records?childId=${studentId}&status=pending_verification`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(parentPending.response, 200);
    assert.equal(parentPending.payload.records.length, 1);
    assert.equal(parentPending.payload.records[0].sessionId, pendingSessionId);
    const parentPendingDetail = await requestJson(
      `${baseUrl}/api/parent/learning-records/${pendingSessionId}?childId=${studentId}`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(parentPendingDetail.response, 200);
    assert.equal(parentPendingDetail.payload.record.status, "pending_verification");

    const dailyBefore = await listAllDailySessions(
      baseUrl,
      token,
      studentId,
      pending.learningDate
    );
    assert.equal(
      dailyBefore.some((session) => session.sessionId === pendingSessionId),
      false
    );

    const [firstItem, secondItem] = pendingDetail.payload.record.items;
    const verificationBody = {
      eventId: "evt_http_verify_0001",
      items: [
        { taskId: firstItem.taskId, result: "correct" },
        { taskId: secondItem.taskId, result: "unchecked" }
      ]
    };
    const verified = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}/verification`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: verificationBody
      }
    );
    assertPrivateJson(verified.response, 200);
    assert.equal(verified.payload.record.status, "completed");
    assert.equal(verified.payload.record.source, "esp32_terminal");
    assert.equal(verified.payload.record.learningDate, pending.learningDate);
    assert.deepEqual(verified.payload.record.summary, {
      total: 2,
      judged: 1,
      correct: 1,
      incorrect: 0,
      unchecked: 1,
      pending: 0
    });
    assert.deepEqual(
      verified.payload.record.items.map((item) => item.result),
      ["correct", "unchecked"]
    );
    assert.equal(verified.payload.record.items[0].verification, "manual_check");
    assert.equal(verified.payload.record.items[0].operatorRole, "parent");
    assert.equal(verified.payload.record.items[1].verification, null);
    assert.equal(verified.payload.record.items[1].answerMode, "unchecked");
    assert.equal(verified.payload.record.items[1].operatorRole, null);

    const replay = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}/verification`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: verificationBody
      }
    );
    assertPrivateJson(replay.response, 200);
    assert.deepEqual(replay.payload, verified.payload);

    const conflict = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}/verification`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: {
          eventId: verificationBody.eventId,
          items: [
            {
              taskId: firstItem.taskId,
              result: "incorrect",
              errorCategory: "sound_spelling"
            },
            { taskId: secondItem.taskId, result: "unchecked" }
          ]
        }
      }
    );
    assertPrivateJson(conflict.response, 409);
    assert.equal(conflict.payload.code, "LEARNING_RECORD_EVENT_ID_CONFLICT");

    const alreadyCompleted = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}/verification`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: {
          eventId: "evt_http_verify_second_0001",
          items: [
            { taskId: firstItem.taskId, result: "correct" },
            { taskId: secondItem.taskId, result: "unchecked" }
          ]
        }
      }
    );
    assertPrivateJson(alreadyCompleted.response, 409);
    assert.equal(
      alreadyCompleted.payload.code,
      "LEARNING_RECORD_ALREADY_COMPLETED"
    );

    const refreshed = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions?status=pending_verification`,
      { headers: familyHeaders(token) }
    );
    assert.equal(refreshed.payload.records.length, 0);
    assert.equal(refreshed.payload.pendingVerificationCount, 0);
    const parentCompleted = await requestJson(
      `${baseUrl}/api/parent/learning-records?childId=${studentId}&status=completed`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(parentCompleted.response, 200);
    assert.equal(parentCompleted.payload.records.length, 3);
    assert.equal(
      parentCompleted.payload.records.some(
        (record) => record.sessionId === pendingSessionId
      ),
      true
    );

    const dailyAfter = await listAllDailySessions(
      baseUrl,
      token,
      studentId,
      pending.learningDate
    );
    const pendingSession = dailyAfter.find(
      (session) => session.sessionId === pendingSessionId
    );
    assert.ok(pendingSession);
    assert.deepEqual(
      pendingSession.records.map((record) => record.result),
      ["correct", "unchecked"]
    );
    assert.equal(
      pendingSession.records[1].verification,
      null
    );
    assert.equal(
      pendingSession.records[1].answerMode,
      "unchecked"
    );

    const readOnlyRequests = [
      {
        url: `${baseUrl}/api/parent/learning-records?childId=${studentId}`,
        method: "POST"
      },
      {
        url: `${baseUrl}/api/parent/learning-records?childId=${studentId}`,
        method: "PUT"
      },
      {
        url: `${baseUrl}/api/parent/learning-records?childId=${studentId}`,
        method: "PATCH"
      },
      {
        url: `${baseUrl}/api/parent/learning-records/${pendingSessionId}?childId=${studentId}`,
        method: "POST"
      },
      {
        url: `${baseUrl}/api/learning/v2/record-sessions`,
        method: "POST"
      },
      {
        url: `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}`,
        method: "POST"
      },
      {
        url: `${baseUrl}/api/learning/v2/record-sessions/${pendingSessionId}/verification`,
        method: "GET"
      }
    ];
    for (const entry of readOnlyRequests) {
      const denied = await requestJson(entry.url, {
        method: entry.method,
        headers: familyHeaders(token),
        body: entry.method === "GET" ? undefined : { rejected: true }
      });
      assertPrivateJson(denied.response, 405);
      assert.equal(denied.payload.code, "LEARNING_RECORD_METHOD_NOT_ALLOWED");
    }

    assert.ok(webSessionId);
    assert.equal(server.logs().includes("terminalok"), false);
    assert.equal(server.logs().includes("terminalunchecked"), false);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});

test("M1 学习记录 HTTP 强制家庭隔离、身份拒绝与私有响应", async () => {
  const server = await startServer({
    prefix: "xiaoan-session-records-security-",
    env: {
      LEARNING_CURSOR_SECRET: CURSOR_SECRET,
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: ADMIN_LOGIN,
      PLATFORM_ADMIN_PASSWORD: ADMIN_PASSWORD
    }
  });
  try {
    const token = server.tenantToken();
    assert.ok(token);
    const { baseUrl, databasePath } = server;
    const { familyId, studentId } = await getDefaultFamily(baseUrl, token);
    const completedSessionId = await createWebRecord({
      baseUrl,
      databasePath,
      token,
      studentId,
      word: "isolatedweb",
      meaning: "隔离网页词",
      eventId: "evt_http_isolation_web_01"
    });

    const sibling = await requestJson(
      `${baseUrl}/api/family/students`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: { name: "同家庭另一个孩子", grade: 5 }
      }
    );
    assert.equal(sibling.response.status, 201);
    const siblingId = sibling.payload.id;

    const adminToken = await loginPlatformAdmin(baseUrl);
    const otherFamily = await registerSecondFamily(baseUrl, adminToken);

    const anonymousRecord = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions?trace=anonymous-query-secret`
    );
    assertPrivateJson(anonymousRecord.response, 401);
    assert.equal(anonymousRecord.payload.code, "TENANT_CONTEXT_REQUIRED");

    const anonymousParent = await requestJson(
      `${baseUrl}/api/parent/learning-records?childId=${studentId}`
    );
    assertPrivateJson(anonymousParent.response, 401);

    seedDevice(databasePath, { familyId, studentId });
    const deviceRecord = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions`,
      { headers: { "x-device-session": DEVICE_TOKEN } }
    );
    assertPrivateJson(deviceRecord.response, 403);
    assert.equal(deviceRecord.payload.code, "LEARNING_RECORD_FORBIDDEN");
    const deviceParent = await requestJson(
      `${baseUrl}/api/parent/learning-records?childId=${studentId}`,
      { headers: { "x-device-session": DEVICE_TOKEN } }
    );
    assertPrivateJson(deviceParent.response, 403);

    for (const path of [
      `/api/parent/learning-records?childId=${studentId}`,
      "/api/learning/v2/record-sessions"
    ]) {
      const adminBypass = await requestJson(`${baseUrl}${path}`, {
        headers: { "x-platform-session": adminToken }
      });
      assertPrivateJson(adminBypass.response, 403);
      assert.equal(adminBypass.payload.code, "LEARNING_RECORD_FORBIDDEN");
    }

    const crossFamilyDetail = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${completedSessionId}`,
      { headers: familyHeaders(otherFamily.token) }
    );
    assertPrivateJson(crossFamilyDetail.response, 404);
    assert.equal(
      crossFamilyDetail.payload.code,
      "LEARNING_RECORD_NOT_FOUND"
    );
    const crossFamilyParentList = await requestJson(
      `${baseUrl}/api/parent/learning-records?childId=${studentId}`,
      { headers: familyHeaders(otherFamily.token) }
    );
    assertPrivateJson(crossFamilyParentList.response, 404);
    const crossFamilyParentDetail = await requestJson(
      `${baseUrl}/api/parent/learning-records/${completedSessionId}?childId=${otherFamily.studentId}`,
      { headers: familyHeaders(otherFamily.token) }
    );
    assertPrivateJson(crossFamilyParentDetail.response, 404);

    const crossChild = await requestJson(
      `${baseUrl}/api/parent/learning-records/${completedSessionId}?childId=${siblingId}`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(crossChild.response, 404);
    assert.equal(crossChild.payload.code, "LEARNING_RECORD_NOT_FOUND");

    const invalidStatus = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions?status=private-status-secret`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(invalidStatus.response, 400);
    assert.equal(invalidStatus.payload.code, "LEARNING_RECORD_STATUS_INVALID");

    seedEnglishWord(
      databasePath,
      studentId,
      "leakproofword",
      "不应进入日志的私密释义"
    );
    const leakSessionId = await createTerminalPendingRecord({
      baseUrl,
      familyId,
      studentId,
      requestId: "http-session-record-leak-0001",
      eventSuffix: "leak_0001"
    });
    const leakDetail = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${leakSessionId}`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(leakDetail.response, 200);
    const leakTaskId = leakDetail.payload.record.items[0].taskId;

    withDatabase(databasePath, (db) => {
      db.exec(
        `CREATE TRIGGER test_http_fail_session_verification
         BEFORE INSERT ON learning_submitted_records
         BEGIN
           SELECT RAISE(ABORT, 'forced session verification failure');
         END;`
      );
    });
    const failedVerification = await requestJson(
      `${baseUrl}/api/learning/v2/record-sessions/${leakSessionId}/verification?trace=query-secret-9431`,
      {
        method: "POST",
        headers: familyHeaders(token),
        body: {
          eventId: "evt_http_secret_body_9431",
          items: [{ taskId: leakTaskId, result: "correct" }]
        }
      }
    );
    assertPrivateJson(failedVerification.response, 500);
    assert.equal(failedVerification.payload.error, "服务器暂时出错");
    await new Promise((resolve) => setTimeout(resolve, 50));
    withDatabase(databasePath, (db) => {
      db.exec("DROP TRIGGER test_http_fail_session_verification");
    });

    const logs = server.logs();
    assert.equal(logs.includes("leakproofword"), false);
    assert.equal(logs.includes("不应进入日志的私密释义"), false);
    assert.equal(logs.includes("evt_http_secret_body_9431"), false);
    assert.equal(logs.includes("query-secret-9431"), false);
    assert.equal(logs.includes("private-status-secret"), false);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});
