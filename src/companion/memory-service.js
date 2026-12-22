import { randomUUID } from "node:crypto";

export const COMPANION_MEMORY_CATEGORIES = Object.freeze([
  "interest",
  "preference",
  "goal",
  "important_experience"
]);

const CATEGORY_SET = new Set(COMPANION_MEMORY_CATEGORIES);
const STATUS_SET = new Set(["proposed", "confirmed", "archived"]);
const PROPOSAL_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export class CompanionMemoryError extends Error {
  constructor(message, { status = 400, code = "COMPANION_MEMORY_INVALID" } = {}) {
    super(message);
    this.name = "CompanionMemoryError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new CompanionMemoryError(message, { status, code });
}

function normalizeContent(value) {
  const content = String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();
  if (content.length < 2 || content.length > 200) {
    fail(422, "COMPANION_MEMORY_CONTENT_INVALID", "记忆内容必须是 2～200 个字");
  }
  if (/[\u0000-\u001f\u007f]/.test(content)) {
    fail(422, "COMPANION_MEMORY_CONTENT_INVALID", "记忆内容包含无效字符");
  }
  return content;
}

function normalizeCategory(value) {
  const category = String(value ?? "").trim();
  if (!CATEGORY_SET.has(category)) {
    fail(
      422,
      "COMPANION_MEMORY_CATEGORY_INVALID",
      "记忆类别只能是兴趣、偏好、目标或重要经历"
    );
  }
  return category;
}

function normalizeStatus(value) {
  const status = String(value ?? "").trim();
  if (!STATUS_SET.has(status)) {
    fail(422, "COMPANION_MEMORY_STATUS_INVALID", "记忆状态无效");
  }
  return status;
}

function mapMemory(row) {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    status: row.status,
    source: row.source,
    confirmedByType: row.confirmed_by_type || null,
    confirmedAt: row.confirmed_at || null,
    expiresAt: row.expires_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createCompanionMemoryService({
  repository,
  clock = () => new Date(),
  idFactory = () => `mem_${randomUUID().replaceAll("-", "")}`
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createCompanionMemoryService 需要 LearningRepository");
  }
  const db = repository.db;

  function now() {
    const value = clock();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new TypeError("clock 必须返回有效时间");
    }
    return date;
  }

  function requireParentContext(context) {
    if (
      !context ||
      context.source !== "parent_session" ||
      !Number.isInteger(Number(context.familyId)) ||
      !Number.isInteger(Number(context.studentId)) ||
      Number(context.familyId) <= 0 ||
      Number(context.studentId) <= 0
    ) {
      fail(401, "COMPANION_FAMILY_SESSION_REQUIRED", "需要有效的家庭会话和当前孩子");
    }
    return {
      familyId: Number(context.familyId),
      studentId: Number(context.studentId),
      userId: context.userId || null
    };
  }

  function resolveInternalContext({ familyId, studentId, devicePublicId }) {
    const f = Number(familyId);
    const s = Number(studentId);
    const publicId = String(devicePublicId || "").trim();
    if (
      !Number.isInteger(f) ||
      f <= 0 ||
      !Number.isInteger(s) ||
      s <= 0 ||
      !publicId
    ) {
      fail(403, "COMPANION_DEVICE_CONTEXT_REQUIRED", "缺少有效的设备绑定上下文");
    }
    const device = db
      .prepare(
        `SELECT id, family_id, bound_student_id
         FROM devices
         WHERE public_id = ? AND status = 'active'
           AND family_id = ? AND bound_student_id = ?`
      )
      .get(publicId, f, s);
    if (!device) {
      fail(403, "COMPANION_DEVICE_BINDING_INVALID", "设备未绑定到当前孩子或已撤销");
    }
    return {
      source: "internal_service",
      familyId: f,
      studentId: s,
      deviceId: Number(device.id)
    };
  }

  function requireMemory(context, memoryId) {
    const row = db
      .prepare(
        `SELECT * FROM companion_memories
         WHERE id = ? AND family_id = ? AND student_id = ?`
      )
      .get(String(memoryId || ""), context.familyId, context.studentId);
    if (!row) {
      fail(404, "COMPANION_MEMORY_NOT_FOUND", "没有找到这条伙伴记忆");
    }
    return row;
  }

  function audit(context, action, memoryId, before, after) {
    repository.insertAuditEvent({
      familyId: context.familyId,
      actorType: context.source === "internal_service" ? "system" : "parent",
      actorId: context.userId || context.deviceId || null,
      action,
      targetType: "companion_memory",
      targetId: memoryId,
      before: before || {},
      after: after || {}
    });
  }

  function insertMemory(context, input, source, createdByType) {
    const category = normalizeCategory(input.category);
    const content = normalizeContent(input.content);
    const timestamp = now().toISOString();
    const id = idFactory();
    const expiresAt =
      source === "agent"
        ? new Date(now().getTime() + PROPOSAL_TTL_MS).toISOString()
        : null;
    db.prepare(
      `INSERT INTO companion_memories (
        id, family_id, student_id, category, content, status, source,
        created_by_type, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?)`
    ).run(
      id,
      context.familyId,
      context.studentId,
      category,
      content,
      source,
      createdByType,
      expiresAt,
      timestamp,
      timestamp
    );
    audit(context, "companion_memory.proposed", id, {}, {
      category,
      status: "proposed"
    });
    return mapMemory(requireMemory(context, id));
  }

  function listMemories(context, { status = null, category = null } = {}) {
    const owner = requireParentContext(context);
    const conditions = [
      "family_id = ?",
      "student_id = ?",
      "(expires_at IS NULL OR expires_at > ?)"
    ];
    const params = [owner.familyId, owner.studentId, now().toISOString()];
    if (status !== null) {
      conditions.push("status = ?");
      params.push(normalizeStatus(status));
    }
    if (category !== null) {
      conditions.push("category = ?");
      params.push(normalizeCategory(category));
    }
    return db
      .prepare(
        `SELECT * FROM companion_memories
         WHERE ${conditions.join(" AND ")}
         ORDER BY updated_at DESC, id DESC`
      )
      .all(...params)
      .map(mapMemory);
  }

  function createMemory(context, input = {}) {
    requireParentContext(context);
    return insertMemory(context, input, "guardian", "guardian");
  }

  function updateMemory(context, memoryId, patch = {}) {
    const owner = requireParentContext(context);
    const current = requireMemory(owner, memoryId);
    const content =
      patch.content === undefined ? current.content : normalizeContent(patch.content);
    const category =
      patch.category === undefined
        ? current.category
        : normalizeCategory(patch.category);
    const contentChanged =
      content !== current.content || category !== current.category;
    const requestedStatus =
      patch.status === undefined ? null : normalizeStatus(patch.status);
    let status = requestedStatus ?? current.status;
    let confirmedBy = current.confirmed_by_type;
    let confirmedAt = current.confirmed_at;

    if (contentChanged && requestedStatus === "confirmed") {
      fail(
        409,
        "COMPANION_MEMORY_RECONFIRM_REQUIRED",
        "修改记忆内容后需要重新确认"
      );
    }
    if (contentChanged && current.status === "confirmed" && patch.status === undefined) {
      status = "proposed";
      confirmedBy = null;
      confirmedAt = null;
    }
    if (status === "confirmed" && current.status !== "confirmed") {
      const by = String(patch.confirmedBy || "guardian");
      if (by !== "student" && by !== "guardian") {
        fail(422, "COMPANION_MEMORY_CONFIRMED_BY_INVALID", "确认人无效");
      }
      confirmedBy = by;
      confirmedAt = now().toISOString();
    }
    if (status !== "confirmed") {
      confirmedBy = null;
      confirmedAt = null;
    }

    const timestamp = now().toISOString();
    db.prepare(
      `UPDATE companion_memories
       SET category = ?, content = ?, status = ?, confirmed_by_type = ?,
           confirmed_at = ?, updated_at = ?
       WHERE id = ? AND family_id = ? AND student_id = ?`
    ).run(
      category,
      content,
      status,
      confirmedBy,
      confirmedAt,
      timestamp,
      current.id,
      owner.familyId,
      owner.studentId
    );
    audit(owner, "companion_memory.updated", current.id, {
      category: current.category,
      status: current.status
    }, {
      category,
      status,
      confirmedByType: confirmedBy
    });
    return mapMemory(requireMemory(owner, current.id));
  }

  function deleteMemory(context, memoryId) {
    const owner = requireParentContext(context);
    const current = requireMemory(owner, memoryId);
    db.prepare(
      `DELETE FROM companion_memories
       WHERE id = ? AND family_id = ? AND student_id = ?`
    ).run(current.id, owner.familyId, owner.studentId);
    audit(owner, "companion_memory.deleted", current.id, {
      category: current.category,
      status: current.status
    }, { deleted: true });
    return { deleted: true, id: current.id };
  }

  function proposeFromAgent(context, input = {}) {
    if (!context || context.source !== "internal_service") {
      fail(403, "COMPANION_AGENT_CONTEXT_REQUIRED", "只有已绑定 Agent 可以提议记忆");
    }
    return insertMemory(context, input, "agent", "agent");
  }

  function retrieveForAgent(context, { category = null, limit = 5 } = {}) {
    if (!context || context.source !== "internal_service") {
      fail(403, "COMPANION_AGENT_CONTEXT_REQUIRED", "只有已绑定 Agent 可以读取记忆");
    }
    const max = Number(limit);
    if (!Number.isInteger(max) || max < 1 || max > 10) {
      fail(422, "COMPANION_MEMORY_LIMIT_INVALID", "记忆读取数量必须是 1～10");
    }
    const conditions = [
      "family_id = ?",
      "student_id = ?",
      "status = 'confirmed'",
      "(expires_at IS NULL OR expires_at > ?)"
    ];
    const params = [
      Number(context.familyId),
      Number(context.studentId),
      now().toISOString()
    ];
    if (category !== null) {
      conditions.push("category = ?");
      params.push(normalizeCategory(category));
    }
    params.push(max);
    return db
      .prepare(
        `SELECT * FROM companion_memories
         WHERE ${conditions.join(" AND ")}
         ORDER BY updated_at DESC, id DESC LIMIT ?`
      )
      .all(...params)
      .map(mapMemory);
  }

  return {
    resolveInternalContext,
    listMemories,
    createMemory,
    updateMemory,
    deleteMemory,
    proposeFromAgent,
    retrieveForAgent
  };
}
