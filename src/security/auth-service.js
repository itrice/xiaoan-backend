import { hashPassword, verifyPassword } from "./password.js";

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

export function createAuthService({ repository } = {}) {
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
      return repository.createQuestionBankQuestion({
        ...input,
        scope: "public",
        ownerFamilyId: null,
        createdByType: "admin",
        createdById: adminContext.adminId,
        status: "draft"
      });
    },

    addPublicQuestionVersion(adminContext, questionId, input = {}) {
      ensureAdminContext(adminContext);
      return repository.addQuestionBankVersion(questionId, {
        ...input,
        status: input.status || "draft",
        publishedByType: "admin",
        publishedById: adminContext.adminId
      });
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

    updateFamilyQuota(adminContext, familyId, { maxChildren } = {}) {
      ensureAdminContext(adminContext);
      const result = repository.setFamilyQuota({
        familyId,
        maxChildren,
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
    }
  };
}
