import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const AGENT_TOKEN = "companion-agent-service-token";

async function requestJson(
  url,
  { method = "GET", token = null, headers = {}, body } = {}
) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { "x-family-session": token } : {}),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

function seedDevice(databasePath, familyId, studentId, publicId) {
  const db = new DatabaseSync(databasePath);
  try {
    const timestamp = "2026-12-20T00:00:00.000Z";
    db.prepare(
      `INSERT INTO devices (
        family_id, public_id, name, kind, bound_student_id, status,
        token_hash, paired_at, created_at, updated_at
      ) VALUES (?, ?, '伙伴终端', 'eink', ?, 'active', ?, ?, ?, ?)`
    ).run(
      familyId,
      publicId,
      studentId,
      `hash-${publicId}`,
      timestamp,
      timestamp,
      timestamp
    );
  } finally {
    db.close();
  }
}

test("伙伴记忆必须确认后才会交给 Agent，并支持修改、删除和租户隔离", async () => {
  const server = await startServer({
    env: {
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN
    }
  });
  const { baseUrl } = server;
  try {
    const token = server.tenantToken();
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    const devicePublicId = "dev_companion_memory_0001";
    seedDevice(server.databasePath, familyId, studentId, devicePublicId);

    const created = await requestJson(`${baseUrl}/api/companion/memories`, {
      method: "POST",
      token,
      body: {
        category: "interest",
        content: "喜欢航天和火箭"
      }
    });
    assert.equal(
      created.response.status,
      201,
      JSON.stringify(created.payload)
    );
    assert.equal(created.payload.status, "proposed");
    const memoryId = created.payload.id;

    const internalHeaders = {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(familyId),
      "x-xiaoan-child-id": String(studentId),
      "x-xiaoan-device-id": devicePublicId
    };
    const retrieve = (headers = internalHeaders) =>
      requestJson(`${baseUrl}/internal/v1/companion/memories/retrieve`, {
        method: "POST",
        headers,
        body: { limit: 5 }
      });

    const beforeConfirm = await retrieve();
    assert.equal(beforeConfirm.response.status, 200);
    assert.deepEqual(beforeConfirm.payload.memories, []);

    const confirmed = await requestJson(
      `${baseUrl}/api/companion/memories/${memoryId}`,
      {
        method: "PATCH",
        token,
        body: {
          status: "confirmed",
          confirmedBy: "student"
        }
      }
    );
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.payload.status, "confirmed");
    assert.equal(confirmed.payload.confirmedByType, "student");

    const available = await retrieve();
    assert.equal(available.payload.memories.length, 1);
    assert.equal(available.payload.memories[0].content, "喜欢航天和火箭");

    const wrongDevice = await retrieve({
      ...internalHeaders,
      "x-xiaoan-device-id": "dev_companion_memory_unknown"
    });
    assert.equal(wrongDevice.response.status, 403);
    assert.equal(wrongDevice.payload.code, "COMPANION_DEVICE_BINDING_INVALID");

    const edited = await requestJson(
      `${baseUrl}/api/companion/memories/${memoryId}`,
      {
        method: "PATCH",
        token,
        body: { content: "喜欢火箭发射和太空探索" }
      }
    );
    assert.equal(edited.response.status, 200);
    assert.equal(edited.payload.status, "proposed");

    const hiddenAgain = await retrieve();
    assert.deepEqual(hiddenAgain.payload.memories, []);

    const deleted = await requestJson(
      `${baseUrl}/api/companion/memories/${memoryId}`,
      { method: "DELETE", token }
    );
    assert.equal(deleted.response.status, 200);
    assert.equal(deleted.payload.deleted, true);

    const list = await requestJson(`${baseUrl}/api/companion/memories`, {
      token
    });
    assert.equal(list.response.status, 200);
    assert.deepEqual(list.payload, []);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});
