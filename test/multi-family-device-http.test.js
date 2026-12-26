import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  LearningRepository,
  runWithTenantContext
} from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import {
  startServer,
  stopServer,
  jsonBody,
  rawFetch
} from "./helpers/http-fixture.js";

const TEST_PASSWORD_HASH =
  "scrypt$test$0123456789abcdef0123456789abcdef";

function contextFor(familyId, userId, studentId = null) {
  return createTenantContext({
    familyId,
    userId,
    studentId,
    role: "owner",
    source: "parent_session"
  });
}

function removeTemporaryDirectory(directory) {
  try {
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100
    });
  } catch {
    // Windows 可能在测试进程退出后才释放 SQLite 文件句柄。
  }
}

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

test("设备配对固定绑定孩子、改绑只影响后续取数、吊销即时生效并留审计", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-device-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  const attachmentsDirectory = path.join(directory, "attachments");
  fs.mkdirSync(attachmentsDirectory, { recursive: true });
  const repository = new LearningRepository(databasePath, {
    attachmentDirectory: attachmentsDirectory
  });

  const familyA = repository.createFamily({ name: "设备家庭 A" });
  const familyB = repository.createFamily({ name: "设备家庭 B" });
  const userA = repository.createFamilyUser({
    familyId: familyA.id,
    loginName: "device-parent-a",
    passwordHash: TEST_PASSWORD_HASH
  });
  const userB = repository.createFamilyUser({
    familyId: familyB.id,
    loginName: "device-parent-b",
    passwordHash: TEST_PASSWORD_HASH
  });
  const childA1 = repository.createFamilyStudent({
    familyId: familyA.id,
    name: "设备孩子 A1",
    grade: 5
  });
  const childA2 = repository.createFamilyStudent({
    familyId: familyA.id,
    name: "设备孩子 A2",
    grade: 6
  });
  const childB = repository.createFamilyStudent({
    familyId: familyB.id,
    name: "设备孩子 B",
    grade: 6
  });
  const sessionA = repository.createFamilySession({
    familyId: familyA.id,
    userId: userA.id
  });
  const sessionB = repository.createFamilySession({
    familyId: familyB.id,
    userId: userB.id
  });
  const contextA1 = contextFor(familyA.id, userA.id, childA1.id);
  const contextA2 = contextFor(familyA.id, userA.id, childA2.id);
  const contextB = contextFor(familyB.id, userB.id, childB.id);
  const mistakeA1 = runWithTenantContext(contextA1, () =>
    repository.createMistake({
      subject: "math",
      question: "A1：1 + 1 等于多少？",
      studentAnswer: "3",
      correctAnswer: "2",
      analysis: "1 + 1 = 2。"
    })
  );
  const mistakeA2 = runWithTenantContext(contextA2, () =>
    repository.createMistake({
      subject: "math",
      question: "A2：2 + 2 等于多少？",
      studentAnswer: "5",
      correctAnswer: "4",
      analysis: "2 + 2 = 4。"
    })
  );
  const mistakeB = runWithTenantContext(contextB, () =>
    repository.createMistake({
      subject: "math",
      question: "B：3 + 3 等于多少？",
      studentAnswer: "7",
      correctAnswer: "6",
      analysis: "3 + 3 = 6。"
    })
  );
  const attachmentA1Key = `${randomUUID()}.jpg`;
  const attachmentA2Key = `${randomUUID()}.jpg`;
  const scanAttachmentA2Key = `${randomUUID()}.png`;
  const attachmentA1 = runWithTenantContext(contextA1, () =>
    repository.insertAttachment({
      mistakeId: mistakeA1.id,
      storageKey: attachmentA1Key,
      kind: "question",
      mimeType: "image/jpeg",
      byteSize: 4,
      width: 2,
      height: 2,
      sha256: "a".repeat(64),
      originalName: "A1.jpg"
    })
  );
  const attachmentA2 = runWithTenantContext(contextA2, () =>
    repository.insertAttachment({
      mistakeId: mistakeA2.id,
      storageKey: attachmentA2Key,
      kind: "question",
      mimeType: "image/jpeg",
      byteSize: 4,
      width: 2,
      height: 2,
      sha256: "b".repeat(64),
      originalName: "A2.jpg"
    })
  );
  const scanAttachmentA2 = runWithTenantContext(contextA2, () =>
    repository.insertAttachment({
      storageKey: scanAttachmentA2Key,
      kind: "question",
      mimeType: "image/png",
      byteSize: 4,
      width: 2,
      height: 2,
      sha256: "c".repeat(64),
      originalName: "scan-a2.png"
    })
  );
  const scanA2 = runWithTenantContext(contextA2, () =>
    repository.createQuestionScanTask({
      subject: "math",
      attachmentIds: [scanAttachmentA2.id],
      status: "ready",
      candidates: [
        {
          text: "A2 扫描候选题：4 + 4 等于多少？",
          questionType: "short_answer",
          suggestedAnswer: "8",
          completenessStatus: "complete",
          region: { x: 0, y: 0, width: 1, height: 1 }
        }
      ]
    })
  );
  const scanCandidateA2 = scanA2.candidates[0];
  fs.writeFileSync(
    path.join(attachmentsDirectory, attachmentA1Key),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  );
  fs.writeFileSync(
    path.join(attachmentsDirectory, attachmentA2Key),
    Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  );
  fs.writeFileSync(
    path.join(attachmentsDirectory, scanAttachmentA2Key),
    Buffer.from([0x89, 0x50, 0x4e, 0x47])
  );
  const expiredCode = "EXPIRED1";
  repository.createDevicePairingCode({
    familyId: familyA.id,
    studentId: childA1.id,
    codeHash: createHash("sha256").update(expiredCode).digest("hex"),
    expiresAt: "2026-01-01T00:00:00.000Z",
    createdByUserId: userA.id
  });
  repository.close();

  const parentHeaders = { "x-family-session": sessionA.token };
  const otherParentHeaders = { "x-family-session": sessionB.token };
  const server = await startServer({ directory });
  const deviceHeaders = (token) => ({ "x-device-session": token });
  try {
    const expiredPair = await request(server.baseUrl, "/api/devices/pair", {
      method: "POST",
      body: { code: expiredCode, name: "过期设备", kind: "eink" }
    });
    assert.equal(expiredPair.status, 409);
    assert.equal(expiredPair.body.code, "PAIRING_CODE_EXPIRED");

    const createCode = await request(
      server.baseUrl,
      "/api/family/devices/pairing-codes",
      {
        method: "POST",
        headers: parentHeaders,
        body: { studentId: childA1.id }
      }
    );
    assert.equal(createCode.status, 201);
    assert.match(createCode.body.code, /^[A-Z0-9]{8}$/);

    const pair = await request(server.baseUrl, "/api/devices/pair", {
      method: "POST",
      body: { code: createCode.body.code, name: "墨水屏 A", kind: "eink" }
    });
    assert.equal(pair.status, 201);
    assert.equal(pair.body.device.boundStudentId, childA1.id);
    assert.equal(pair.body.device.cacheEpoch, 1);
    assert.equal(pair.body.student.id, childA1.id);
    const deviceToken = pair.body.token;
    const deviceId = pair.body.device.id;

    const me = await request(server.baseUrl, "/api/devices/me", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(me.status, 200);
    assert.equal(me.body.boundStudentId, childA1.id);
    assert.equal(me.body.studentName, "设备孩子 A1");
    assert.equal(me.body.cacheEpoch, 1);

    const pairAgain = await request(server.baseUrl, "/api/devices/pair", {
      method: "POST",
      body: { code: createCode.body.code, name: "重复设备", kind: "eink" }
    });
    assert.equal(pairAgain.status, 409);
    assert.equal(pairAgain.body.code, "PAIRING_CODE_USED");

    const familyAsDevice = await request(server.baseUrl, "/api/family", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(familyAsDevice.status, 403);
    assert.equal(familyAsDevice.body.code, "DEVICE_SCOPE_DENIED");

    const deviceMetrics = await request(
      server.baseUrl,
      "/api/operations/metrics",
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceMetrics.status, 403);
    assert.equal(deviceMetrics.body.code, "PLATFORM_ADMIN_REQUIRED");

    const deviceWrite = await request(server.baseUrl, "/api/mistakes", {
      method: "POST",
      headers: deviceHeaders(deviceToken),
      body: {
        subject: "math",
        question: "设备越权写入",
        studentAnswer: "1",
        correctAnswer: "2"
      }
    });
    assert.equal(deviceWrite.status, 403);
    assert.equal(deviceWrite.body.code, "DEVICE_READ_ONLY");

    const deviceOwnMistake = await request(
      server.baseUrl,
      `/api/mistakes/${mistakeA1.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceOwnMistake.status, 200);
    const deviceSiblingMistake = await request(
      server.baseUrl,
      `/api/mistakes/${mistakeA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingMistake.status, 404);
    const deviceSiblingQuestion = await request(
      server.baseUrl,
      `/api/questions/${mistakeA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingQuestion.status, 404);
    const deviceOwnAttachment = await request(
      server.baseUrl,
      `/api/attachments/${attachmentA1.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceOwnAttachment.status, 200);
    const deviceSiblingAttachment = await request(
      server.baseUrl,
      `/api/attachments/${attachmentA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingAttachment.status, 404);
    const deviceSiblingScanAttachment = await request(
      server.baseUrl,
      `/api/attachments/${scanAttachmentA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingScanAttachment.status, 404);
    const deviceOwnEinkPage = await request(
      server.baseUrl,
      `/api/eink/page?id=${mistakeA1.id}&mode=question`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceOwnEinkPage.status, 200);
    const deviceSiblingEinkPage = await request(
      server.baseUrl,
      `/api/eink/page?id=${mistakeA2.id}&mode=question`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingEinkPage.status, 404);
    const deviceSiblingScan = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingScan.status, 404);
    const deviceSiblingScanImage = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA2.id}/candidates/${scanCandidateA2.id}/image`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceSiblingScanImage.status, 404);
    const parentSiblingMistake = await request(
      server.baseUrl,
      `/api/mistakes/${mistakeA2.id}`,
      { headers: parentHeaders }
    );
    assert.equal(parentSiblingMistake.status, 200);
    const parentSiblingAttachment = await request(
      server.baseUrl,
      `/api/attachments/${attachmentA2.id}`,
      { headers: parentHeaders }
    );
    assert.equal(parentSiblingAttachment.status, 200);
    const parentSiblingScan = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA2.id}`,
      { headers: parentHeaders }
    );
    assert.equal(parentSiblingScan.status, 200);
    const parentSiblingScanAttachment = await request(
      server.baseUrl,
      `/api/attachments/${scanAttachmentA2.id}`,
      { headers: parentHeaders }
    );
    assert.equal(parentSiblingScanAttachment.status, 200);

    const devicesA = await request(server.baseUrl, "/api/family/devices", {
      headers: parentHeaders
    });
    assert.equal(devicesA.status, 200);
    assert.equal(devicesA.body.length, 1);
    assert.equal(devicesA.body[0].id, deviceId);
    assert.equal(devicesA.body[0].boundStudentId, childA1.id);
    const devicesB = await request(server.baseUrl, "/api/family/devices", {
      headers: otherParentHeaders
    });
    assert.equal(devicesB.status, 200);
    assert.deepEqual(devicesB.body, []);

    const crossFamilyRebind = await request(
      server.baseUrl,
      `/api/family/devices/${deviceId}`,
      {
        method: "PATCH",
        headers: otherParentHeaders,
        body: { studentId: childB.id }
      }
    );
    assert.equal(crossFamilyRebind.status, 404);

    const queueA1 = await request(server.baseUrl, "/api/eink/queue", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(queueA1.status, 200);
    assert.deepEqual(
      queueA1.body.items.map((item) => item.id),
      [mistakeA1.id]
    );

    const rebind = await request(
      server.baseUrl,
      `/api/family/devices/${deviceId}`,
      {
        method: "PATCH",
        headers: parentHeaders,
        body: { studentId: childA2.id }
      }
    );
    assert.equal(rebind.status, 200);
    assert.equal(rebind.body.boundStudentId, childA2.id);
    assert.equal(rebind.body.studentName, "设备孩子 A2");
    assert.equal(rebind.body.cacheEpoch, 2);

    const meAfterRebind = await request(server.baseUrl, "/api/devices/me", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(meAfterRebind.status, 200);
    assert.equal(meAfterRebind.body.boundStudentId, childA2.id);
    assert.equal(meAfterRebind.body.cacheEpoch, 2);

    const deviceReboundMistake = await request(
      server.baseUrl,
      `/api/mistakes/${mistakeA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceReboundMistake.status, 200);
    const deviceReboundFormerMistake = await request(
      server.baseUrl,
      `/api/mistakes/${mistakeA1.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceReboundFormerMistake.status, 404);
    const deviceReboundAttachment = await request(
      server.baseUrl,
      `/api/attachments/${attachmentA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceReboundAttachment.status, 200);
    const deviceReboundFormerAttachment = await request(
      server.baseUrl,
      `/api/attachments/${attachmentA1.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceReboundFormerAttachment.status, 404);
    const deviceReboundScanAttachment = await request(
      server.baseUrl,
      `/api/attachments/${scanAttachmentA2.id}`,
      { headers: deviceHeaders(deviceToken) }
    );
    assert.equal(deviceReboundScanAttachment.status, 200);

    const queueA2 = await request(server.baseUrl, "/api/eink/queue", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(queueA2.status, 200);
    assert.deepEqual(
      queueA2.body.items.map((item) => item.id),
      [mistakeA2.id]
    );
    assert.ok(!queueA2.body.items.some((item) => item.id === mistakeB.id));

    const mistakesA1 = await request(server.baseUrl, "/api/mistakes?subject=math", {
      headers: parentHeaders
    });
    assert.equal(mistakesA1.status, 200);
    assert.ok(mistakesA1.body.some((item) => item.id === mistakeA1.id));

    const revoke = await request(
      server.baseUrl,
      `/api/family/devices/${deviceId}/revoke`,
      { method: "POST", headers: parentHeaders }
    );
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.status, "revoked");
    assert.equal(revoke.body.cacheEpoch, 3);

    const meAfterRevoke = await request(server.baseUrl, "/api/devices/me", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(meAfterRevoke.status, 401);
    assert.equal(meAfterRevoke.body.code, "DEVICE_SESSION_INVALID");
    const queueAfterRevoke = await request(server.baseUrl, "/api/eink/queue", {
      headers: deviceHeaders(deviceToken)
    });
    assert.equal(queueAfterRevoke.status, 401);

    const devicesAfterRevoke = await request(
      server.baseUrl,
      "/api/family/devices",
      { headers: parentHeaders }
    );
    assert.equal(devicesAfterRevoke.status, 200);
    assert.equal(
      devicesAfterRevoke.body.some((device) => device.id === deviceId),
      false,
      "家庭设备列表不应继续展示已吊销设备"
    );

    const audit = await request(server.baseUrl, "/api/family/audit", {
      headers: parentHeaders
    });
    assert.equal(audit.status, 200);
    for (const action of [
      "device.pairing_code_created",
      "device.paired",
      "device.rebound",
      "device.revoked"
    ]) {
      assert.ok(audit.body.some((item) => item.action === action));
    }

    const deletedLearning = await request(
      server.baseUrl,
      "/api/learning-data",
      {
        method: "DELETE",
        headers: {
          ...parentHeaders,
          "x-confirm-delete": "DELETE_ALL_LEARNING_DATA"
        }
      }
    );
    assert.equal(deletedLearning.status, 200);
    const devicesAfterDelete = await request(
      server.baseUrl,
      "/api/family/devices",
      { headers: parentHeaders }
    );
    assert.equal(
      devicesAfterDelete.body.some((device) => device.id === deviceId),
      false
    );
    const persistedDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const revokedRow = persistedDb
        .prepare("SELECT status, revoked_at, cache_epoch FROM devices WHERE id = ?")
        .get(deviceId);
      assert.equal(revokedRow.status, "revoked");
      assert.ok(revokedRow.revoked_at);
      assert.equal(Number(revokedRow.cache_epoch), 4);
    } finally {
      persistedDb.close();
    }
  } finally {
    await stopServer(server.child);
    removeTemporaryDirectory(directory);
  }
});
