import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { startServer, stopServer } from "./helpers/http-fixture.js";

test("HTTP 入口拒绝无效家庭会话并接受有效会话", async () => {
  const server = await startServer({ prefix: "math-coach-family-http-" });
  const { child, databasePath, baseUrl } = server;

  try {
    const invalid = await fetch(`${baseUrl}/api/health`, {
      headers: { "x-family-session": "invalid-token" }
    });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).code, "FAMILY_SESSION_INVALID");

    const anonymous = await fetch(`${baseUrl}/api/health`);
    assert.equal(anonymous.status, 200);

    const db = new DatabaseSync(databasePath);
    const family = db
      .prepare("SELECT id FROM families ORDER BY id LIMIT 1")
      .get();
    const timestamp = new Date().toISOString();
    const user = db
      .prepare(
        `INSERT INTO family_users (
          family_id, login_name, password_hash, role, status,
          created_at, updated_at
        ) VALUES (?, ?, ?, 'owner', 'active', ?, ?)`
      )
      .run(
        family.id,
        "http-parent",
        "scrypt$test$0123456789abcdef0123456789abcdef",
        timestamp,
        timestamp
      );
    const token = "http-valid-session-token";
    db.prepare(
      `INSERT INTO family_sessions (
        family_id, user_id, token_hash, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?)`
    ).run(
      family.id,
      Number(user.lastInsertRowid),
      createHash("sha256").update(token).digest("hex"),
      timestamp,
      new Date(Date.now() + 60_000).toISOString()
    );
    db.close();

    const valid = await fetch(`${baseUrl}/api/health`, {
      headers: { "x-family-session": token }
    });
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).ok, true);
  } finally {
    await stopServer(child);
  }
});
