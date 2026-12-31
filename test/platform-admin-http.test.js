import test from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, jsonBody } from "./helpers/http-fixture.js";

async function requestJson(url, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { response, data: response.status === 204 ? null : await jsonBody(response) };
}

test("平台管理台覆盖家庭、设备、配额、公共题、功能开关和审计", async () => {
  const server = await startServer({
    prefix: "xiaoan-platform-admin-http-",
    env: {
      PLATFORM_ADMIN_LOGIN: "platform-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;

  try {
    const login = await requestJson(`${baseUrl}/api/admin/login`, {
      method: "POST",
      body: { loginName: "platform-admin", password: "admin-pass-123" }
    });
    assert.equal(login.response.status, 200);
    const adminHeaders = { "x-platform-session": login.data.token };

    const invite = await requestJson(`${baseUrl}/api/admin/invite-codes`, {
      method: "POST",
      headers: adminHeaders,
      body: { maxUses: 1, ttlDays: 2 }
    });
    assert.equal(invite.response.status, 201);

    const registration = await requestJson(`${baseUrl}/api/auth/register`, {
      method: "POST",
      body: {
        inviteCode: invite.data.code,
        familyName: "运营测试家庭",
        loginName: "operator-test-parent",
        password: "operator-test-pass",
        childName: "运营测试孩子",
        childGrade: 5
      }
    });
    assert.equal(registration.response.status, 201);
    const familyHeaders = { "x-family-session": registration.data.token };
    const familyId = registration.data.family.id;
    const childId = registration.data.child.id;

    const familyList = await requestJson(`${baseUrl}/api/admin/families`, {
      headers: adminHeaders
    });
    assert.equal(familyList.response.status, 200);
    const familySummary = familyList.data.find((item) => item.id === familyId);
    assert.ok(familySummary);
    assert.equal(familySummary.counts.activeStudents, 1);
    assert.equal(familySummary.quota.maxChildren, 2);

    const pairingCode = await requestJson(
      `${baseUrl}/api/family/devices/pairing-codes`,
      {
        method: "POST",
        headers: familyHeaders,
        body: { studentId: childId, ttlMinutes: 5 }
      }
    );
    assert.equal(pairingCode.response.status, 201);
    const paired = await requestJson(`${baseUrl}/api/devices/pair`, {
      method: "POST",
      body: {
        code: pairingCode.data.code,
        name: "运营测试终端",
        kind: "eink"
      }
    });
    assert.equal(paired.response.status, 201);

    const familyDetail = await requestJson(
      `${baseUrl}/api/admin/families/${familyId}`,
      { headers: adminHeaders }
    );
    assert.equal(familyDetail.response.status, 200);
    assert.equal(familyDetail.data.users.length, 1);
    assert.equal(familyDetail.data.users[0].loginName, "operator-test-parent");
    assert.equal(
      Object.hasOwn(familyDetail.data.users[0], "passwordHash"),
      false
    );
    assert.equal(familyDetail.data.devices.length, 1);
    assert.equal(
      Object.hasOwn(familyDetail.data.devices[0], "tokenHash"),
      false
    );
    const deviceId = familyDetail.data.devices[0].id;

    const quota = await requestJson(
      `${baseUrl}/api/admin/families/${familyId}/quota`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { maxChildren: 3, maxDevices: 15 }
      }
    );
    assert.equal(quota.response.status, 200);
    assert.equal(quota.data.maxChildren, 3);
    assert.equal(quota.data.maxDevices, 15);

    const flags = await requestJson(`${baseUrl}/api/admin/feature-flags`, {
      headers: adminHeaders
    });
    assert.equal(flags.response.status, 200);
    assert.deepEqual(
      flags.data.map((item) => [item.key, item.enabled]),
      [
        ["companion", true],
        ["legacy_eink_compat", true]
      ]
    );

    const disableCompanion = await requestJson(
      `${baseUrl}/api/admin/feature-flags/companion`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { enabled: false }
      }
    );
    assert.equal(disableCompanion.response.status, 200);
    assert.equal(disableCompanion.data.enabled, false);
    const companionBlocked = await requestJson(
      `${baseUrl}/api/companion/memories`,
      { headers: familyHeaders }
    );
    assert.equal(companionBlocked.response.status, 403);
    assert.equal(companionBlocked.data.code, "FEATURE_DISABLED");
    const learningStillWorks = await requestJson(
      `${baseUrl}/api/learning/v2/progress`,
      { headers: familyHeaders }
    );
    assert.equal(learningStillWorks.response.status, 200);

    const restoreCompanion = await requestJson(
      `${baseUrl}/api/admin/feature-flags/companion`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { enabled: true }
      }
    );
    assert.equal(restoreCompanion.data.enabled, true);

    const disableLegacy = await requestJson(
      `${baseUrl}/api/admin/feature-flags/legacy_eink_compat`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { enabled: false }
      }
    );
    assert.equal(disableLegacy.data.enabled, false);
    const legacyBlocked = await requestJson(`${baseUrl}/api/eink/queue`, {
      headers: familyHeaders
    });
    assert.equal(legacyBlocked.response.status, 403);
    assert.equal(legacyBlocked.data.code, "FEATURE_DISABLED");
    await requestJson(
      `${baseUrl}/api/admin/feature-flags/legacy_eink_compat`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { enabled: true }
      }
    );

    const disabledFamily = await requestJson(
      `${baseUrl}/api/admin/families/${familyId}/status`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: { status: "disabled" }
      }
    );
    assert.equal(disabledFamily.response.status, 200);
    assert.equal(disabledFamily.data.status, "disabled");
    const parentAfterDisable = await requestJson(`${baseUrl}/api/family`, {
      headers: familyHeaders
    });
    assert.equal(parentAfterDisable.response.status, 401);
    await requestJson(`${baseUrl}/api/admin/families/${familyId}/status`, {
      method: "PATCH",
      headers: adminHeaders,
      body: { status: "active" }
    });

    const revoked = await requestJson(
      `${baseUrl}/api/admin/devices/${deviceId}/revoke`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(revoked.response.status, 200);
    assert.equal(revoked.data.status, "revoked");
    const familyDetailAfterRevoke = await requestJson(
      `${baseUrl}/api/admin/families/${familyId}`,
      { headers: adminHeaders }
    );
    assert.equal(familyDetailAfterRevoke.response.status, 200);
    assert.ok(
      familyDetailAfterRevoke.data.devices.some(
        (device) => device.id === deviceId && device.status === "revoked"
      ),
      "平台审计仍应保留已吊销设备记录"
    );

    const question = await requestJson(`${baseUrl}/api/admin/question-bank`, {
      method: "POST",
      headers: adminHeaders,
      body: {
        subject: "math",
        grade: 5,
        content: {
          question: "管理员题库测试题",
          correctAnswer: "15",
          source: "平台自有题库",
          copyright: "平台自有版权"
        }
      }
    });
    assert.equal(question.response.status, 201);
    assert.equal(question.data.status, "draft");
    const questionId = question.data.id;

    const publicQuestions = await requestJson(
      `${baseUrl}/api/admin/question-bank?subject=math`,
      { headers: adminHeaders }
    );
    assert.equal(publicQuestions.response.status, 200);
    assert.ok(publicQuestions.data.some((item) => item.id === questionId));

    const published = await requestJson(
      `${baseUrl}/api/admin/question-bank/${questionId}/publish`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(published.response.status, 200);
    assert.equal(published.data.status, "published");

    const retired = await requestJson(
      `${baseUrl}/api/admin/question-bank/${questionId}/retire`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(retired.response.status, 200);
    assert.equal(retired.data.status, "retired");

    const familyQuestionList = await requestJson(
      `${baseUrl}/api/question-bank?subject=math`,
      { headers: familyHeaders }
    );
    assert.equal(familyQuestionList.response.status, 200);
    assert.ok(!familyQuestionList.data.some((item) => item.id === questionId));

    const audit = await requestJson(`${baseUrl}/api/admin/audit?limit=100`, {
      headers: adminHeaders
    });
    assert.equal(audit.response.status, 200);
    const actions = new Set(audit.data.map((item) => item.action));
    for (const action of [
      "family.status_updated",
      "device.revoked",
      "feature_flag.updated",
      "question.published",
      "question.retired"
    ]) {
      assert.ok(actions.has(action), `平台审计缺少 ${action}`);
    }

    const familyTokenCannotAdmin = await requestJson(
      `${baseUrl}/api/admin/families`,
      { headers: familyHeaders }
    );
    assert.equal(familyTokenCannotAdmin.response.status, 401);
  } finally {
    await stopServer(server.child);
  }
});
