import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
