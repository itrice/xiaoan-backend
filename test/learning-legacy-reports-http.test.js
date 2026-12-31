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

const ADMIN_LOGIN = "legacy-report-admin";
const ADMIN_PASSWORD = "legacy-report-admin-pass-123";
const DEVICE_TOKEN = "legacy-report-device-token";
const DEVICE_PUBLIC_ID = "dev_legacy_report_0001";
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

function insertSnapshot(databasePath, {
  studentId,
  reportType,
  periodKey,
  payload,
  textbookLabel = "人教版六年级全册",
  createdAt = TIMESTAMP
}) {
  withDatabase(databasePath, (db) => {
    db.prepare(
      `INSERT OR REPLACE INTO report_snapshots (
        student_id, report_type, period_key, textbook_id, textbook_label,
        payload_json, switch_log_id, created_at
      ) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?)`
    ).run(
      studentId,
      reportType,
      periodKey,
      textbookLabel,
      typeof payload === "string" ? payload : JSON.stringify(payload),
      createdAt
    );
  });
}

function dailyPayload(overrides = {}) {
  return {
    kind: "daily",
    period: {
      from: "2026-11-10T00:00:00.000Z",
      to: "2026-11-10T23:59:59.999Z"
    },
    policyVersion: "legacy",
    hasData: true,
    insufficientData: false,
    dueCount: 2,
    totals: {
      mistakes: 3,
      activeMistakes: 1,
      masteredMistakes: 2,
      relearningMistakes: 0,
      attempts: 2,
      correctAttempts: 2,
      partialAttempts: 0,
      incorrectAttempts: 0,
      independentCorrectAttempts: 1,
      hintDependentCorrectAttempts: 0,
      hints: 1
    },
    rates: {
      accuracy: 1,
      independentCorrectRate: 0.5,
      hintDependencyRate: 0,
      independentAnswerRate: 1
    },
    knowledgePoints: [
      {
        knowledgePoint: "百分数",
        unit: "人教版 第6单元",
        unitMatched: true,
        mistakes: 3,
        activeMistakes: 1,
        masteredMistakes: 2,
        relearningMistakes: 0,
        attempts: 2,
        correctAttempts: 2,
        independentCorrectAttempts: 1,
        hintDependentAttempts: 0,
        hints: 1,
        mastery: 67
      }
    ],
    masteryChanges: {
      toMastered: 1,
      toRelearning: 0,
      items: [
        {
          knowledgePoint: "百分数",
          question: "秘密题目不应返回-9431",
          previousStatus: "practicing",
          nextStatus: "mastered",
          outcome: "correct",
          independent: true,
          createdAt: "2026-11-10T02:00:00.000Z"
        }
      ]
    },
    childSummary: {
      headline: "今天完成了 2 次作答",
      sentences: [
        "今天完成 2 次作答，其中 2 次全部答对。",
        "今天使用了 1 次提示；提示帮助不计入独立掌握。"
      ],
      nextStep: "接下来可以先复习 2 道到期的题。"
    },
    limitations: ["没有可用于判断独立作答与提示依赖的作答记录。"],
    textbookScope: {
      textbookId: 1,
      label: "人教版六年级全册",
      grade: 6,
      semester: "all",
      note: "按当时教材"
    },
    secretOnlyField: "do-not-return-6719",
    ...overrides
  };
}

function weeklyPayload(overrides = {}) {
  return {
    kind: "weekly",
    period: {
      from: "2026-11-03T00:00:00.000Z",
      to: "2026-11-09T23:59:59.999Z"
    },
    hasData: true,
    insufficientData: false,
    dueCount: 1,
    totals: dailyPayload().totals,
    rates: dailyPayload().rates,
    knowledgePoints: dailyPayload().knowledgePoints,
    masteryChanges: dailyPayload().masteryChanges,
    parentReport: {
      statements: [
        {
          text: "本周完成 2 次作答，其中 2 次全部答对。",
          basis: { metric: "attempts", value: 2 }
        }
      ],
      summaryText: "本周完成 2 次作答，其中 2 次全部答对。",
      limitations: ["本周可用于判断提示依赖的作答少于 3 次，比例仅供事实参考。"],
      knowledgePoints: dailyPayload().knowledgePoints,
      masteryChanges: [
        {
          knowledgePoint: "百分数",
          previousStatus: "practicing",
          nextStatus: "mastered",
          outcome: "correct",
          independent: true,
          createdAt: "2026-11-09T02:00:00.000Z"
        }
      ]
    },
    textbookScope: {
      label: "人教版六年级全册",
      grade: 6,
      semester: "all",
      note: "按当时教材"
    },
    ...overrides
  };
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

async function seedDevice(databasePath, { familyId, studentId }) {
  withDatabase(databasePath, (db) => {
    db.prepare(
      `INSERT INTO devices (
        family_id, public_id, name, kind, bound_student_id, status,
        token_hash, paired_at, created_at, updated_at, revoked_at
      ) VALUES (?, ?, '历史报告测试终端', 'eink', ?, 'active', ?, ?, ?, ?, NULL)`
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
        familyName: "历史报告隔离家庭",
        loginName: "legacy-report-other-parent",
        password: "legacy-report-other-pass-123",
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

test("历史报告快照可只读查看，题库变化不改写历史", async () => {
  const server = await startServer({
    prefix: "xiaoan-legacy-reports-",
    env: {
      PLATFORM_ADMIN_LOGIN: ADMIN_LOGIN,
      PLATFORM_ADMIN_PASSWORD: ADMIN_PASSWORD
    }
  });
  try {
    const token = server.tenantToken();
    assert.ok(token);
    const { baseUrl, databasePath } = server;
    const { studentId } = await getDefaultFamily(baseUrl, token);
    const daily = dailyPayload();
    insertSnapshot(databasePath, {
      studentId,
      reportType: "daily",
      periodKey: "2026-11-10",
      payload: daily,
      createdAt: "2026-11-11T01:00:00.000Z"
    });
    insertSnapshot(databasePath, {
      studentId,
      reportType: "weekly",
      periodKey: "2026-11-09",
      payload: weeklyPayload(),
      createdAt: "2026-11-10T01:00:00.000Z"
    });
    insertSnapshot(databasePath, {
      studentId,
      reportType: "daily",
      periodKey: "2026-11-08",
      payload: "{broken-json",
      createdAt: "2026-11-09T01:00:00.000Z"
    });

    const list = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(list.response, 200);
    assert.equal(list.payload.schemaVersion, 1);
    assert.equal(list.payload.childId, String(studentId));
    assert.equal(list.payload.count, 3);
    assert.deepEqual(
      list.payload.reports.map((item) => [
        item.reportType,
        item.periodKey,
        item.snapshotStatus
      ]),
      [
        ["daily", "2026-11-10", "available"],
        ["weekly", "2026-11-09", "available"],
        ["daily", "2026-11-08", "unavailable"]
      ]
    );

    const detail = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-10`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(detail.response, 200);
    assert.equal(detail.payload.report.reportType, "daily");
    assert.equal(detail.payload.report.periodKey, "2026-11-10");
    assert.equal(detail.payload.report.snapshotStatus, "available");
    assert.equal(detail.payload.report.textbookScope.note, "按当时教材");
    assert.equal(detail.payload.report.totals.attempts, 2);
    assert.equal(detail.payload.report.summary.headline, "今天完成了 2 次作答");
    assert.equal(detail.payload.report.knowledgePoints.length, 1);
    assert.equal(
      detail.payload.report.knowledgePoints[0].knowledgePoint,
      "百分数"
    );
    assert.equal(
      detail.payload.report.masteryChanges.items[0].previousStatus,
      "practicing"
    );
    assert.equal(
      JSON.stringify(detail.payload).includes("秘密题目不应返回-9431"),
      false
    );
    assert.equal(
      JSON.stringify(detail.payload).includes("do-not-return-6719"),
      false
    );

    withDatabase(databasePath, (db) => {
      const currentStudentId = Number(
        db
          .prepare("SELECT id FROM students ORDER BY id LIMIT 1")
          .get().id
      );
      db.prepare(
        `INSERT INTO mistakes (
          student_id, subject, question, correct_answer, analysis,
          knowledge_point, error_type, hint, method_steps, common_errors,
          diagnosis, status, due_at, created_at, updated_at
        ) VALUES (?, 'math', '后来新增的题', '42', '分析', '百分数',
                  '计算错误', '提示', '[]', '[]', '诊断', 'practicing',
                  ?, ?, ?)`
      ).run(
        currentStudentId,
        TIMESTAMP,
        TIMESTAMP,
        TIMESTAMP
      );
    });
    const unchanged = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-10`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(unchanged.response, 200);
    assert.equal(unchanged.payload.report.totals.attempts, 2);
    assert.equal(
      unchanged.payload.report.knowledgePoints[0].mistakes,
      3
    );

    const weekly = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/weekly/2026-11-09`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(weekly.response, 200);
    assert.equal(weekly.payload.report.reportType, "weekly");
    assert.equal(
      weekly.payload.report.summary.headline,
      "本周完成 2 次作答，其中 2 次全部答对。"
    );
    assert.equal(
      weekly.payload.report.limitations.length,
      1
    );

    const unavailable = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-08`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(unavailable.response, 200);
    assert.equal(
      unavailable.payload.report.snapshotStatus,
      "unavailable"
    );
    assert.equal(
      unavailable.payload.report.unavailableReason,
      "snapshot_payload_unavailable"
    );
    assert.equal(unavailable.payload.report.totals, undefined);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});

test("历史报告接口强制家庭与孩子隔离，并限制为家长只读", async () => {
  const server = await startServer({
    prefix: "xiaoan-legacy-reports-security-",
    env: {
      PLATFORM_ADMIN_LOGIN: ADMIN_LOGIN,
      PLATFORM_ADMIN_PASSWORD: ADMIN_PASSWORD
    }
  });
  try {
    const token = server.tenantToken();
    assert.ok(token);
    const { baseUrl, databasePath } = server;
    const { familyId, studentId } = await getDefaultFamily(baseUrl, token);
    insertSnapshot(databasePath, {
      studentId,
      reportType: "daily",
      periodKey: "2026-11-10",
      payload: dailyPayload()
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
    insertSnapshot(databasePath, {
      studentId: siblingId,
      reportType: "weekly",
      periodKey: "2026-11-09",
      payload: weeklyPayload()
    });

    const switchSibling = await requestJson(
      `${baseUrl}/api/family/current-student`,
      {
        method: "PUT",
        headers: familyHeaders(token),
        body: { studentId: siblingId }
      }
    );
    assert.equal(switchSibling.response.status, 200);

    const siblingList = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(siblingList.response, 200);
    assert.equal(siblingList.payload.count, 1);
    assert.equal(siblingList.payload.reports[0].reportType, "weekly");
    const crossChild = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-10`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(crossChild.response, 404);
    assert.equal(crossChild.payload.code, "LEGACY_REPORT_NOT_FOUND");

    await requestJson(`${baseUrl}/api/family/current-student`, {
      method: "PUT",
      headers: familyHeaders(token),
      body: { studentId }
    });

    const adminToken = await loginPlatformAdmin(baseUrl);
    const otherFamily = await registerSecondFamily(baseUrl, adminToken);
    const otherFamilyList = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`,
      { headers: familyHeaders(otherFamily.token) }
    );
    assertPrivateJson(otherFamilyList.response, 200);
    assert.equal(otherFamilyList.payload.count, 0);
    const otherFamilyDetail = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-10`,
      { headers: familyHeaders(otherFamily.token) }
    );
    assertPrivateJson(otherFamilyDetail.response, 404);

    const anonymous = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`
    );
    assertPrivateJson(anonymous.response, 401);

    const adminBypass = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`,
      { headers: { "x-platform-session": adminToken } }
    );
    assertPrivateJson(adminBypass.response, 403);
    assert.equal(adminBypass.payload.code, "LEGACY_REPORT_FORBIDDEN");

    await seedDevice(databasePath, { familyId, studentId });
    const deviceAccess = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history`,
      { headers: { "x-device-session": DEVICE_TOKEN } }
    );
    assertPrivateJson(deviceAccess.response, 403);
    assert.equal(deviceAccess.payload.code, "LEGACY_REPORT_FORBIDDEN");

    for (const [path, code] of [
      [
        "/api/learning/v2/reports/history/monthly/2026-11-10",
        "LEGACY_REPORT_TYPE_INVALID"
      ],
      [
        "/api/learning/v2/reports/history/daily/2026-02-30",
        "LEGACY_REPORT_PERIOD_INVALID"
      ],
      [
        "/api/learning/v2/reports/history/daily/not-a-date",
        "LEGACY_REPORT_PERIOD_INVALID"
      ]
    ]) {
      const invalid = await requestJson(`${baseUrl}${path}`, {
        headers: familyHeaders(token)
      });
      assertPrivateJson(invalid.response, 400);
      assert.equal(invalid.payload.code, code);
    }

    for (const path of [
      "/api/learning/v2/reports/history",
      "/api/learning/v2/reports/history/daily/2026-11-10"
    ]) {
      const denied = await requestJson(`${baseUrl}${path}`, {
        method: "POST",
        headers: familyHeaders(token),
        body: { edit: true }
      });
      assertPrivateJson(denied.response, 405);
      assert.equal(
        denied.payload.code,
        "LEGACY_REPORT_METHOD_NOT_ALLOWED"
      );
    }

    const missing = await requestJson(
      `${baseUrl}/api/learning/v2/reports/history/daily/2026-11-11`,
      { headers: familyHeaders(token) }
    );
    assertPrivateJson(missing.response, 404);

    const logs = server.logs();
    assert.equal(logs.includes("秘密题目不应返回-9431"), false);
    assert.equal(logs.includes("do-not-return-6719"), false);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});
