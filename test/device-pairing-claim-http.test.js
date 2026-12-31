import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LearningRepository } from "../src/database.js";
import {
  rawFetch,
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const TEST_PASSWORD_HASH =
  "scrypt$test$0123456789abcdef0123456789abcdef";

async function request(baseUrl, pathname, { method = "GET", body, headers = {} } = {}) {
  const response = await rawFetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

async function pairThroughClaim(baseUrl, sessionToken, studentId, name) {
  const created = await request(baseUrl, "/api/devices/pairing-claims", {
    method: "POST",
    body: { name, kind: "eink" }
  });
  assert.equal(created.status, 201);
  const approved = await request(
    baseUrl,
    `/api/devices/pairing-claims/${created.body.claimId}/approve`,
    {
      method: "POST",
      headers: { "x-family-session": sessionToken },
      body: { studentId }
    }
  );
  assert.equal(approved.status, 200);
  const claimed = await request(baseUrl, created.body.pollUrl, {
    method: "POST",
    body: { pollSecret: created.body.pollSecret }
  });
  assert.equal(claimed.status, 201);
  return { created: created.body, claimed: claimed.body };
}

test("终端发起扫码绑定，家长确认，终端单次领取令牌并上报心跳", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-device-claim-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  const attachmentsDirectory = path.join(directory, "attachments");
  fs.mkdirSync(attachmentsDirectory, { recursive: true });
  const repository = new LearningRepository(databasePath, {
    attachmentDirectory: attachmentsDirectory
  });
  const family = repository.createFamily({ name: "扫码绑定家庭" });
  const otherFamily = repository.createFamily({ name: "其他家庭" });
  const user = repository.createFamilyUser({
    familyId: family.id,
    loginName: "pair-parent",
    passwordHash: TEST_PASSWORD_HASH
  });
  const otherUser = repository.createFamilyUser({
    familyId: otherFamily.id,
    loginName: "other-parent",
    passwordHash: TEST_PASSWORD_HASH
  });
  const child = repository.createFamilyStudent({
    familyId: family.id,
    name: "绑定孩子",
    grade: 5
  });
  const session = repository.createFamilySession({
    familyId: family.id,
    userId: user.id
  });
  const otherSession = repository.createFamilySession({
    familyId: otherFamily.id,
    userId: otherUser.id
  });
  repository.close();

  const server = await startServer({ directory });
  try {
    const created = await request(
      server.baseUrl,
      "/api/devices/pairing-claims",
      {
        method: "POST",
        body: { name: "小安墨水屏", kind: "eink" }
      }
    );
    assert.equal(created.status, 201);
    assert.match(created.body.claimId, /^claim_[A-Za-z0-9_-]+$/);
    assert.ok(created.body.pollSecret.length >= 32);
    assert.match(created.body.qrPayload, /\/pair\?claim=/);
    assert.equal(
      created.body.qrPayload.includes(created.body.pollSecret),
      false,
      "二维码不能携带设备轮询密钥"
    );

    const svg = await rawFetch(
      `${server.baseUrl}${created.body.qrImageUrl}`
    );
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get("content-type"), /image\/svg\+xml/);
    assert.match(await svg.text(), /^<svg/);

    const pageDenied = await rawFetch(
      `${server.baseUrl}${created.body.pageUrl}`
    );
    assert.equal(pageDenied.status, 403);
    const page = await rawFetch(
      `${server.baseUrl}${created.body.pageUrl}`,
      { headers: { "x-pairing-claim-secret": created.body.pollSecret } }
    );
    assert.equal(page.status, 200);
    assert.equal((await page.arrayBuffer()).byteLength, 48000);

    const pending = await request(
      server.baseUrl,
      created.body.pollUrl,
      {
        method: "POST",
        body: { pollSecret: created.body.pollSecret }
      }
    );
    assert.equal(pending.status, 202);
    assert.equal(pending.body.status, "pending");

    const preview = await request(
      server.baseUrl,
      `/api/devices/pairing-claims/${created.body.claimId}`,
      { headers: { "x-family-session": session.token } }
    );
    assert.equal(preview.status, 200);
    assert.equal(preview.body.name, "小安墨水屏");

    const crossApprove = await request(
      server.baseUrl,
      `/api/devices/pairing-claims/${created.body.claimId}/approve`,
      {
        method: "POST",
        headers: { "x-family-session": otherSession.token },
        body: { studentId: child.id }
      }
    );
    assert.equal(crossApprove.status, 404);

    const approved = await request(
      server.baseUrl,
      `/api/devices/pairing-claims/${created.body.claimId}/approve`,
      {
        method: "POST",
        headers: { "x-family-session": session.token },
        body: { studentId: child.id }
      }
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.body.claim.status, "approved");

    const claimed = await request(
      server.baseUrl,
      created.body.pollUrl,
      {
        method: "POST",
        body: { pollSecret: created.body.pollSecret }
      }
    );
    assert.equal(claimed.status, 201);
    assert.equal(claimed.body.status, "claimed");
    assert.ok(claimed.body.token);
    assert.equal(claimed.body.device.boundStudentId, child.id);
    assert.match(claimed.body.device.publicId, /^dev_/);

    const secondClaim = await request(
      server.baseUrl,
      created.body.pollUrl,
      {
        method: "POST",
        body: { pollSecret: created.body.pollSecret }
      }
    );
    assert.equal(secondClaim.status, 409);

    const heartbeat = await request(
      server.baseUrl,
      "/api/devices/heartbeat",
      {
        method: "POST",
        headers: { "x-device-session": claimed.body.token },
        body: {}
      }
    );
    assert.equal(heartbeat.status, 200);
    assert.equal(heartbeat.body.online, true);

    const devices = await request(
      server.baseUrl,
      "/api/family/devices",
      { headers: { "x-family-session": session.token } }
    );
    assert.equal(devices.status, 200);
    assert.equal(devices.body[0].online, true);
    assert.equal(devices.body[0].boundStudentId, child.id);
  } finally {
    await stopServer(server.child);
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Windows SQLite 句柄可能延迟释放。
    }
  }
});

test("吊销后的设备从家庭列表隐藏，并可用新的扫码申请重新绑定", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-device-claim-rebind-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  const attachmentsDirectory = path.join(directory, "attachments");
  fs.mkdirSync(attachmentsDirectory, { recursive: true });
  const repository = new LearningRepository(databasePath, {
    attachmentDirectory: attachmentsDirectory
  });
  const family = repository.createFamily({ name: "重新绑定家庭" });
  const user = repository.createFamilyUser({
    familyId: family.id,
    loginName: "rebind-parent",
    passwordHash: TEST_PASSWORD_HASH
  });
  const child = repository.createFamilyStudent({
    familyId: family.id,
    name: "重新绑定孩子",
    grade: 5
  });
  const session = repository.createFamilySession({
    familyId: family.id,
    userId: user.id
  });
  repository.setFamilyQuota({
    familyId: family.id,
    maxChildren: 2,
    maxDevices: 1
  });
  repository.close();

  const server = await startServer({ directory });
  try {
    const parentHeaders = { "x-family-session": session.token };
    const first = await pairThroughClaim(
      server.baseUrl,
      session.token,
      child.id,
      "小安墨水屏"
    );
    const firstDeviceId = first.claimed.device.id;
    const firstToken = first.claimed.token;

    const revoke = await request(
      server.baseUrl,
      `/api/family/devices/${firstDeviceId}/revoke`,
      { method: "POST", headers: parentHeaders }
    );
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.status, "revoked");

    const oldMe = await request(server.baseUrl, "/api/devices/me", {
      headers: { "x-device-session": firstToken }
    });
    assert.equal(oldMe.status, 401);
    const afterRevoke = await request(
      server.baseUrl,
      "/api/family/devices",
      { headers: parentHeaders }
    );
    assert.equal(afterRevoke.status, 200);
    assert.deepEqual(afterRevoke.body, []);

    const second = await pairThroughClaim(
      server.baseUrl,
      session.token,
      child.id,
      "小安墨水屏"
    );
    assert.notEqual(second.claimed.device.id, firstDeviceId);
    assert.notEqual(second.claimed.device.publicId, first.claimed.device.publicId);
    assert.notEqual(second.claimed.token, firstToken);
    assert.equal(second.claimed.device.status, "active");

    const afterRebind = await request(
      server.baseUrl,
      "/api/family/devices",
      { headers: parentHeaders }
    );
    assert.equal(afterRebind.status, 200);
    assert.equal(afterRebind.body.length, 1);
    assert.equal(afterRebind.body[0].id, second.claimed.device.id);
    assert.equal(afterRebind.body[0].status, "active");

    const oldTokenAfterRebind = await request(
      server.baseUrl,
      "/api/devices/me",
      { headers: { "x-device-session": firstToken } }
    );
    assert.equal(oldTokenAfterRebind.status, 401);
    const newHeartbeat = await request(
      server.baseUrl,
      "/api/devices/heartbeat",
      {
        method: "POST",
        headers: { "x-device-session": second.claimed.token },
        body: {}
      }
    );
    assert.equal(newHeartbeat.status, 200);
    assert.equal(newHeartbeat.body.id, second.claimed.device.id);

    const audit = await request(
      server.baseUrl,
      "/api/family/audit?limit=100",
      { headers: parentHeaders }
    );
    assert.equal(audit.status, 200);
    assert.equal(
      audit.body.filter((item) => item.action === "device.paired_from_claim")
        .length,
      2
    );
    assert.ok(audit.body.some((item) => item.action === "device.revoked"));

    await stopServer(server.child);
    const persistedDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const rows = persistedDb
        .prepare(
          "SELECT id, status, token_hash, revoked_at FROM devices ORDER BY id"
        )
        .all();
      assert.equal(rows.length, 2);
      assert.equal(rows[0].id, firstDeviceId);
      assert.equal(rows[0].status, "revoked");
      assert.ok(rows[0].revoked_at);
      assert.equal(rows[1].id, second.claimed.device.id);
      assert.equal(rows[1].status, "active");
      assert.notEqual(rows[1].token_hash, rows[0].token_hash);
    } finally {
      persistedDb.close();
    }
  } finally {
    await stopServer(server.child);
    try {
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
    } catch {
      // Windows SQLite 句柄可能延迟释放。
    }
  }
});
