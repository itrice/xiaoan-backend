import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { AttachmentStore } from "../src/attachments.js";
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

function contextFor(familyId, userId) {
  return createTenantContext({
    familyId,
    userId,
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

async function makeImage() {
  return sharp({
    create: {
      width: 120,
      height: 100,
      channels: 3,
      background: { r: 245, g: 245, b: 245 }
    }
  })
    .png()
    .toBuffer();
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

test("匿名请求不能回退默认家庭，家庭 B 不能读写家庭 A 的扫描", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-scan-isolation-")
  );
  const databasePath = path.join(directory, "learning.sqlite");
  const attachmentsDirectory = path.join(directory, "attachments");
  fs.mkdirSync(attachmentsDirectory, { recursive: true });

  const repository = new LearningRepository(databasePath, {
    attachmentDirectory: attachmentsDirectory
  });
  const store = new AttachmentStore({ directory: attachmentsDirectory });
  const familyA = repository.createFamily({ name: "扫描隔离家庭 A" });
  const familyB = repository.createFamily({ name: "扫描隔离家庭 B" });
  const userA = repository.createFamilyUser({
    familyId: familyA.id,
    loginName: "scan-isolation-a",
    passwordHash: TEST_PASSWORD_HASH
  });
  const userB = repository.createFamilyUser({
    familyId: familyB.id,
    loginName: "scan-isolation-b",
    passwordHash: TEST_PASSWORD_HASH
  });
  const studentA = repository.createFamilyStudent({
    familyId: familyA.id,
    name: "扫描孩子 A",
    grade: 5
  });
  const studentB = repository.createFamilyStudent({
    familyId: familyB.id,
    name: "扫描孩子 B",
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
  const contextA = contextFor(familyA.id, userA.id);
  const contextB = contextFor(familyB.id, userB.id);

  const savedA = store.save(await makeImage(), {
    declaredMime: "image/png",
    originalName: "scan-a.png",
    kind: "question"
  });
  const attachmentA = runWithTenantContext(contextA, () =>
    repository.insertAttachment(savedA)
  );
  const mistakeA = runWithTenantContext(contextA, () =>
    repository.createMistake({
      subject: "math",
      question: "家庭 A 的扫描错题：3 + 4 等于多少？",
      studentAnswer: "6",
      correctAnswer: "7",
      analysis: "3 + 4 = 7。"
    })
  );
  const scanA = runWithTenantContext(contextA, () =>
    repository.createQuestionScanTask({
      subject: "math",
      attachmentIds: [attachmentA.id],
      status: "ready",
      idempotencyKey: "scan-isolation-shared-key",
      requestFingerprint: "scan-isolation-a",
      candidates: [
        {
          text: "家庭 A 的候选题：长方形面积",
          questionType: "short_answer",
          suggestedAnswer: "12",
          completenessStatus: "complete",
          region: { x: 0, y: 0, width: 1, height: 1 }
        }
      ]
    })
  );
  const candidateA = scanA.candidates[0];
  repository.close();

  const headersA = { "x-family-session": sessionA.token };
  const headersB = { "x-family-session": sessionB.token };
  const server = await startServer({ directory });
  try {
    const health = await request(server.baseUrl, "/api/health");
    assert.equal(health.status, 200);

    const anonymousMistakes = await request(
      server.baseUrl,
      "/api/mistakes?subject=math"
    );
    assert.equal(anonymousMistakes.status, 401);
    assert.equal(anonymousMistakes.body.code, "TENANT_CONTEXT_REQUIRED");
    assert.ok(!JSON.stringify(anonymousMistakes.body).includes("家庭 A"));

    const anonymousQuestionBank = await request(
      server.baseUrl,
      "/api/question-bank?subject=math"
    );
    assert.equal(anonymousQuestionBank.status, 401);

    const anonymousScan = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}`
    );
    assert.equal(anonymousScan.status, 401);
    assert.ok(!JSON.stringify(anonymousScan.body).includes("长方形面积"));

    const listA = await request(server.baseUrl, "/api/mistakes?subject=math", {
      headers: headersA
    });
    assert.equal(listA.status, 200);
    assert.ok(listA.body.some((item) => item.id === mistakeA.id));

    const ownScan = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}`,
      { headers: headersA }
    );
    assert.equal(ownScan.status, 200);
    assert.equal(ownScan.body.candidates[0].id, candidateA.id);

    const ownImage = await rawFetch(
      `${server.baseUrl}/api/questions/scans/${scanA.id}/candidates/${candidateA.id}/image`,
      { headers: headersA }
    );
    assert.equal(ownImage.status, 200);
    assert.equal(ownImage.headers.get("content-type"), "image/png");

    const crossScan = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}`,
      { headers: headersB }
    );
    assert.equal(crossScan.status, 404);
    assert.ok(!JSON.stringify(crossScan.body).includes("长方形面积"));

    const crossImage = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/candidates/${candidateA.id}/image`,
      { headers: headersB }
    );
    assert.equal(crossImage.status, 404);

    const crossPatch = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/candidates/${candidateA.id}`,
      {
        method: "PATCH",
        headers: headersB,
        body: { expectedVersion: candidateA.version, text: "越权修改" }
      }
    );
    assert.equal(crossPatch.status, 404);

    const crossManualCandidate = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/candidates`,
      {
        method: "POST",
        headers: headersB,
        body: { text: "越权注入候选题" }
      }
    );
    assert.equal(crossManualCandidate.status, 404);

    const crossSelection = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/selection`,
      {
        method: "POST",
        headers: headersB,
        body: { action: "select", candidateId: candidateA.id }
      }
    );
    assert.equal(crossSelection.status, 404);

    const crossAnalyze = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/analyze`,
      {
        method: "POST",
        headers: headersB,
        body: { candidateIds: [candidateA.id] }
      }
    );
    assert.equal(crossAnalyze.status, 404);

    const crossImport = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/import`,
      {
        method: "POST",
        headers: {
          ...headersB,
          "idempotency-key": "scan-isolation-cross-import"
        },
        body: { candidateIds: [candidateA.id] }
      }
    );
    assert.equal(crossImport.status, 404);

    const crossCancel = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}/cancel`,
      { method: "POST", headers: headersB }
    );
    assert.equal(crossCancel.status, 404);

    const scanAfterCrossWrites = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}`,
      { headers: headersA }
    );
    assert.equal(scanAfterCrossWrites.status, 200);
    assert.equal(scanAfterCrossWrites.body.status, "ready");
    assert.equal(scanAfterCrossWrites.body.candidates[0].text, "家庭 A 的候选题：长方形面积");

    const crossAttachmentScan = await request(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          ...headersB,
          "idempotency-key": "scan-isolation-cross-attachment"
        },
        body: { subject: "math", attachmentIds: [attachmentA.id] }
      }
    );
    assert.equal(crossAttachmentScan.status, 400);
    assert.equal(crossAttachmentScan.body.code, "ATTACHMENT_NOT_FOUND");

    const uploadB = await rawFetch(
      `${server.baseUrl}/api/attachments?kind=question`,
      {
        method: "POST",
        headers: {
          ...headersB,
          "content-type": "image/png",
          "x-original-name": encodeURIComponent("scan-b.png")
        },
        body: await makeImage()
      }
    );
    assert.equal(uploadB.status, 201);
    const attachmentB = await jsonBody(uploadB);

    const replayB = await request(server.baseUrl, "/api/questions/scans", {
      method: "POST",
      headers: {
        ...headersB,
        "idempotency-key": "scan-isolation-shared-key"
      },
      body: { subject: "math", attachmentIds: [attachmentB.id] }
    });
    assert.equal(replayB.status, 202);
    assert.notEqual(replayB.body.scanId, scanA.id);

    const ownScanStillIsolated = await request(
      server.baseUrl,
      `/api/questions/scans/${scanA.id}`,
      { headers: headersA }
    );
    assert.equal(ownScanStillIsolated.status, 200);
    assert.equal(ownScanStillIsolated.body.candidates[0].id, candidateA.id);
    assert.equal(ownScanStillIsolated.body.candidates[0].text, "家庭 A 的候选题：长方形面积");

    const listB = await request(server.baseUrl, "/api/mistakes?subject=math", {
      headers: headersB
    });
    assert.equal(listB.status, 200);
    assert.deepEqual(listB.body, []);
  } finally {
    await stopServer(server.child);
    removeTemporaryDirectory(directory);
  }
});

test("扫描导入幂等键按孩子作用域隔离，不同家庭相同 key 不冲突", () => {
  const repository = new LearningRepository(":memory:");
  const familyA = repository.createFamily({ name: "导入隔离家庭 A" });
  const familyB = repository.createFamily({ name: "导入隔离家庭 B" });
  const userA = repository.createFamilyUser({
    familyId: familyA.id,
    loginName: "import-isolation-a",
    passwordHash: TEST_PASSWORD_HASH
  });
  const userB = repository.createFamilyUser({
    familyId: familyB.id,
    loginName: "import-isolation-b",
    passwordHash: TEST_PASSWORD_HASH
  });
  const studentA = repository.createFamilyStudent({
    familyId: familyA.id,
    name: "导入孩子 A",
    grade: 5
  });
  const studentB = repository.createFamilyStudent({
    familyId: familyB.id,
    name: "导入孩子 B",
    grade: 6
  });
  const contextA = contextFor(familyA.id, userA.id);
  const contextB = contextFor(familyB.id, userB.id);

  function createScan(context, suffix, sha) {
    return runWithTenantContext(context, () => {
      const attachment = repository.insertAttachment({
        storageKey: `${suffix}.png`,
        mimeType: "image/png",
        byteSize: 10,
        width: 2,
        height: 2,
        sha256: sha.repeat(64),
        originalName: `${suffix}.png`,
        kind: "question"
      });
      return repository.createQuestionScanTask({
        subject: "math",
        attachmentIds: [attachment.id],
        status: "ready",
        candidates: [
          {
            text: `候选题 ${suffix}`,
            questionType: "short_answer",
            suggestedAnswer: "1",
            completenessStatus: "complete",
            region: { x: 0, y: 0, width: 1, height: 1 }
          }
        ]
      });
    });
  }

  try {
    const scanA = createScan(contextA, "import-a", "a");
    const scanB = createScan(contextB, "import-b", "b");
    const candidateA = scanA.candidates[0];
    const candidateB = scanB.candidates[0];
    const requestA = { candidateIds: [candidateA.id] };
    const requestB = { candidateIds: [candidateB.id] };

    const batchA = runWithTenantContext(contextA, () =>
      repository.beginQuestionScanImportBatch({
        scanId: scanA.id,
        idempotencyKey: "shared-import-key",
        request: requestA
      })
    );
    assert.equal(batchA.scanId, scanA.id);

    const replayA = runWithTenantContext(contextA, () =>
      repository.beginQuestionScanImportBatch({
        scanId: scanA.id,
        idempotencyKey: "shared-import-key",
        request: requestA
      })
    );
    assert.equal(replayA.id, batchA.id);

    const batchB = runWithTenantContext(contextB, () =>
      repository.beginQuestionScanImportBatch({
        scanId: scanB.id,
        idempotencyKey: "shared-import-key",
        request: requestB
      })
    );
    assert.notEqual(batchB.id, batchA.id);
    assert.equal(batchB.scanId, scanB.id);

    const readA = runWithTenantContext(contextA, () =>
      repository.getQuestionScanImportBatch("shared-import-key")
    );
    assert.equal(readA.id, batchA.id);
    assert.equal(readA.scanId, scanA.id);
    const readB = runWithTenantContext(contextB, () =>
      repository.getQuestionScanImportBatch("shared-import-key")
    );
    assert.equal(readB.id, batchB.id);
    assert.equal(readB.scanId, scanB.id);
    assert.notEqual(studentA.id, studentB.id);
  } finally {
    repository.close();
  }
});
