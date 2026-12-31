import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  rawFetch,
  startServer,
  stopServer
} from "./helpers/http-fixture.js";
import { makeTinyPng } from "./helpers/learning-core-fixture.js";

const CURSOR_SECRET = "daily-detail-http-cursor-secret";
const AGENT_TOKEN = "daily-detail-agent-token";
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

function seedEnglishWord(db, studentId, word, meaning) {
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
}

function seedMathMistake(db, studentId, question) {
  return Number(
    db
      .prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, created_at, updated_at
        ) VALUES (?, 'math', ?, '1', '同分母分数相加。',
          '同分母分数加法', '计算错误', '分母不变，分子相加。',
          '["先看分母","分子相加"]', '[]', '先确认分数单位。',
          'practicing', '2026-12-18T00:00:00.000Z', ?, ?)`
      )
      .run(studentId, question, TIMESTAMP, TIMESTAMP).lastInsertRowid
  );
}

function seedQuestionAttachment({
  db,
  familyId,
  mistakeId,
  attachmentsDirectory
}) {
  const bytes = makeTinyPng();
  const storageKey =
    "11111111-1111-4111-8111-111111111111.png";
  fs.mkdirSync(attachmentsDirectory, { recursive: true });
  fs.writeFileSync(path.join(attachmentsDirectory, storageKey), bytes);
  db.prepare(
    `INSERT INTO attachments (
      mistake_id, family_id, kind, storage_key, mime_type, byte_size,
      width, height, sha256, original_name, created_at
    ) VALUES (?, ?, 'question', ?, 'image/png', ?, 8, 6, ?, ?, ?)`
  ).run(
    mistakeId,
    familyId,
    storageKey,
    bytes.length,
    createHash("sha256").update(bytes).digest("hex"),
    "daily-question.png",
    TIMESTAMP
  );
  return { bytes, storageKey };
}

function seedDevice(db, { familyId, studentId, publicId, deviceToken }) {
  db.prepare(
    `INSERT INTO devices (
      family_id, public_id, name, kind, bound_student_id, status,
      token_hash, paired_at, created_at, updated_at, revoked_at
    ) VALUES (?, ?, '每日明细设备', 'eink', ?, 'active', ?, ?, ?, ?, NULL)`
  ).run(
    familyId,
    publicId,
    studentId,
    createHash("sha256").update(deviceToken).digest("hex"),
    TIMESTAMP,
    TIMESTAMP,
    TIMESTAMP
  );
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

async function listAllDaily(
  baseUrl,
  token,
  studentId,
  { limit = 1 } = {}
) {
  const headers = { "x-family-session": token };
  let cursor = null;
  let date = null;
  const responses = [];
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (date) query.set("date", date);
    if (cursor) query.set("cursor", cursor);
    const result = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning?${query}`,
      { headers }
    );
    assert.equal(result.response.status, 200);
    assert.equal(
      result.response.headers.get("cache-control"),
      "private, no-store"
    );
    assert.equal(
      result.response.headers.get("x-content-type-options"),
      "nosniff"
    );
    responses.push(result);
    date ||= result.payload.date;
    cursor = result.payload.page.nextCursor;
    if (!cursor) return responses;
  }
  assert.fail("每日明细分页未在 10 页内结束");
}

function collectRecords(responses) {
  return responses.flatMap(({ payload }) =>
    payload.sections.flatMap((section) =>
      section.sessions.flatMap((session) => session.records)
    )
  );
}

test("每日明细 HTTP 接口提供私有只读查询、详情、附件和稳定分页", async () => {
  const server = await startServer({
    prefix: "xiaoan-daily-detail-http-",
    env: {
      LEARNING_CURSOR_SECRET: CURSOR_SECRET,
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: "daily-detail-admin",
      PLATFORM_ADMIN_PASSWORD: "daily-detail-admin-pass"
    }
  });
  const token = server.tenantToken();
  const { baseUrl, databasePath, attachmentsDirectory } = server;
  try {
    assert.ok(token);
    const familyResult = await requestJson(`${baseUrl}/api/family`, {
      headers: { "x-family-session": token }
    });
    assert.equal(familyResult.response.status, 200);
    const familyId = familyResult.payload.family.id;
    const studentId = familyResult.payload.students[0].id;

    withDatabase(databasePath, (db) => {
      seedEnglishWord(
        db,
        studentId,
        "daily-secret-word",
        "私有英语词条"
      );
    });
    const browserSession = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        headers: { "x-family-session": token },
        body: { kind: "dictation", subject: "english" }
      }
    );
    assert.equal(browserSession.response.status, 201);
    const browserSubmit = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${browserSession.payload.session.id}/events`,
      {
        method: "POST",
        headers: { "x-family-session": token },
        body: {
          eventId: "evt_daily_http_browser_manual_0001",
          kind: "submit_manual_check",
          payload: {
            result: "correct",
            errorCategory: null
          }
        }
      }
    );
    assert.equal(browserSubmit.response.status, 200);
    assert.equal(browserSubmit.payload.result.correct, true);
    assert.equal(
      browserSubmit.payload.result.confidence,
      "manual_check"
    );

    const sensitiveQuestion = "每日明细私有数学题面 9137";
    let attachmentBytes;
    withDatabase(databasePath, (db) => {
      const mistakeId = seedMathMistake(
        db,
        studentId,
        sensitiveQuestion
      );
      attachmentBytes = seedQuestionAttachment({
        db,
        familyId,
        mistakeId,
        attachmentsDirectory
      }).bytes;
    });
    const mathSession = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        headers: { "x-family-session": token },
        body: { kind: "math", subject: "math" }
      }
    );
    assert.equal(mathSession.response.status, 201);
    const mathSubmit = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${mathSession.payload.session.id}/events`,
      {
        method: "POST",
        headers: { "x-family-session": token },
        body: {
          eventId: "evt_daily_http_math_0001",
          kind: "submit_answer",
          payload: { answer: "1" }
        }
      }
    );
    assert.equal(mathSubmit.response.status, 200);
    assert.equal(mathSubmit.payload.result.correct, true);

    withDatabase(databasePath, (db) => {
      seedEnglishWord(
        db,
        studentId,
        "agent-manual-word",
        "Agent 人工核对词"
      );
      seedDevice(db, {
        familyId,
        studentId,
        publicId: "dev_daily_detail_http_0001",
        deviceToken: "daily-device-token"
      });
    });
    const internalHeaders = {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(familyId),
      "x-xiaoan-child-id": String(studentId),
      "x-xiaoan-device-id": "dev_daily_detail_http_0001"
    };
    const agentSession = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: internalHeaders,
        body: {
          kind: "dictation",
          subject: "english",
          request_id: "daily-http-agent-session-1"
        }
      }
    );
    assert.equal(agentSession.response.status, 201);
    const agentSubmit = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${agentSession.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...internalHeaders,
          "idempotency-key": "evt_daily_http_agent_manual_0001"
        },
        body: {
          event_id: "evt_daily_http_agent_manual_0001",
          name: "submit_manual_check",
          payload: { source: "device", result: "correct" }
        }
      }
    );
    assert.equal(agentSubmit.response.status, 200);
    assert.equal(agentSubmit.payload.accepted, true);

    const pages = await listAllDaily(baseUrl, token, studentId, {
      limit: 1
    });
    assert.equal(pages.length, 3);
    for (const { payload } of pages) {
      assert.equal(payload.schemaVersion, 1);
      assert.equal(payload.summary.recordCount, 3);
      assert.equal(payload.summary.sessionCount, 3);
      assert.deepEqual(payload.summary.subjects, [
        { subject: "english", correct: 2, incorrect: 0, unchecked: 0 },
        { subject: "math", correct: 1, incorrect: 0, unchecked: 0 }
      ]);
      assert.equal(payload.timeZone, "Asia/Shanghai");
    }
    const records = collectRecords(pages);
    assert.equal(records.length, 3);
    assert.equal(new Set(records.map((record) => record.recordId)).size, 3);
    const englishRecords = records.filter(
      (record) => record.subject === "english"
    );
    assert.deepEqual(
      new Set(englishRecords.map((record) => record.operatorRole)),
      new Set(["parent", "student"])
    );
    assert.ok(
      englishRecords.every(
        (record) =>
          record.verification === "manual_check" &&
          record.answerMode === "manual_check" &&
          record.capturedAnswer === null
      )
    );
    const mathRecord = records.find((record) => record.subject === "math");
    assert.ok(mathRecord);
    assert.equal(mathRecord.item.type, "math");
    assert.deepEqual(mathRecord.item.blocks, [
      { type: "text", text: sensitiveQuestion }
    ]);
    assert.equal(mathRecord.capturedAnswer, "1");
    assert.equal(mathRecord.item.assets.length, 1);
    const assetRef = mathRecord.item.assets[0].assetRef;

    const detail = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning/records/${mathRecord.recordId}`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(detail.response.status, 200);
    assert.equal(
      detail.response.headers.get("cache-control"),
      "private, no-store"
    );
    assert.equal(detail.payload.record.recordId, mathRecord.recordId);
    assert.equal(detail.payload.record.corrections.length, 0);

    const assetResponse = await rawFetch(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning/assets/${assetRef}`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get("content-type"), "image/png");
    assert.equal(
      assetResponse.headers.get("cache-control"),
      "private, no-store, no-transform"
    );
    assert.equal(
      assetResponse.headers.get("cross-origin-resource-policy"),
      "same-origin"
    );
    assert.equal(
      assetResponse.headers.get("x-content-type-options"),
      "nosniff"
    );
    assert.deepEqual(Buffer.from(await assetResponse.arrayBuffer()), attachmentBytes);

    const missingAsset = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning/assets/missing-asset`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(missingAsset.response.status, 404);
    assert.equal(
      missingAsset.response.headers.get("cache-control"),
      "private, no-store"
    );
    assert.equal(missingAsset.payload.code, "LEARNING_DAILY_ASSET_NOT_FOUND");

    const post = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning?date=${pages[0].payload.date}`,
      {
        method: "POST",
        headers: { "x-family-session": token },
        body: {}
      }
    );
    assert.equal(post.response.status, 405);
    assert.equal(post.payload.code, "LEARNING_DAILY_METHOD_NOT_ALLOWED");
    assert.equal(
      post.response.headers.get("cache-control"),
      "private, no-store"
    );

    const anonymous = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning`
    );
    assert.equal(anonymous.response.status, 401);
    assert.equal(
      anonymous.response.headers.get("cache-control"),
      "private, no-store"
    );

    const invalidCursor = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning?date=${pages[0].payload.date}&cursor=invalid`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(invalidCursor.response.status, 400);
    assert.equal(
      invalidCursor.payload.code,
      "LEARNING_DAILY_CURSOR_INVALID"
    );
    assert.equal(
      invalidCursor.response.headers.get("cache-control"),
      "private, no-store"
    );

    const device = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning`,
      { headers: { "x-device-session": "daily-device-token" } }
    );
    assert.equal(device.response.status, 403);
    assert.equal(
      device.payload.code,
      "LEARNING_DAILY_DETAIL_FORBIDDEN"
    );

    const adminLogin = await requestJson(`${baseUrl}/api/admin/login`, {
      method: "POST",
      body: {
        loginName: "daily-detail-admin",
        password: "daily-detail-admin-pass"
      }
    });
    assert.equal(adminLogin.response.status, 200);
    const admin = await requestJson(
      `${baseUrl}/api/parent/children/${studentId}/daily-learning`,
      {
        headers: {
          "x-platform-session": adminLogin.payload.token
        }
      }
    );
    assert.equal(admin.response.status, 403);
    assert.equal(admin.payload.code, "LEARNING_DAILY_DETAIL_FORBIDDEN");
    assert.equal(
      admin.response.headers.get("cache-control"),
      "private, no-store"
    );

    const capture = pages[0].payload.page.nextCursor;
    const logs = server.logs();
    for (const sensitive of [
      "daily-secret-word",
      sensitiveQuestion,
      "agent-manual-word",
      capture,
      "cursor=",
      "?date="
    ]) {
      assert.equal(
        logs.includes(sensitive),
        false,
        `服务日志泄露了 ${sensitive}`
      );
    }
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});

test("未配置游标密钥时每日明细明确返回 503 和私有缓存头", async () => {
  const server = await startServer({
    prefix: "xiaoan-daily-detail-unavailable-",
    env: {
      LEARNING_CURSOR_SECRET: "",
      LEARNING_AGENT_SERVICE_TOKEN: ""
    }
  });
  try {
    const token = server.tenantToken();
    const family = await requestJson(`${server.baseUrl}/api/family`, {
      headers: { "x-family-session": token }
    });
    const studentId = family.payload.students[0].id;
    const response = await requestJson(
      `${server.baseUrl}/api/parent/children/${studentId}/daily-learning`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(response.response.status, 503);
    assert.equal(
      response.payload.code,
      "LEARNING_DAILY_DETAIL_UNAVAILABLE"
    );
    assert.equal(
      response.response.headers.get("cache-control"),
      "private, no-store"
    );
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});
