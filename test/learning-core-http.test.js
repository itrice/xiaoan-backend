import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dictationAnswerFits } from "../src/eink/dictation-layout.js";
import {
  rawFetch,
  startServer,
  stopServer,
  jsonBody
} from "./helpers/http-fixture.js";

const AGENT_TOKEN = "agent-service-test-token";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2fXkAAAAASUVORK5CYII=",
  "base64"
);

function createAudioFixture(directory) {
  const root = path.join(directory, "vocab-audio");
  fs.mkdirSync(path.join(root, "en"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "manifest.json"),
    JSON.stringify({ en: { apple: "aaaaaaaaaaaa" }, zh: {} })
  );
  fs.writeFileSync(
    path.join(root, "en", "aaaaaaaaaaaa.mp3"),
    Buffer.from("fake-mp3-audio")
  );
  fs.writeFileSync(
    path.join(root, "en", "aaaaaaaaaaaa.ogg"),
    Buffer.from("OggS-fake-audio")
  );
}

function seedDevice(
  databasePath,
  {
    familyId,
    studentId,
    publicId = "dev_learning_http_0001",
    status = "active"
  }
) {
  const db = new DatabaseSync(databasePath);
  try {
    const timestamp = "2026-12-18T00:00:00.000Z";
    db.prepare(
      `INSERT INTO devices (
        family_id, public_id, name, kind, bound_student_id, status,
        token_hash, paired_at, created_at, updated_at, revoked_at
      ) VALUES (?, ?, '学习终端', 'eink', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      familyId,
      publicId,
      studentId,
      status,
      `hash-${publicId}`,
      timestamp,
      timestamp,
      timestamp,
      status === "revoked" ? timestamp : null
    );
  } finally {
    db.close();
  }
}

function seedLearningContent(
  databasePath,
  familyId,
  studentId,
  { dueMathReview = false } = {}
) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    const timestamp = "2026-12-01T00:00:00.000Z";
    const termId = Number(
      db
        .prepare(
          `INSERT INTO en_terms (
            term, phonetic, pos, meaning_zh, example_en, example_zh,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "apple",
          "/ˈæpəl/",
          "n.",
          "苹果",
          "I eat an apple.",
          "我吃一个苹果。",
          timestamp,
          timestamp
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO vocab_items (
        student_id, subject, term_id, due_at, status, created_at, updated_at
      ) VALUES (?, 'english', ?, ?, 'active', ?, ?)`
    ).run(studentId, termId, "2026-12-18", timestamp, timestamp);
    const mathQuestionId = Number(
      db
        .prepare(
          `INSERT INTO mistakes (
            student_id, subject, question, correct_answer, analysis,
            knowledge_point, error_type, hint, method_steps, common_errors,
            diagnosis, status, due_at, created_at, updated_at
          ) VALUES (?, 'math', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'practicing', ?, ?, ?)`
        )
        .run(
          studentId,
          "3/4 + 1/4 等于多少？",
          "1",
          "分母相同时，分子相加。",
          "同分母分数加法",
          "计算错误",
          "分母不变，分子相加。",
          '["先确认分母相同","分子 3+1=4","4/4 化简为 1"]',
          '["把分母也相加"]',
          "先确认分数单位相同。",
          "2026-12-18T00:00:00.000Z",
          timestamp,
          timestamp
        ).lastInsertRowid
    );
    if (dueMathReview) {
      db.prepare(
        `INSERT INTO learning_review_items (
          family_id, student_id, subject, track_key, content_type, content_id,
          due_at, interval_days, review_count, status, policy_version,
          created_at, updated_at
        ) VALUES (?, ?, 'math', 'knowledge:同分母分数加法', 'mistake', ?,
                  ?, 1, 0, 'scheduled', 'm1-v3.0', ?, ?)`
      ).run(
        familyId,
        studentId,
        mathQuestionId,
        "2026-12-17T00:00:00.000Z",
        timestamp,
        timestamp
      );
    }
    assert.ok(familyId > 0);
  } finally {
    db.close();
  }
}

async function requestJson(url, { method = "GET", token, body, headers = {} } = {}) {
  const response = await rawFetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { "x-family-session": token } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const payload = await response.json();
  return { response, payload };
}

async function registerSecondFamily(baseUrl) {
  const adminLogin = await requestJson(`${baseUrl}/api/admin/login`, {
    method: "POST",
    body: {
      loginName: "http-learning-admin",
      password: "admin-pass-123"
    }
  });
  assert.equal(adminLogin.response.status, 200);
  const invite = await requestJson(`${baseUrl}/api/admin/invite-codes`, {
    method: "POST",
    body: { maxUses: 1, ttlDays: 1 },
    headers: { "x-platform-session": adminLogin.payload.token }
  });
  assert.equal(invite.response.status, 201);
  const registration = await requestJson(`${baseUrl}/api/auth/register`, {
    method: "POST",
    body: {
      inviteCode: invite.payload.code,
      familyName: "隔离家庭",
      loginName: "learning-other-parent",
      password: "learning-other-pass",
      childName: "隔离孩子",
      childGrade: 5
    }
  });
  assert.equal(registration.response.status, 201);
  return registration.payload.token;
}

test("浏览器学习接口使用家庭会话、幂等事件和不透明音频授权", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-http-")
  );
  createAudioFixture(directory);
  const server = await startServer({
    directory,
    env: {
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: "http-learning-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  const token = server.tenantToken();
  try {
    assert.ok(token);
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId);

    const anonymous = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        body: { kind: "dictation", subject: "english" }
      }
    );
    assert.equal(anonymous.response.status, 401);

    const created = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        token,
        body: {
          kind: "dictation",
          subject: "english",
          timeBudgetSeconds: 600
        }
      }
    );
    assert.equal(created.response.status, 201);
    const sessionId = created.payload.session.id;
    const audioId = created.payload.task.presentation.audioId;
    assert.match(audioId, /^aud_/);
    assert.equal(Object.hasOwn(created.payload.task.presentation, "answer"), false);
    assert.equal(
      created.payload.dictationPlan.limits.timeBudgetSeconds,
      600
    );
    assert.equal(created.payload.dictationPlan.planned.total, 1);

    const audio = await rawFetch(
      `${baseUrl}/api/learning/v2/audio/${audioId}?format=mp3`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get("content-type") || "", /audio\/mpeg/);
    assert.equal(await audio.text(), "fake-mp3-audio");

    const eventBody = {
      eventId: "evt_http_dictation_0001",
      kind: "submit_answer",
      payload: {
        answerMode: "typed",
        answer: "appl"
      }
    };
    const first = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}/events`,
      { method: "POST", token, body: eventBody }
    );
    assert.equal(first.response.status, 200);
    assert.equal(first.payload.result.correct, false);
    assert.equal(first.payload.task.taskKind, "dictation_repair");

    const replay = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}/events`,
      { method: "POST", token, body: eventBody }
    );
    assert.equal(replay.response.status, 200);
    assert.deepEqual(replay.payload, first.payload);

    const otherToken = await registerSecondFamily(baseUrl);
    const crossFamilySession = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}`,
      { token: otherToken }
    );
    assert.equal(crossFamilySession.response.status, 404);
    const crossFamilyAudio = await rawFetch(
      `${baseUrl}/api/learning/v2/audio/${audioId}?format=mp3`,
      { headers: { "x-family-session": otherToken } }
    );
    assert.equal(crossFamilyAudio.status, 404);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("浏览器数学图片题使用任务快照附件授权，不暴露题库图片地址", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-image-")
  );
  const server = await startServer({
    directory,
    env: {
      PLATFORM_ADMIN_LOGIN: "http-learning-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  const token = server.tenantToken();
  try {
    assert.ok(token);
    const upload = await rawFetch(`${baseUrl}/api/attachments?kind=question`, {
      method: "POST",
      headers: {
        "content-type": "image/png",
        "x-family-session": token
      },
      body: PNG
    });
    assert.equal(upload.status, 201);
    const attachment = await upload.json();

    const createdQuestion = await requestJson(`${baseUrl}/api/mistakes`, {
      method: "POST",
      token,
      body: {
        subject: "math",
        question: "1. 计算下面各题。",
        correctAnswer: "按图片中的算式依次计算",
        analysis: "先逐题核对运算顺序。",
        knowledgePoint: "分数四则运算",
        errorType: "计算错误",
        attachmentIds: [attachment.id]
      }
    });
    assert.equal(createdQuestion.response.status, 201);

    const createdSession = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        token,
        body: { kind: "math", subject: "math" }
      }
    );
    assert.equal(createdSession.response.status, 201);
    const sessionId = createdSession.payload.session.id;
    const task = createdSession.payload.task;
    assert.equal(task.presentation.question, "1. 计算下面各题。");
    assert.equal(task.presentation.assets.length, 1);
    const assetRef = task.presentation.assets[0].assetRef;
    assert.doesNotMatch(JSON.stringify(createdSession.payload), /storage_key/);

    const assetPath =
      `/api/learning/v2/sessions/${encodeURIComponent(sessionId)}` +
      `/tasks/${encodeURIComponent(task.id)}` +
      `/assets/${encodeURIComponent(assetRef)}`;
    const anonymous = await rawFetch(`${baseUrl}${assetPath}`);
    assert.equal(anonymous.status, 401);

    const authorized = await rawFetch(`${baseUrl}${assetPath}`, {
      headers: { "x-family-session": token }
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.headers.get("content-type"), "image/png");
    assert.match(
      authorized.headers.get("cache-control") || "",
      /private, no-store/
    );
    assert.deepEqual(Buffer.from(await authorized.arrayBuffer()), PNG);

    const otherToken = await registerSecondFamily(baseUrl);
    const crossFamily = await rawFetch(`${baseUrl}${assetPath}`, {
      headers: { "x-family-session": otherToken }
    });
    assert.equal(crossFamily.status, 404);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("内部学习接口遵守 Agent 服务契约、设备绑定和幂等事件", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-internal-")
  );
  createAudioFixture(directory);
  const server = await startServer({
    directory,
    env: { LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN }
  });
  const token = server.tenantToken();
  const { baseUrl } = server;
  try {
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId, {
      dueMathReview: true
    });
    {
      const db = new DatabaseSync(server.databasePath);
      try {
        const timestamp = "2026-12-01T00:00:00.000Z";
        const bookTermId = Number(
          db.prepare(
            `INSERT INTO en_terms (
              term, phonetic, pos, meaning_zh, example_en, example_zh,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            "book",
            "/bʊk/",
            "n.",
            "书",
            "This is a book.",
            "这是一本书。",
            timestamp,
            timestamp
          ).lastInsertRowid
        );
        db.prepare(
          `INSERT INTO vocab_items (
            student_id, subject, term_id, due_at, status, created_at, updated_at
          ) VALUES (?, 'english', ?, ?, 'active', ?, ?)`
        ).run(studentId, bookTermId, "2026-12-18", timestamp, timestamp);
      } finally {
        db.close();
      }
    }
    const devicePublicId = "dev_learning_http_0001";
    seedDevice(server.databasePath, {
      familyId,
      studentId,
      publicId: devicePublicId
    });

    const headers = {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(familyId),
      "x-xiaoan-child-id": String(studentId),
      "x-xiaoan-device-id": devicePublicId
    };
    const wrongToken = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          ...headers,
          authorization: "Bearer wrong-token"
        },
        body: { kind: "math", subject: "math", request_id: "req-wrong-0001" }
      }
    );
    assert.equal(wrongToken.response.status, 401);

    const missingScope = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${AGENT_TOKEN}` },
        body: { kind: "math", subject: "math", request_id: "req-missing-scope" }
      }
    );
    assert.equal(missingScope.response.status, 400);
    assert.equal(missingScope.payload.code, "AGENT_SCOPE_REQUIRED");

    const missingDevice = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${AGENT_TOKEN}`,
          "x-xiaoan-family-id": String(familyId),
          "x-xiaoan-child-id": String(studentId)
        },
        body: { kind: "math", subject: "math", request_id: "req-missing-device" }
      }
    );
    assert.equal(missingDevice.response.status, 400);
    assert.equal(missingDevice.payload.code, "LEARNING_DEVICE_REQUIRED");

    const invalidDevice = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          ...headers,
          "x-xiaoan-device-id": "dev_not_bound_here"
        },
        body: { kind: "math", subject: "math", request_id: "req-invalid-device" }
      }
    );
    assert.equal(invalidDevice.response.status, 403);
    assert.equal(
      invalidDevice.payload.code,
      "LEARNING_DEVICE_BINDING_INVALID"
    );

    const forgedChild = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-forged-child",
          studentId: studentId + 999
        }
      }
    );
    assert.equal(forgedChild.response.status, 403);
    assert.equal(forgedChild.payload.code, "LEARNING_CHILD_SCOPE_MISMATCH");

    const created = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-math-0001"
        }
      }
    );
    assert.equal(created.response.status, 201);
    assert.match(created.payload.session_id, /^ses_/);
    assert.equal(created.payload.kind, "math");
    assert.equal(created.payload.subject, "math");
    assert.equal(created.payload.state, "awaiting_response");
    assert.equal(created.payload.is_last_task, true);
    assert.ok(created.payload.allowed_actions.includes("submit_result"));
    assert.equal(typeof created.payload.speech, "string");
    assert.equal(
      Object.hasOwn(created.payload.presentation, "answer"),
      false
    );
    const sessionId = created.payload.session_id;

    const replayedStart = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-math-0001"
        }
      }
    );
    assert.equal(replayedStart.response.status, 201);
    assert.equal(replayedStart.payload.session_id, sessionId);

    const paused = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_internal_pause_01"
        },
        body: {
          event_id: "evt_internal_pause_01",
          name: "pause_session",
          payload: { source: "device" }
        }
      }
    );
    assert.equal(paused.response.status, 200);
    assert.equal(paused.payload.accepted, true);
    assert.equal(paused.payload.duplicate, false);
    assert.equal(paused.payload.session.session_id, sessionId);
    assert.equal(paused.payload.session.state, "paused");
    assert.deepEqual(paused.payload.session.allowed_actions, [
      "resume_session",
      "end_session"
    ]);

    const replayedPause = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_internal_pause_01"
        },
        body: {
          event_id: "evt_internal_pause_01",
          name: "pause_session",
          payload: { source: "device" }
        }
      }
    );
    assert.equal(replayedPause.response.status, 200);
    assert.equal(replayedPause.payload.duplicate, true);
    assert.equal(replayedPause.payload.session.state, "paused");

    const dictation = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "dictation",
          subject: "english",
          request_id: "req-dictation-0001"
        }
      }
    );
    assert.equal(dictation.response.status, 201);
    const audioId = dictation.payload.presentation.audio_id;
    assert.match(audioId, /^aud_/);
    assert.equal(dictation.payload.dictation_plan.limits.count, 24);
    assert.equal(dictation.payload.dictation_plan.planned.total, 2);
    assert.equal(
      dictation.payload.allowed_actions.includes("request_slow_audio"),
      false
    );
    assert.equal(
      dictation.payload.allowed_actions.includes("request_audio_replay"),
      true
    );
    assert.equal(dictation.payload.allowed_actions.includes("next_item"), true);
    assert.equal(
      dictation.payload.allowed_actions.includes("previous_item"),
      false
    );
    const audio = await rawFetch(
      `${baseUrl}/internal/v1/learning/audio/${audioId}?rate=normal`,
      { headers }
    );
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get("content-type") || "", /audio\/ogg/);
    assert.equal(await audio.text(), "OggS-fake-audio");

    const replayAudio = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_audio_replay_01"
        },
        body: {
          event_id: "evt_audio_replay_01",
          name: "request_audio_replay",
          payload: { source: "voice" }
        }
      }
    );
    assert.equal(replayAudio.response.status, 200);
    assert.equal(replayAudio.payload.session.presentation.audio_id, audioId);
    assert.equal(replayAudio.payload.session.presentation.rate, "normal");

    const nextItem = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_next_item_01"
        },
        body: {
          event_id: "evt_next_item_01",
          name: "next_item",
          payload: { source: "voice" }
        }
      }
    );
    assert.equal(nextItem.response.status, 200);
    assert.notEqual(nextItem.payload.session.presentation.audio_id, audioId);
    assert.ok(nextItem.payload.session.presentation.audio_id);
    assert.equal(
      nextItem.payload.session.allowed_actions.includes("previous_item"),
      true
    );

    const previousItem = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_previous_item_01"
        },
        body: {
          event_id: "evt_previous_item_01",
          name: "previous_item",
          payload: { source: "voice" }
        }
      }
    );
    assert.equal(previousItem.response.status, 200);
    assert.equal(previousItem.payload.session.presentation.audio_id, audioId);
    assert.equal(
      previousItem.payload.session.allowed_actions.includes("next_item"),
      true
    );
    assert.equal(
      previousItem.payload.session.allowed_actions.includes("previous_item"),
      false
    );

    const forwardAgain = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_next_item_02"
        },
        body: {
          event_id: "evt_next_item_02",
          name: "next_item",
          payload: { source: "voice" }
        }
      }
    );
    assert.equal(forwardAgain.response.status, 200);
    assert.notEqual(forwardAgain.payload.session.presentation.audio_id, audioId);

    const submitted = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_dictation_submit_1"
        },
        body: {
          event_id: "evt_dictation_submit_1",
          name: "submit_result",
          payload: {
            source: "voice",
            answerMode: "typed",
            answer: "appl"
          }
        }
      }
    );
    assert.equal(submitted.response.status, 200);
    assert.equal(submitted.payload.accepted, true);
    assert.notEqual(
      submitted.payload.session.presentation.audio_id,
      audioId
    );

    const wrongScope = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}`,
      {
        headers: {
          ...headers,
          "x-xiaoan-child-id": String(studentId + 999)
        }
      }
    );
    assert.equal(wrongScope.response.status, 403);
    assert.equal(wrongScope.payload.code, "LEARNING_DEVICE_BINDING_INVALID");
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("内部数学接口没有到期错题时返回明确冲突，不回退到诊断题", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-no-due-")
  );
  const server = await startServer({
    directory,
    env: { LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN }
  });
  const token = server.tenantToken();
  const { baseUrl } = server;
  try {
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId);
    const devicePublicId = "dev_learning_no_due_0001";
    seedDevice(server.databasePath, {
      familyId,
      studentId,
      publicId: devicePublicId
    });

    const internal = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${AGENT_TOKEN}`,
          "x-xiaoan-family-id": String(familyId),
          "x-xiaoan-child-id": String(studentId),
          "x-xiaoan-device-id": devicePublicId
        },
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-math-no-due-0001"
        }
      }
    );
    assert.equal(internal.response.status, 409);
    assert.equal(internal.payload.code, "LEARNING_NO_DUE_MATH_REVIEW");
    assert.equal(
      internal.payload.error,
      "今天没有需要复习的数学错题"
    );

    const browser = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        token,
        body: {
          kind: "math",
          subject: "math",
          requestId: "web-math-diagnostic-0001"
        }
      }
    );
    assert.equal(browser.response.status, 201);
    assert.equal(browser.payload.task.phase, "diagnostic");
    assert.equal(
      browser.payload.task.presentation.question,
      "3/4 + 1/4 等于多少？"
    );
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("内部学习页面代理只返回当前设备会话的安全墨水瓶页面", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-pages-")
  );
  createAudioFixture(directory);
  const server = await startServer({
    directory,
    env: {
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: "http-learning-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  try {
    const token = server.tenantToken();
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId, {
      dueMathReview: true
    });
    const devicePublicId = "dev_learning_page_0001";
    const secondDeviceId = "dev_learning_page_0002";
    seedDevice(server.databasePath, {
      familyId,
      studentId,
      publicId: devicePublicId
    });
    seedDevice(server.databasePath, {
      familyId,
      studentId,
      publicId: secondDeviceId
    });

    const db = new DatabaseSync(server.databasePath);
    let chineseTermId;
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      const timestamp = "2026-12-01T00:00:00.000Z";
      chineseTermId = Number(
        db
          .prepare(
            `INSERT INTO zh_terms (
              word, kind, pinyin_primary, meaning, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            "春天",
            "word",
            "chūn tiān",
            "春季，一年的第一季",
            timestamp,
            timestamp
          ).lastInsertRowid
      );
      db.prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'chinese', ?, ?, 'active', ?, ?)`
      ).run(studentId, chineseTermId, "2026-12-18", timestamp, timestamp);
    } finally {
      db.close();
    }

    const headers = {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(familyId),
      "x-xiaoan-child-id": String(studentId),
      "x-xiaoan-device-id": devicePublicId
    };
    const createSession = (body) =>
      requestJson(`${baseUrl}/internal/v1/learning/sessions`, {
        method: "POST",
        headers,
        body
      });
    const sendEvent = (sessionId, eventId, name, payload = {}) =>
      requestJson(
        `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
        {
          method: "POST",
          headers: {
            ...headers,
            "idempotency-key": eventId
          },
          body: { event_id: eventId, name, payload: { source: "device", ...payload } }
        }
      );
    const fetchPage = (pageId, requestHeaders, extraHeaders = {}) =>
      rawFetch(`${baseUrl}/internal/v1/learning/pages/${pageId}`, {
        headers: { ...requestHeaders, ...extraHeaders }
      });

    const math = await createSession({
      kind: "math",
      subject: "math",
      request_id: "page-math-0001"
    });
    assert.equal(math.response.status, 201);
    const mathSessionId = math.payload.session_id;
    const mathPageId = math.payload.presentation.page_id;
    assert.match(mathPageId, /^page_[a-f0-9]{32}$/);
    assert.notEqual(mathPageId, mathSessionId);

    const sameSession = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${mathSessionId}`,
      { headers }
    );
    assert.equal(sameSession.response.status, 200);
    assert.equal(sameSession.payload.presentation.page_id, mathPageId);

    const mathPageResponse = await fetchPage(mathPageId, headers);
    assert.equal(mathPageResponse.status, 200);
    assert.equal(
      mathPageResponse.headers.get("content-type"),
      "application/octet-stream"
    );
    assert.equal(mathPageResponse.headers.get("content-length"), "48000");
    assert.equal(mathPageResponse.headers.get("content-encoding"), null);
    const mathEtag = mathPageResponse.headers.get("etag");
    assert.ok(mathEtag);
    assert.equal(mathPageResponse.headers.get("x-etag"), mathEtag);
    assert.equal(mathPageResponse.headers.get("x-layout-version"), "eink-learning-v3");
    assert.equal(mathPageResponse.headers.get("x-page-type"), "math_question");
    assert.equal(mathPageResponse.headers.get("x-cache-epoch"), "1");
    assert.equal(
      Number.isNaN(Date.parse(mathPageResponse.headers.get("x-page-expires-at"))),
      false
    );
    assert.match(
      mathPageResponse.headers.get("cache-control"),
      /private.*no-transform/
    );
    const mathFrame = Buffer.from(await mathPageResponse.arrayBuffer());
    assert.equal(mathFrame.length, 48000);
    assert.ok(mathFrame.some((byte) => byte !== 0xff));

    const largePageResponse = await rawFetch(
      `${baseUrl}/internal/v1/learning/pages/${mathPageId}?text_scale=large`,
      { headers }
    );
    assert.equal(largePageResponse.status, 200);
    const largeEtag = largePageResponse.headers.get("etag");
    assert.ok(largeEtag);
    assert.notEqual(largeEtag, mathEtag);
    const largeFrame = Buffer.from(await largePageResponse.arrayBuffer());
    assert.equal(largeFrame.length, 48000);
    assert.notDeepEqual(largeFrame, mathFrame);

    const cachedLargePage = await rawFetch(
      `${baseUrl}/internal/v1/learning/pages/${mathPageId}?text_scale=large`,
      {
        headers: { ...headers, "if-none-match": largeEtag }
      }
    );
    assert.equal(cachedLargePage.status, 304);
    assert.equal(cachedLargePage.headers.get("etag"), largeEtag);

    const cachedDefaultPage = await rawFetch(
      `${baseUrl}/internal/v1/learning/pages/${mathPageId}`,
      {
        headers: { ...headers, "if-none-match": mathEtag }
      }
    );
    assert.equal(cachedDefaultPage.status, 304);
    assert.equal(cachedDefaultPage.headers.get("etag"), mathEtag);

    const invalidScale = await rawFetch(
      `${baseUrl}/internal/v1/learning/pages/${mathPageId}?text_scale=giant`,
      { headers }
    );
    assert.equal(invalidScale.status, 400);
    assert.equal((await invalidScale.json()).code, "LEARNING_TEXT_SCALE_INVALID");

    const notModified = await fetchPage(mathPageId, headers, {
      "if-none-match": mathEtag
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers.get("x-page-type"), "math_question");
    assert.equal(notModified.headers.get("x-cache-epoch"), "1");
    assert.equal(
      notModified.headers.get("x-page-expires-at"),
      mathPageResponse.headers.get("x-page-expires-at")
    );
    assert.equal((await notModified.arrayBuffer()).byteLength, 0);

    const checkDb = new DatabaseSync(server.databasePath, { readOnly: true });
    try {
      const grant = checkDb
        .prepare(
          `SELECT page_type, render_payload_json
           FROM learning_page_grants WHERE page_id = ?`
        )
        .get(mathPageId);
      const payload = JSON.parse(grant.render_payload_json);
      assert.equal(grant.page_type, "math_question");
      assert.equal(payload.body, "3/4 + 1/4 等于多少？");
      assert.equal(Object.hasOwn(payload, "answer"), false);
      assert.equal(Object.hasOwn(payload, "analysis"), false);
    } finally {
      checkDb.close();
    }

    const otherDevice = await fetchPage(mathPageId, {
      ...headers,
      "x-xiaoan-device-id": secondDeviceId
    });
    assert.equal(otherDevice.status, 404);
    assert.equal((await otherDevice.json()).code, "LEARNING_PAGE_NOT_FOUND");

    const otherToken = await registerSecondFamily(baseUrl);
    const otherFamily = await requestJson(`${baseUrl}/api/family`, {
      token: otherToken
    });
    const otherFamilyId = otherFamily.payload.family.id;
    const otherStudentId = otherFamily.payload.students[0].id;
    const otherDevicePublicId = "dev_learning_page_other";
    seedDevice(server.databasePath, {
      familyId: otherFamilyId,
      studentId: otherStudentId,
      publicId: otherDevicePublicId
    });
    const crossFamily = await fetchPage(mathPageId, {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(otherFamilyId),
      "x-xiaoan-child-id": String(otherStudentId),
      "x-xiaoan-device-id": otherDevicePublicId
    });
    assert.equal(crossFamily.status, 404);

    const hint = await sendEvent(
      mathSessionId,
      "evt_page_math_hint_01",
      "request_hint"
    );
    assert.equal(hint.response.status, 200);
    const hintPageId = hint.payload.session.presentation.page_id;
    assert.match(hintPageId, /^page_[a-f0-9]{32}$/);
    assert.notEqual(hintPageId, mathPageId);
    const staleQuestion = await fetchPage(mathPageId, headers);
    assert.equal(staleQuestion.status, 409);
    assert.equal((await staleQuestion.json()).code, "LEARNING_PAGE_STALE");
    const hintPage = await fetchPage(hintPageId, headers);
    assert.equal(hintPage.status, 200);
    assert.equal(Buffer.from(await hintPage.arrayBuffer()).length, 48000);

    const revealed = await sendEvent(
      mathSessionId,
      "evt_page_math_reveal_01",
      "reveal_answer"
    );
    assert.equal(revealed.response.status, 200);
    const retryPageId = revealed.payload.session.presentation.page_id;
    assert.match(retryPageId, /^page_[a-f0-9]{32}$/);
    assert.notEqual(retryPageId, hintPageId);
    const staleHint = await fetchPage(hintPageId, headers);
    assert.equal(staleHint.status, 409);
    const retryPage = await fetchPage(retryPageId, headers);
    assert.equal(retryPage.status, 200);
    assert.equal(Buffer.from(await retryPage.arrayBuffer()).length, 48000);

    const completed = await sendEvent(
      mathSessionId,
      "evt_page_math_complete_01",
      "complete_session"
    );
    assert.equal(completed.response.status, 200);
    const completedPage = await fetchPage(retryPageId, headers);
    assert.equal(completedPage.status, 409);
    assert.equal((await completedPage.json()).code, "LEARNING_PAGE_STALE");

    const english = await createSession({
      kind: "dictation",
      subject: "english",
      request_id: "page-english-0001"
    });
    assert.equal(english.response.status, 201);
    const englishPageId = english.payload.presentation.page_id;
    assert.match(englishPageId, /^page_[a-f0-9]{32}$/);
    const englishPage = await fetchPage(englishPageId, headers);
    assert.equal(englishPage.status, 200);
    assert.equal(Buffer.from(await englishPage.arrayBuffer()).length, 48000);

    const chinese = await createSession({
      kind: "dictation",
      subject: "chinese",
      request_id: "page-chinese-0001"
    });
    assert.equal(chinese.response.status, 201);
    const chinesePageId = chinese.payload.presentation.page_id;
    assert.match(chinesePageId, /^page_[a-f0-9]{32}$/);
    const chinesePage = await fetchPage(chinesePageId, headers);
    assert.equal(chinesePage.status, 200);
    assert.equal(Buffer.from(await chinesePage.arrayBuffer()).length, 48000);

    const englishCompleted = await sendEvent(
      english.payload.session_id,
      "evt_page_english_complete_01",
      "complete_session"
    );
    assert.equal(englishCompleted.response.status, 200);
    assert.equal(englishCompleted.payload.session.state, "completed");
    const completionPageId =
      englishCompleted.payload.session.presentation.page_id;
    assert.match(completionPageId, /^page_[a-f0-9]{32}$/);
    const completionPage = await fetchPage(completionPageId, headers);
    assert.equal(completionPage.status, 200);
    assert.equal(
      completionPage.headers.get("content-type"),
      "application/octet-stream"
    );
    assert.equal(
      completionPage.headers.get("x-page-type"),
      "dictation_complete"
    );
    assert.equal(
      Buffer.from(await completionPage.arrayBuffer()).length,
      48000
    );
    const stalePrompt = await fetchPage(englishPageId, headers);
    assert.equal(stalePrompt.status, 409);
    assert.equal((await stalePrompt.json()).code, "LEARNING_PAGE_STALE");
    const completionFromOtherDevice = await fetchPage(completionPageId, {
      ...headers,
      "x-xiaoan-device-id": secondDeviceId
    });
    assert.equal(completionFromOtherDevice.status, 404);

    const inspectDb = new DatabaseSync(server.databasePath, { readOnly: true });
    try {
      const rows = inspectDb
        .prepare(
          `SELECT page_id, page_type, render_payload_json
           FROM learning_page_grants
           WHERE page_id IN (?, ?, ?, ?)`
        )
        .all(englishPageId, chinesePageId, hintPageId, retryPageId);
      const byId = new Map(rows.map((row) => [row.page_id, row]));
      assert.equal(byId.get(englishPageId).page_type, "dictation_prompt");
      assert.equal(
        JSON.parse(byId.get(englishPageId).render_payload_json).variant,
        "dictation_cue"
      );
      assert.equal(
        byId.get(englishPageId).render_payload_json.includes("apple"),
        false
      );
      assert.equal(byId.get(englishPageId).render_payload_json.includes("苹果"), true);
      assert.equal(byId.get(chinesePageId).page_type, "dictation_prompt");
      assert.equal(
        byId.get(chinesePageId).render_payload_json.includes("春天"),
        false
      );
      assert.equal(
        byId.get(chinesePageId).render_payload_json.includes("chūn tiān"),
        true
      );
      assert.equal(byId.get(hintPageId).page_type, "math_hint");
      assert.match(byId.get(hintPageId).render_payload_json, /分母不变/);
      assert.equal(byId.get(retryPageId).page_type, "math_retry");
      assert.equal(
        Object.hasOwn(
          JSON.parse(byId.get(retryPageId).render_payload_json),
          "answer"
        ),
        false
      );
      const completionGrant = inspectDb
        .prepare(
          `SELECT page_type, render_payload_json
           FROM learning_result_page_grants WHERE page_id = ?`
        )
        .get(completionPageId);
      assert.equal(completionGrant.page_type, "dictation_complete");
      const completionPayload = JSON.parse(
        completionGrant.render_payload_json
      );
      assert.equal(completionPayload.variant, "dictation_answers");
      assert.deepEqual(completionPayload.answers, ["apple"]);
    } finally {
      inspectDb.close();
    }

    const longEnglishAnswers = [
      "Where did you go over the summer holidays, Binbin?",
      "I visited the \"Gingerbread House\" last Saturday.",
      "It was great! I climbed the Great Wall.",
      "We went to see the Terracotta Warriors."
    ];
    const validEnglishAnswers = [
      "apple",
      "balance",
      "courage",
      "dictionary",
      "environment",
      "favorite",
      "geography",
      "holiday",
      "important",
      "journey",
      "knowledge",
      "library",
      "museum",
      "natural",
      "opinion",
      "picture",
      "question",
      "restaurant",
      "science",
      "treasure",
      "university",
      "village",
      "weather",
      "yellow",
      "zebra"
    ];
    assert.equal(validEnglishAnswers.length, 25);
    assert.ok(validEnglishAnswers.every(dictationAnswerFits));
    assert.ok(longEnglishAnswers.every((answer) => !dictationAnswerFits(answer)));

    const seedEnglishDb = new DatabaseSync(server.databasePath);
    try {
      seedEnglishDb.exec("PRAGMA foreign_keys = ON;");
      const timestamp = "2026-12-01T00:00:00.000Z";
      const insertTerm = seedEnglishDb.prepare(
        `INSERT INTO en_terms (
          term, phonetic, pos, meaning_zh, example_en, example_zh,
          created_at, updated_at
        ) VALUES (?, ?, 'n.', ?, ?, ?, ?, ?)`
      );
      const insertItem = seedEnglishDb.prepare(
        `INSERT INTO vocab_items (
          student_id, subject, term_id, due_at, status, created_at, updated_at
        ) VALUES (?, 'english', ?, ?, 'active', ?, ?)`
      );
      for (const term of [
        ...validEnglishAnswers.filter((answer) => answer !== "apple"),
        ...longEnglishAnswers
      ]) {
        const termId = Number(
          insertTerm.run(
            term,
            `/${term}/`,
            `释义-${term}`,
            `Example ${term}.`,
            `${term} 的例句。`,
            timestamp,
            timestamp
          ).lastInsertRowid
        );
        insertItem.run(
          studentId,
          termId,
          "2026-12-18",
          timestamp,
          timestamp
        );
      }
    } finally {
      seedEnglishDb.close();
    }

    const filteredEnglish = await createSession({
      kind: "dictation",
      subject: "english",
      request_id: "page-english-filtered-0001"
    });
    assert.equal(filteredEnglish.response.status, 201);
    assert.equal(filteredEnglish.payload.dictation_plan.limits.count, 24);
    assert.equal(filteredEnglish.payload.dictation_plan.limits.dailyLimit, 25);
    assert.equal(
      filteredEnglish.payload.dictation_plan.available.newWords,
      validEnglishAnswers.length
    );
    assert.equal(
      filteredEnglish.payload.dictation_plan.planned.newWords,
      24
    );
    assert.equal(
      filteredEnglish.payload.dictation_plan.planned.total,
      24
    );
    assert.equal(
      filteredEnglish.payload.dictation_plan.deferred.newWords,
      1
    );
    const filteredSessionId = filteredEnglish.payload.session_id;
    const taskDb = new DatabaseSync(server.databasePath, { readOnly: true });
    try {
      const taskTerms = taskDb
        .prepare(
          `SELECT g.term
           FROM learning_tasks t
           JOIN learning_audio_grants g ON g.task_id = t.id
           WHERE t.session_id = ?
           ORDER BY t.position`
        )
        .all(filteredSessionId)
        .map((row) => row.term);
      assert.equal(taskTerms.length, 24);
      assert.ok(taskTerms.every(dictationAnswerFits));
      assert.ok(
        taskTerms.every((term) => !longEnglishAnswers.includes(term))
      );
    } finally {
      taskDb.close();
    }

    const filteredCompleted = await sendEvent(
      filteredSessionId,
      "evt_page_english_filtered_complete_01",
      "complete_session"
    );
    assert.equal(filteredCompleted.response.status, 200);
    const filteredCompletionPageId =
      filteredCompleted.payload.session.presentation.page_id;
    assert.match(filteredCompletionPageId, /^page_[a-f0-9]{32}$/);
    const filteredCompletionPage = await fetchPage(
      filteredCompletionPageId,
      headers
    );
    assert.equal(filteredCompletionPage.status, 200);
    assert.equal(
      filteredCompletionPage.headers.get("x-page-type"),
      "dictation_complete"
    );
    assert.equal(
      Buffer.from(await filteredCompletionPage.arrayBuffer()).length,
      48000
    );
    const filteredResultDb = new DatabaseSync(server.databasePath, {
      readOnly: true
    });
    try {
      const filteredGrant = filteredResultDb
        .prepare(
          `SELECT render_payload_json
           FROM learning_result_page_grants
           WHERE page_id = ?`
        )
        .get(filteredCompletionPageId);
      const filteredPayload = JSON.parse(
        filteredGrant.render_payload_json
      );
      assert.equal(filteredPayload.variant, "dictation_answers");
      assert.equal(filteredPayload.answers.length, 24);
      assert.ok(filteredPayload.answers.every(dictationAnswerFits));
      assert.ok(
        filteredPayload.answers.every(
          (answer) => !longEnglishAnswers.includes(answer)
        )
      );
    } finally {
      filteredResultDb.close();
    }

    const expiring = await createSession({
      kind: "math",
      subject: "math",
      request_id: "page-math-expire-0001"
    });
    const expiringPageId = expiring.payload.presentation.page_id;
    const expireDb = new DatabaseSync(server.databasePath);
    try {
      expireDb
        .prepare(
          "UPDATE learning_page_grants SET expires_at = ? WHERE page_id = ?"
        )
        .run("2000-01-01T00:00:00.000Z", expiringPageId);
    } finally {
      expireDb.close();
    }
    const expired = await fetchPage(expiringPageId, headers);
    assert.equal(expired.status, 410);
    assert.equal((await expired.json()).code, "LEARNING_PAGE_EXPIRED");

    const revokedDb = new DatabaseSync(server.databasePath);
    try {
      revokedDb
        .prepare(
          `UPDATE devices
           SET status = 'revoked', revoked_at = ?, updated_at = ?
           WHERE public_id = ?`
        )
        .run(
          "2026-12-18T12:00:00.000Z",
          "2026-12-18T12:00:00.000Z",
          devicePublicId
        );
    } finally {
      revokedDb.close();
    }
    const revoked = await fetchPage(hintPageId, headers);
    assert.equal(revoked.status, 403);
    assert.equal(
      (await revoked.json()).code,
      "LEARNING_DEVICE_BINDING_INVALID"
    );
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
