import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import {
  TENANT_SESSION_HEADER,
  TenantAccessError,
  assertFamilyAccess,
  assertStudentAccess,
  createTenantContext,
  resolveRequestTenantContext
} from "../src/security/tenant-context.js";

const TEST_PASSWORD_HASH =
  "scrypt$test$0123456789abcdef0123456789abcdef";

function createParentSession(repository, family, loginName) {
  const user = repository.createFamilyUser({
    familyId: family.id,
    loginName,
    passwordHash: TEST_PASSWORD_HASH
  });
  const issued = repository.createFamilySession({
    familyId: family.id,
    userId: user.id
  });
  return { user, ...issued };
}

test("迁移生成默认家庭并把既有孩子归入其中", () => {
  const repository = new LearningRepository();
  const family = repository.getDefaultFamily();
  const student = repository.getStudent();

  assert.ok(family);
  assert.equal(family.name, "我的家庭");
  assert.equal(family.status, "active");
  assert.equal(student.familyId, family.id);
  assert.equal(repository.listFamilyStudents(family.id).length, 1);
  assert.equal(
    repository.db
      .prepare(
        "SELECT COUNT(*) AS count FROM students WHERE family_id IS NULL"
      )
      .get().count,
    0
  );

  repository.close();
});

test("家长会话解析为不可跨家庭的租户上下文", () => {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "第二家庭" });
  const { user, token } = createParentSession(
    repository,
    family,
    "parent-second"
  );

  const context = resolveRequestTenantContext({
    repository,
    headers: { [TENANT_SESSION_HEADER]: token }
  });
  assert.equal(context.familyId, family.id);
  assert.equal(context.userId, user.id);
  assert.equal(context.role, "owner");
  assert.equal(context.source, "parent_session");

  const student = repository.createFamilyStudent({
    familyId: family.id,
    name: "第二家庭孩子",
    grade: 5
  });
  assert.equal(student.familyId, family.id);
  const familyStudents = repository.listFamilyStudents(family.id);
  assert.equal(familyStudents.length, 1);
  assert.equal(familyStudents[0].id, student.id);

  const defaultContext = resolveRequestTenantContext({ repository });
  assert.equal(defaultContext, null);
  const legacyContext = createTenantContext({
    familyId: repository.getDefaultFamily().id,
    source: "legacy_default"
  });
  const defaultStudent = repository.getStudent(null, legacyContext);
  assert.notEqual(defaultStudent.id, student.id);
  assert.equal(repository.getStudent(student.id, legacyContext), null);
  assert.throws(
    () => assertStudentAccess(legacyContext, student),
    (error) =>
      error instanceof TenantAccessError &&
      error.code === "FAMILY_ACCESS_DENIED" &&
      error.status === 403
  );
  assert.throws(
    () => assertFamilyAccess(legacyContext, family.id),
    /其他家庭/
  );
  assert.equal(assertStudentAccess(context, student).id, student.id);

  repository.close();
});

test("无效、吊销和过期会话都不能建立租户上下文", () => {
  const repository = new LearningRepository();
  const family = repository.createFamily({ name: "会话测试家庭" });
  const { token } = createParentSession(
    repository,
    family,
    "parent-session-test"
  );

  assert.throws(
    () =>
      resolveRequestTenantContext({
        repository,
        headers: { [TENANT_SESSION_HEADER]: "not-a-valid-token" }
      }),
    (error) =>
      error instanceof TenantAccessError &&
      error.code === "FAMILY_SESSION_INVALID" &&
      error.status === 401
  );

  assert.equal(repository.revokeFamilySession(token), true);
  assert.equal(repository.resolveFamilySession(token), null);
  assert.throws(
    () =>
      resolveRequestTenantContext({
        repository,
        headers: { [TENANT_SESSION_HEADER]: token }
      }),
    /会话无效或已过期/
  );

  const fresh = createParentSession(
    repository,
    family,
    "parent-expired-test"
  );
  repository.db
    .prepare(
      `UPDATE family_sessions SET expires_at = ?
       WHERE token_hash = ?`
    )
    .run(
      "2026-01-01T00:00:00.000Z",
      repository.db
        .prepare("SELECT token_hash FROM family_sessions ORDER BY id DESC LIMIT 1")
        .get().token_hash
    );
  assert.equal(repository.resolveFamilySession(fresh.token), null);

  repository.close();
});
