import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository } from "../src/database.js";
import { createAuthService } from "../src/security/auth-service.js";
import { hashPassword, verifyPassword } from "../src/security/password.js";
import {
  createTenantContext,
  resolvePlatformAdminContext
} from "../src/security/tenant-context.js";

function parentContext(repository, familyId, userId = null) {
  return createTenantContext({
    familyId,
    userId,
    role: "owner",
    source: "parent_session"
  });
}

async function createAdmin(repository, authService) {
  const admin = await authService.ensurePlatformAdmin({
    loginName: "platform-admin",
    password: "admin-pass-123"
  });
  const login = await authService.loginPlatformAdmin({
    loginName: "platform-admin",
    password: "admin-pass-123"
  });
  return {
    admin,
    token: login.token,
    context: resolvePlatformAdminContext({
      repository,
      headers: { "x-platform-session": login.token }
    })
  };
}

test("密码使用 scrypt 哈希且可安全校验", async () => {
  const first = await hashPassword("correct-horse-battery");
  const second = await hashPassword("correct-horse-battery");
  assert.notEqual(first, second);
  assert.match(first, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(await verifyPassword("correct-horse-battery", first), true);
  assert.equal(await verifyPassword("wrong-password", first), false);
  assert.equal(await verifyPassword("correct-horse-battery", "broken"), false);
  await assert.rejects(() => hashPassword("short"), /密码长度/);
});

test("默认家庭所有者只能初始化一次，登录、登出和会话失效可用", async () => {
  const repository = new LearningRepository();
  const authService = createAuthService({ repository });

  const setup = await authService.setupDefaultOwner({
    loginName: "default-owner",
    password: "owner-pass-123"
  });
  assert.equal(setup.family.id, repository.getDefaultFamily().id);
  assert.equal(setup.user.loginName, "default-owner");
  assert.ok(setup.token);
  const credentials = repository.getFamilyUserCredentialsByLogin("default-owner");
  assert.equal(
    await verifyPassword("owner-pass-123", credentials.passwordHash),
    true
  );

  await assert.rejects(
    () =>
      authService.setupDefaultOwner({
        loginName: "second-owner",
        password: "owner-pass-456"
      }),
    (error) =>
      error.status === 409 &&
      error.code === "DEFAULT_OWNER_ALREADY_INITIALIZED"
  );

  const login = await authService.loginFamily({
    loginName: "default-owner",
    password: "owner-pass-123"
  });
  assert.ok(login.token);
  assert.equal(authService.logoutFamily(login.token), true);
  assert.equal(repository.resolveFamilySession(login.token), null);
  assert.equal(authService.logoutFamily(login.token), false);

  await assert.rejects(
    () =>
      authService.loginFamily({
        loginName: "default-owner",
        password: "wrong-password"
      }),
    (error) => error.status === 401 && error.code === "FAMILY_LOGIN_FAILED"
  );
  repository.close();
});

test("邀请码校验有效期、使用次数、吊销和家庭上限", async () => {
  const repository = new LearningRepository();
  const authService = createAuthService({ repository });
  const { context: adminContext } = await createAdmin(repository, authService);

  const created = authService.createInviteCode(adminContext, {
    maxUses: 1,
    ttlDays: 2
  });
  assert.ok(created.code);
  assert.equal(created.invite.maxUses, 1);
  assert.equal(
    repository.validateInviteCode(created.code).valid,
    true
  );

  const registered = await authService.registerFamily({
    inviteCode: created.code,
    familyName: "邀请家庭",
    loginName: "invite-parent",
    password: "invite-pass-123",
    childName: "邀请孩子",
    childGrade: 4
  });
  assert.equal(registered.family.name, "邀请家庭");
  assert.equal(registered.child.grade, 4);
  assert.ok(registered.token);
  assert.equal(
    repository.validateInviteCode(created.code).reason,
    "INVITE_CODE_EXHAUSTED"
  );
  await assert.rejects(
    () =>
      authService.registerFamily({
        inviteCode: created.code,
        familyName: "重复使用",
        loginName: "invite-parent-2",
        password: "invite-pass-456"
      }),
    (error) => error.code === "INVITE_CODE_EXHAUSTED"
  );

  const expiring = authService.createInviteCode(adminContext, {
    maxUses: 2,
    ttlDays: 1
  });
  repository.db
    .prepare("UPDATE family_invite_codes SET expires_at = ? WHERE id = ?")
    .run("2020-01-01T00:00:00.000Z", expiring.invite.id);
  assert.equal(
    repository.validateInviteCode(expiring.code).reason,
    "INVITE_CODE_EXPIRED"
  );

  const revokable = authService.createInviteCode(adminContext, {
    maxUses: 2,
    ttlDays: 2
  });
  assert.equal(
    authService.revokeInviteCode(adminContext, revokable.invite.id),
    true
  );
  assert.equal(
    repository.validateInviteCode(revokable.code).reason,
    "INVITE_CODE_INACTIVE"
  );

  for (let index = 0; index < 3; index += 1) {
    repository.createFamily({ name: `占位家庭 ${index}` });
  }
  const overflow = authService.createInviteCode(adminContext, {
    maxUses: 1,
    ttlDays: 2
  });
  await assert.rejects(
    () =>
      authService.registerFamily({
        inviteCode: overflow.code,
        familyName: "第六家庭",
        loginName: "family-six",
        password: "family-six-pass"
      }),
    (error) => error.status === 409 && error.code === "FAMILY_LIMIT_REACHED"
  );

  const listed = authService.listInviteCodes(adminContext);
  assert.ok(listed.length >= 3);
  assert.ok(listed.every((item) => !Object.hasOwn(item, "code")));
  repository.close();
});

test("孩子配额默认 2，管理员可调整，孩子变更写入家庭审计", async () => {
  const repository = new LearningRepository();
  const authService = createAuthService({ repository });
  const setup = await authService.setupDefaultOwner({
    loginName: "quota-owner",
    password: "quota-pass-123"
  });
  const context = parentContext(repository, setup.family.id, setup.user.id);

  assert.equal(repository.getFamilyQuota(setup.family.id).maxChildren, 2);
  const second = authService.createChild(context, {
    name: "第二个孩子",
    grade: 3
  });
  assert.equal(second.familyId, setup.family.id);
  assert.throws(
    () => authService.createChild(context, { name: "第三个孩子", grade: 2 }),
    (error) => error.status === 409 && error.code === "CHILD_QUOTA_EXCEEDED"
  );

  const { context: adminContext } = await createAdmin(repository, authService);
  const quota = authService.updateFamilyQuota(adminContext, setup.family.id, {
    maxChildren: 3
  });
  assert.equal(quota.maxChildren, 3);
  const third = authService.createChild(context, {
    name: "第三个孩子",
    grade: 2
  });
  assert.equal(third.status, "active");

  const updated = authService.updateChild(context, third.id, {
    name: "三年级孩子",
    grade: 3
  });
  assert.equal(updated.name, "三年级孩子");
  const archived = authService.archiveChild(context, third.id);
  assert.equal(archived.status, "archived");

  const audit = authService.listFamilyAudit(context);
  const actions = audit.map((item) => item.action);
  assert.ok(actions.includes("student.created"));
  assert.ok(actions.includes("student.updated"));
  assert.ok(actions.includes("student.archived"));
  assert.equal(actions.includes("family_quota.updated"), false);

  const platformAudit = repository.db
    .prepare("SELECT action FROM platform_audit_events ORDER BY id")
    .all()
    .map((item) => item.action);
  assert.ok(platformAudit.includes("family_quota.updated"));
  repository.close();
});
