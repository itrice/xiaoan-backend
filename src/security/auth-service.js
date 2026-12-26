import { hashPassword, verifyPassword } from "./password.js";
import { createFeatureFlagService } from "../platform/feature-flags.js";

export class AuthError extends Error {
  constructor(message, { status = 400, code = "AUTH_ERROR" } = {}) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

function registrationError(error) {
  const message = String(error?.message || error);
  if (
    [
      "INVITE_CODE_REQUIRED",
      "INVITE_CODE_NOT_FOUND",
      "INVITE_CODE_INACTIVE",
      "INVITE_CODE_EXPIRED",
      "INVITE_CODE_EXHAUSTED",
      "FAMILY_LIMIT_REACHED"
    ].includes(message)
  ) {
    const texts = {
      INVITE_CODE_REQUIRED: "请输入邀请码",
      INVITE_CODE_NOT_FOUND: "邀请码不存在",
      INVITE_CODE_INACTIVE: "邀请码已失效",
      INVITE_CODE_EXPIRED: "邀请码已过期",
      INVITE_CODE_EXHAUSTED: "邀请码使用次数已用尽",
      FAMILY_LIMIT_REACHED: "平台家庭数量已达到上限"
    };
    return new AuthError(texts[message], {
      status: message === "FAMILY_LIMIT_REACHED" ? 409 : 400,
      code: message
    });
  }
  if (/UNIQUE constraint failed: family_users\.login_name/i.test(message)) {
    return new AuthError("家长登录名已被使用", {
      status: 409,
      code: "FAMILY_LOGIN_EXISTS"
    });
  }
  return error instanceof AuthError
    ? error
    : new AuthError(message || "注册失败");
}

export function createAuthService({
  repository,
  featureFlagService = null
} = {}) {
  const flags =
    featureFlagService || createFeatureFlagService({ repository });

  function ensureParentContext(context) {
    if (!context || context.source !== "parent_session" || !context.userId) {
      throw new AuthError("请先登录家长账号", {
        status: 401,
        code: "PARENT_SESSION_REQUIRED"
      });
    }
    return context;
  }

  function ensureAdminContext(context) {
    if (
      !context ||
      context.source !== "platform_admin" ||
      context.role !== "admin"
    ) {
      throw new AuthError("需要平台管理员权限", {
        status: 403,
        code: "PLATFORM_ADMIN_REQUIRED"
      });
    }
    return context;
  }

  function insertFamilyAudit(context, action, targetType, targetId, before, after) {
    repository.insertAuditEvent({
      familyId: context.familyId,
      actorType: "parent",
      actorId: context.userId,
      action,
      targetType,
      targetId,
      before,
      after
    });
  }

  return {
    async setupDefaultOwner({ loginName, password } = {}) {
      const passwordHash = await hashPassword(password);
      try {
        const result = repository.initializeDefaultFamilyOwner({
          loginName,
          passwordHash
        });
        const issued = repository.createFamilySession({
          familyId: result.family.id,
          userId: result.user.id
        });
        return {
          family: result.family,
          user: result.user,
          token: issued.token
        };
      } catch (error) {
        if (/已经初始化/.test(String(error.message))) {
          throw new AuthError("默认家庭所有者已经初始化", {
            status: 409,
            code: "DEFAULT_OWNER_ALREADY_INITIALIZED"
          });
        }
        throw registrationError(error);
      }
    },

    async registerFamily({
      inviteCode,
      familyName,
      loginName,
      password,
      childName,
      childGrade
    } = {}) {
      let passwordHash;
      try {
        passwordHash = await hashPassword(password);
      } catch (error) {
        throw new AuthError(error.message, {
          status: 400,
          code: "PASSWORD_INVALID"
        });
      }
      try {
        const result = repository.registerFamilyWithInvite({
          inviteCode,
          familyName,
          loginName,
          passwordHash,
          childName,
          childGrade
        });
        const issued = repository.createFamilySession({
          familyId: result.family.id,
          userId: result.user.id
        });
        return { ...result, token: issued.token };
      } catch (error) {
        throw registrationError(error);
      }
    },

    async loginFamily({ loginName, password } = {}) {
      const user = repository.getFamilyUserCredentialsByLogin(loginName);
      if (!user || user.status !== "active") {
        throw new AuthError("登录名或密码错误", {
          status: 401,
          code: "FAMILY_LOGIN_FAILED"
        });
      }
      const matches = await verifyPassword(password, user.passwordHash);
      if (!matches) {
        throw new AuthError("登录名或密码错误", {
          status: 401,
          code: "FAMILY_LOGIN_FAILED"
        });
      }
      const family = repository.getFamily(user.familyId);
      if (!family || family.status !== "active") {
        throw new AuthError("家庭已停用", {
          status: 403,
          code: "FAMILY_DISABLED"
        });
      }
      const updatedUser = repository.markFamilyUserLogin(user.id);
      const issued = repository.createFamilySession({
        familyId: user.familyId,
        userId: user.id
      });
      repository.insertAuditEvent({
        familyId: user.familyId,
        actorType: "parent",
        actorId: user.id,
        action: "family.login",
        targetType: "family_user",
        targetId: user.id,
        before: {},
        after: { at: updatedUser.lastLoginAt }
      });
      return { family, user: updatedUser, token: issued.token };
    },

    logoutFamily(token) {
      const session = repository.resolveFamilySession(token);
      if (!session) return false;
      const revoked = repository.revokeFamilySession(token);
      if (revoked) {
        repository.insertAuditEvent({
          familyId: session.familyId,
          actorType: "parent",
          actorId: session.userId,
          action: "family.logout",
          targetType: "family_session",
          targetId: session.id,
          before: { revoked: false },
          after: { revoked: true }
        });
      }
      return revoked;
    },

    getFamilyOverview(context) {
      ensureParentContext(context);
      const family = repository.getFamily(context.familyId);
      if (!family) {
        throw new AuthError("家庭不存在", {
          status: 404,
          code: "FAMILY_NOT_FOUND"
        });
      }
      return {
        family,
        quota: repository.getFamilyQuota(family.id),
        currentStudentId: context.studentId ?? null,
        currentStudent: repository.getStudent(),
        students: repository.listFamilyStudentsWithOptions(family.id, {
          includeArchived: true
        })
      };
    },

    getCurrentStudent(context) {
      ensureParentContext(context);
      const student = repository.getStudent();
      if (!student) {
        throw new AuthError("家庭还没有可用的孩子档案", {
          status: 404,
          code: "STUDENT_NOT_FOUND"
        });
      }
      return student;
    },

    switchCurrentStudent(context, studentId) {
      ensureParentContext(context);
      if (!context.sessionId) {
        throw new AuthError("家长会话无效", {
          status: 401,
          code: "FAMILY_SESSION_INVALID"
        });
      }
      try {
        const result = repository.setFamilySessionCurrentStudent({
          familyId: context.familyId,
          sessionId: context.sessionId,
          studentId
        });
        insertFamilyAudit(
          context,
          "student.current_selected",
          "student",
          result.after.id,
          { currentStudentId: result.before?.id ?? null },
          { currentStudentId: result.after.id }
        );
        return result;
      } catch (error) {
        throw new AuthError(error.message, {
          status: 403,
          code: "STUDENT_SELECTION_DENIED"
        });
      }
    },

    assignChildMathTextbook(
      context,
      studentId,
      { textbookId, confirmCrossGrade, gradeChangeReason } = {}
    ) {
      ensureParentContext(context);
      try {
        const result = repository.assignStudentInitialMathTextbook({
          familyId: context.familyId,
          studentId,
          textbookId,
          confirmCrossGrade,
          gradeChangeReason
        });
        insertFamilyAudit(
          context,
          "student.math_textbook_assigned",
          "student",
          result.after.id,
          { textbookId: result.before.textbookId ?? null },
          {
            textbookId: result.after.textbookId,
            gradeChange: result.gradeChange
          }
        );
        return result;
      } catch (error) {
        throw new AuthError(error.message, {
          status: 400,
          code: "MATH_TEXTBOOK_INVALID"
        });
      }
    },

    updateFamily(context, { name } = {}) {
      ensureParentContext(context);
      const result = repository.updateFamily({
        familyId: context.familyId,
        name
      });
      insertFamilyAudit(
        context,
        "family.updated",
        "family",
        result.after.id,
        result.before,
        result.after
      );
      return result.after;
    },

    createChild(context, { name, grade } = {}) {
      ensureParentContext(context);
      try {
        const child = repository.createFamilyStudent({
          familyId: context.familyId,
          name,
          grade
        });
        insertFamilyAudit(
          context,
          "student.created",
          "student",
          child.id,
          {},
          child
        );
        if (!context.studentId && context.sessionId) {
          repository.setFamilySessionCurrentStudent({
            familyId: context.familyId,
            sessionId: context.sessionId,
            studentId: child.id
          });
        }
        return child;
      } catch (error) {
        if (/配额/.test(String(error.message))) {
          throw new AuthError(error.message, {
            status: 409,
            code: "CHILD_QUOTA_EXCEEDED"
          });
        }
        throw new AuthError(error.message, { status: 400, code: "CHILD_INVALID" });
      }
    },

    updateChild(context, studentId, { name, grade, status } = {}) {
      ensureParentContext(context);
      try {
        const result = repository.updateFamilyStudent({
          familyId: context.familyId,
          studentId,
          name,
          grade,
          status
        });
        insertFamilyAudit(
          context,
          "student.updated",
          "student",
          result.after.id,
          result.before,
          result.after
        );
        return result.after;
      } catch (error) {
        if (/配额/.test(String(error.message))) {
          throw new AuthError(error.message, {
            status: 409,
            code: "CHILD_QUOTA_EXCEEDED"
          });
        }
        throw new AuthError(error.message, { status: 400, code: "CHILD_INVALID" });
      }
    },

    archiveChild(context, studentId) {
      ensureParentContext(context);
      try {
        const result = repository.archiveFamilyStudent({
          familyId: context.familyId,
          studentId
        });
        insertFamilyAudit(
          context,
          "student.archived",
          "student",
          result.after.id,
          result.before,
          result.after
        );
        return result.after;
      } catch (error) {
        throw new AuthError(error.message, { status: 400, code: "CHILD_INVALID" });
      }
    },

    listFamilyAudit(context, { limit = 50 } = {}) {
      ensureParentContext(context);
      return repository.listAuditEvents(context.familyId, { limit });
    },

    async ensurePlatformAdmin({ loginName, password, role = "admin" } = {}) {
      const existing = repository.getPlatformAdminCredentialsByLogin(loginName);
      if (existing) return repository.getPlatformAdmin(existing.id);
      const passwordHash = await hashPassword(password);
      return repository.ensurePlatformAdmin({ loginName, passwordHash, role });
    },

    async loginPlatformAdmin({ loginName, password } = {}) {
      const admin = repository.getPlatformAdminCredentialsByLogin(loginName);
      if (!admin || admin.status !== "active") {
        throw new AuthError("管理员登录名或密码错误", {
          status: 401,
          code: "PLATFORM_LOGIN_FAILED"
        });
      }
      const matches = await verifyPassword(password, admin.passwordHash);
      if (!matches || admin.role !== "admin") {
        throw new AuthError("管理员登录名或密码错误", {
          status: 401,
          code: "PLATFORM_LOGIN_FAILED"
        });
      }
      const updated = repository.markPlatformAdminLogin(admin.id);
      const issued = repository.createPlatformSession({ adminId: admin.id });
      repository.insertPlatformAuditEvent({
        adminId: admin.id,
        action: "platform.login",
        targetType: "platform_admin",
        targetId: admin.id,
        before: {},
        after: { at: updated.lastLoginAt }
      });
      return { admin: updated, token: issued.token };
    },

    logoutPlatformAdmin(token) {
      const session = repository.resolvePlatformSession(token);
      if (!session) return false;
      const revoked = repository.revokePlatformSession(token);
      if (revoked) {
        repository.insertPlatformAuditEvent({
          adminId: session.adminId,
          action: "platform.logout",
          targetType: "platform_session",
          targetId: session.id,
          before: { revoked: false },
          after: { revoked: true }
        });
      }
      return revoked;
    },

    createInviteCode(adminContext, options) {
      ensureAdminContext(adminContext);
      return repository.createInviteCode({
        adminId: adminContext.adminId,
        ...options
      });
    },

    createPublicQuestion(adminContext, input = {}) {
      ensureAdminContext(adminContext);
      const question = repository.createQuestionBankQuestion({
        ...input,
        scope: "public",
        ownerFamilyId: null,
        createdByType: "admin",
        createdById: adminContext.adminId,
        status: "draft"
      });
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "question.created",
        targetType: "question",
        targetId: question.id,
        before: {},
        after: {
          subject: question.subject,
          grade: question.grade,
          versionNo: question.currentVersion?.versionNo || null
        }
      });
      return question;
    },

    addPublicQuestionVersion(adminContext, questionId, input = {}) {
      ensureAdminContext(adminContext);
      const before = repository.getQuestionBankQuestion(questionId, {
        includeContent: false
      });
      const question = repository.addQuestionBankVersion(questionId, {
        ...input,
        status: input.status || "draft",
        publishedByType: "admin",
        publishedById: adminContext.adminId
      });
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "question.version_added",
        targetType: "question",
        targetId: question.id,
        before: {
          status: before?.status || null,
          versionNo: before?.currentVersion?.versionNo || null
        },
        after: {
          status: question.status,
          versionNo: question.currentVersion?.versionNo || null
        }
      });
      return question;
    },

    publishPublicQuestion(adminContext, questionId) {
      ensureAdminContext(adminContext);
      const published = repository.publishQuestionBankQuestion(questionId, {
        publishedByType: "admin",
        publishedById: adminContext.adminId
      });
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "question.published",
        targetType: "question",
        targetId: published.id,
        before: {},
        after: {
          scope: published.scope,
          versionNo: published.currentVersion?.versionNo || null
        }
      });
      return published;
    },

    listInviteCodes(adminContext, options) {
      ensureAdminContext(adminContext);
      return repository.listInviteCodes(options);
    },

    revokeInviteCode(adminContext, id) {
      ensureAdminContext(adminContext);
      return repository.revokeInviteCode(id, {
        adminId: adminContext.adminId
      });
    },

    updateFamilyQuota(
      adminContext,
      familyId,
      { maxChildren, maxDevices } = {}
    ) {
      ensureAdminContext(adminContext);
      const result = repository.setFamilyQuota({
        familyId,
        maxChildren,
        maxDevices,
        updatedByType: "admin",
        updatedById: adminContext.adminId
      });
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "family_quota.updated",
        targetType: "family",
        targetId: Number(familyId),
        before: result.before,
        after: result.after
      });
      return result.after;
    },

    listPlatformFamilies(adminContext, { limit = 100 } = {}) {
      ensureAdminContext(adminContext);
      return repository.listFamilies({ limit }).map((family) => {
        const students = repository.listFamilyStudentsWithOptions(family.id, {
          includeArchived: true
        });
        const devices = repository.listFamilyDevices(family.id, {
          includeRevoked: true
        });
        return {
          ...family,
          quota: repository.getFamilyQuota(family.id),
          counts: {
            students: students.length,
            activeStudents: students.filter((item) => item.status === "active")
              .length,
            devices: devices.length,
            activeDevices: devices.filter((item) => item.status === "active")
              .length
          }
        };
      });
    },

    getPlatformFamily(adminContext, familyId) {
      ensureAdminContext(adminContext);
      const family = repository.getFamily(familyId);
      if (!family) {
        throw new AuthError("家庭不存在", {
          status: 404,
          code: "FAMILY_NOT_FOUND"
        });
      }
      return {
        family,
        quota: repository.getFamilyQuota(family.id),
        users: repository.listFamilyUsers(family.id),
        students: repository.listFamilyStudentsWithOptions(family.id, {
          includeArchived: true
        }),
        devices: repository.listFamilyDevices(family.id, {
          includeRevoked: true
        })
      };
    },

    setPlatformFamilyStatus(adminContext, familyId, { status } = {}) {
      ensureAdminContext(adminContext);
      let result;
      try {
        result = repository.setFamilyStatus({ familyId, status });
      } catch (error) {
        throw new AuthError(error.message || "家庭更新失败", {
          status: /不存在/.test(String(error.message)) ? 404 : 400,
          code: "FAMILY_STATUS_INVALID"
        });
      }
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "family.status_updated",
        targetType: "family",
        targetId: result.after.id,
        before: { status: result.before.status },
        after: { status: result.after.status }
      });
      return result.after;
    },

    revokePlatformDevice(adminContext, deviceId) {
      ensureAdminContext(adminContext);
      const device = repository.getDevice(deviceId);
      if (!device) {
        throw new AuthError("设备不存在", {
          status: 404,
          code: "DEVICE_NOT_FOUND"
        });
      }
      if (device.status === "revoked") return device;
      const result = repository.revokeDevice({
        deviceId: device.id,
        familyId: device.familyId
      });
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "device.revoked",
        targetType: "device",
        targetId: device.id,
        before: {
          status: result.before.status,
          familyId: device.familyId,
          studentId: device.boundStudentId
        },
        after: { status: result.after.status }
      });
      return result.after;
    },

    listPlatformAudit(adminContext, { limit = 50, action = null } = {}) {
      ensureAdminContext(adminContext);
      return repository.listPlatformAuditEvents({ limit, action });
    },

    listPlatformFeatureFlags(adminContext) {
      ensureAdminContext(adminContext);
      return flags.list();
    },

    setPlatformFeatureFlag(adminContext, key, { enabled } = {}) {
      ensureAdminContext(adminContext);
      if (!flags.get(key)) {
        throw new AuthError("未知的平台功能开关", {
          status: 404,
          code: "FEATURE_FLAG_NOT_FOUND"
        });
      }
      let before;
      let after;
      try {
        before = flags.get(key);
        after = flags.set(key, enabled, {
          adminId: adminContext.adminId
        });
      } catch (error) {
        throw new AuthError(error.message || "功能开关更新失败", {
          status: 400,
          code: "FEATURE_FLAG_INVALID"
        });
      }
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "feature_flag.updated",
        targetType: "feature_flag",
        targetId: null,
        before: { key, enabled: before.enabled },
        after: { key, enabled: after.enabled }
      });
      return after;
    },

    listPublicQuestions(
      adminContext,
      { subject = null, grade = null, includeRetired = false, limit = 100 } = {}
    ) {
      ensureAdminContext(adminContext);
      const rows = repository.listQuestionBankQuestions({
        scope: "public",
        subject,
        grade,
        includeRetired: includeRetired === true
      });
      return rows
        .slice(0, Math.max(1, Math.min(Number(limit) || 100, 200)))
        .map((row) =>
          repository.getQuestionBankQuestion(row.id, { includeContent: true })
        )
        .filter(Boolean);
    },

    retirePublicQuestion(adminContext, questionId) {
      ensureAdminContext(adminContext);
      let result;
      try {
        result = repository.retireQuestionBankQuestion(questionId, {
          retiredByType: "admin",
          retiredById: adminContext.adminId
        });
      } catch (error) {
        throw new AuthError(error.message || "公共题下架失败", {
          status: /不存在/.test(String(error.message)) ? 404 : 400,
          code: "QUESTION_RETIRE_INVALID"
        });
      }
      repository.insertPlatformAuditEvent({
        adminId: adminContext.adminId,
        action: "question.retired",
        targetType: "question",
        targetId: result.after.id,
        before: { status: result.before.status },
        after: { status: result.after.status }
      });
      return result.after;
    }
  };
}
