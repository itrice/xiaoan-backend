import test from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, jsonBody } from "./helpers/http-fixture.js";

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

test("邀请注册、家长登录、孩子配额、管理员调额、审计和登出", async () => {
  const server = await startServer({
    prefix: "math-coach-family-auth-http-",
    env: {
      PLATFORM_ADMIN_LOGIN: "platform-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  try {
    const adminLogin = await postJson(`${baseUrl}/api/admin/login`, {
      loginName: "platform-admin",
      password: "admin-pass-123"
    });
    assert.equal(adminLogin.status, 200);
    const admin = await jsonBody(adminLogin);
    assert.ok(admin.token);

    const inviteResponse = await postJson(
      `${baseUrl}/api/admin/invite-codes`,
      { maxUses: 2, ttlDays: 3 },
      { "x-platform-session": admin.token }
    );
    assert.equal(inviteResponse.status, 201);
    const invite = await jsonBody(inviteResponse);
    assert.ok(invite.code);

    const registration = await postJson(`${baseUrl}/api/auth/register`, {
      inviteCode: invite.code,
      familyName: "HTTP 家庭",
      loginName: "http-parent",
      password: "http-parent-pass",
      childName: "HTTP 孩子",
      childGrade: 5
    });
    assert.equal(registration.status, 201);
    const registered = await jsonBody(registration);
    assert.ok(registered.token);
    const familyId = registered.family.id;

    const familyResponse = await fetch(`${baseUrl}/api/family`, {
      headers: { "x-family-session": registered.token }
    });
    assert.equal(familyResponse.status, 200);
    const overview = await jsonBody(familyResponse);
    assert.equal(overview.family.name, "HTTP 家庭");
    assert.equal(overview.quota.maxChildren, 2);
    assert.equal(overview.students.length, 1);

    const secondChild = await postJson(
      `${baseUrl}/api/family/students`,
      { name: "HTTP 二胎", grade: 3 },
      { "x-family-session": registered.token }
    );
    assert.equal(secondChild.status, 201);

    const overQuota = await postJson(
      `${baseUrl}/api/family/students`,
      { name: "HTTP 三胎", grade: 2 },
      { "x-family-session": registered.token }
    );
    assert.equal(overQuota.status, 409);
    assert.equal((await jsonBody(overQuota)).code, "CHILD_QUOTA_EXCEEDED");

    const quotaResponse = await fetch(
      `${baseUrl}/api/admin/families/${familyId}/quota`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-platform-session": admin.token
        },
        body: JSON.stringify({ maxChildren: 3 })
      }
    );
    assert.equal(quotaResponse.status, 200);
    assert.equal((await jsonBody(quotaResponse)).maxChildren, 3);

    const thirdChild = await postJson(
      `${baseUrl}/api/family/students`,
      { name: "HTTP 三胎", grade: 2 },
      { "x-family-session": registered.token }
    );
    assert.equal(thirdChild.status, 201);

    const auditResponse = await fetch(`${baseUrl}/api/family/audit`, {
      headers: { "x-family-session": registered.token }
    });
    assert.equal(auditResponse.status, 200);
    const audit = await jsonBody(auditResponse);
    assert.ok(audit.some((item) => item.action === "student.created"));
    assert.ok(audit.some((item) => item.action === "family.created"));

    const familyMetrics = await fetch(`${baseUrl}/api/operations/metrics`, {
      headers: { "x-family-session": registered.token }
    });
    assert.equal(familyMetrics.status, 403);
    assert.equal(
      (await jsonBody(familyMetrics)).code,
      "PLATFORM_ADMIN_REQUIRED"
    );
    const adminMetrics = await fetch(`${baseUrl}/api/operations/metrics`, {
      headers: { "x-platform-session": admin.token }
    });
    assert.equal(adminMetrics.status, 200);

    const logoutResponse = await postJson(
      `${baseUrl}/api/auth/logout`,
      {},
      { "x-family-session": registered.token }
    );
    assert.equal(logoutResponse.status, 200);
    assert.equal((await jsonBody(logoutResponse)).revoked, true);

    const afterLogout = await fetch(`${baseUrl}/api/family`, {
      headers: { "x-family-session": registered.token }
    });
    assert.equal(afterLogout.status, 401);
    assert.equal((await jsonBody(afterLogout)).code, "FAMILY_SESSION_INVALID");
  } finally {
    await stopServer(server.child);
  }
});
