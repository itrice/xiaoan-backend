import { createHash, randomUUID } from "node:crypto";
import { LRUCache } from "lru-cache";
import { EINK_FRAME_BYTES } from "../eink/render.js";
import {
  EINK_LEARNING_LAYOUT_VERSION,
  renderEinkLearningPage
} from "../eink/learning.js";
import { etagMatches } from "../eink/service.js";
import { normalizeTextScale } from "../eink/text-layout.js";

const PAGE_GRANT_TTL_MS = 24 * 60 * 60 * 1000;
const ACTIVE_SESSION_STATUSES = new Set(["active", "paused"]);
const ACTIVE_TASK_STATUSES = new Set(["pending", "presented"]);
const PAGE_TYPES = new Set([
  "math_question",
  "math_hint",
  "math_retry",
  "dictation_prompt",
  "dictation_complete"
]);

export class LearningPageError extends Error {
  constructor(message, { status = 404, code = "LEARNING_PAGE_NOT_FOUND" } = {}) {
    super(message);
    this.name = "LearningPageError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new LearningPageError(message, { status, code });
}

function pageIdFactory() {
  return `page_${randomUUID().replaceAll("-", "")}`;
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function positionLabel(domainView) {
  const position = Number(domainView.task?.position || 0);
  const total = Number(domainView.progress?.total || position || 1);
  return `${Math.max(1, position)}/${Math.max(position, total, 1)}`;
}

function mathPartLayoutLabel(layout) {
  if (layout === "horizontal") return "横式";
  if (layout === "vertical") return "竖式";
  if (layout === "stepwise") return "脱式";
  return "";
}

export function safeMathQuestionBody(presentation) {
  const sections = [presentation?.question].filter(
    (value) => typeof value === "string" && value.trim()
  );
  for (const part of Array.isArray(presentation?.parts)
    ? presentation.parts
    : []) {
    if (!part || typeof part !== "object") continue;
    const label = String(part.label || "").trim();
    const prompt = String(part.prompt || "").trim();
    const layout = mathPartLayoutLabel(part.calculationLayout);
    const text = [label, layout ? `【${layout}】` : "", prompt]
      .filter(Boolean)
      .join(" ")
      .trim();
    if (text) sections.push(text);
  }
  return sections.join("\n\n").trim();
}

function buildPageSpec(domainView) {
  const session = domainView?.session;
  const task = domainView?.task;
  if (
    !session ||
    !task ||
    !ACTIVE_SESSION_STATUSES.has(session.status) ||
    !ACTIVE_TASK_STATUSES.has(task.status)
  ) {
    return null;
  }

  const hintLevel = Number(task.hintLevel || 0);
  const answerRevealed = task.answerRevealed === true;
  const presentation = task.presentation || {};
  const common = {
    hintLevel,
    answerRevealed,
    stateKey: `h${hintLevel}-a${answerRevealed ? 1 : 0}`,
    headerRight: positionLabel(domainView)
  };

  if (session.kind === "math") {
    if (answerRevealed) {
      return {
        ...common,
        pageType: "math_retry",
        renderModel: {
          headerLeft: "数学 · 重新作答",
          headerRight: common.headerRight,
          body: "已经查看过答案。\n请在纸上独立重做一遍，再通过语音提交这次作答。",
          footer: "查看答案后的重做不会直接算作独立掌握"
        }
      };
    }
    if (hintLevel > 0) {
      const hint = String(presentation.hint || "").trim();
      if (!hint) return null;
      return {
        ...common,
        pageType: "math_hint",
        renderModel: {
          headerLeft: "数学 · 提示",
          headerRight: common.headerRight,
          body: hint,
          footer: "提示后作答只算受提示完成；请继续尝试独立重做"
        }
      };
    }
    const question = safeMathQuestionBody(presentation);
    if (!question) return null;
    return {
      ...common,
      pageType: "math_question",
      renderModel: {
        headerLeft: "数学 · 独立练习",
        headerRight: common.headerRight,
        body: question,
        footer: "先独立尝试；需要提示时请语音请求"
      }
    };
  }

  if (session.kind === "dictation" && answerRevealed) {
    return null;
  }
  const chinese = session.subject === "chinese";
  const cue = presentation.dictationCue;
  const cueText = String(cue?.text || "").trim();
  return {
    ...common,
    pageType: "dictation_prompt",
    renderModel: {
      variant: "dictation_cue",
      headerLeft: chinese ? "语文 · 词语听写" : "英语 · 单词听写",
      headerRight: common.headerRight,
      body: cueText || "（缺少听写提示）"
    }
  };
}

function buildCompletionPageSpec(domainView) {
  const session = domainView?.session;
  if (
    !session ||
    session.kind !== "dictation" ||
    session.status !== "completed"
  ) {
    return null;
  }
  const answers = Array.isArray(domainView?.dictationResult?.answers)
    ? domainView.dictationResult.answers
        .map((value) => String(value || "").trim())
        .filter(Boolean)
    : [];
  if (!answers.length) return null;
  return {
    pageType: "dictation_complete",
    stateKey: "complete",
    renderModel: {
      variant: "dictation_answers",
      headerLeft:
        session.subject === "chinese"
          ? "语文词语听写 · 已完成"
          : "英语单词听写 · 已完成",
      headerRight: `共 ${answers.length} 项`,
      answers
    }
  };
}

function expireGrantRows(db, nowIso) {
  db.prepare(
    "DELETE FROM learning_page_grants WHERE expires_at <= ?"
  ).run(nowIso);
  db.prepare(
    "DELETE FROM learning_result_page_grants WHERE expires_at <= ?"
  ).run(nowIso);
}

export function createLearningPageService({
  repository,
  clock = () => new Date(),
  idFactory = pageIdFactory,
  renderer = renderEinkLearningPage,
  cache = new LRUCache({ max: 64 })
} = {}) {
  if (!repository?.db) {
    throw new TypeError("createLearningPageService 需要 LearningRepository");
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

  function requireDeviceContext(context) {
    if (
      !context ||
      context.source !== "internal_service" ||
      !Number.isInteger(Number(context.familyId)) ||
      !Number.isInteger(Number(context.studentId)) ||
      !Number.isInteger(Number(context.deviceId)) ||
      Number(context.familyId) <= 0 ||
      Number(context.studentId) <= 0 ||
      Number(context.deviceId) <= 0
    ) {
      fail(
        403,
        "LEARNING_PAGE_DEVICE_CONTEXT_REQUIRED",
        "学习页面只能由已绑定设备的 Agent 访问"
      );
    }
    return {
      familyId: Number(context.familyId),
      studentId: Number(context.studentId),
      deviceId: Number(context.deviceId)
    };
  }

  function loadCurrentScope(scope, sessionId, taskId) {
    return db
      .prepare(
        `SELECT s.id AS session_id, s.family_id, s.student_id, s.kind,
                s.subject, s.status AS session_status, s.current_task_id,
                s.expires_at AS session_expires_at,
                t.id AS task_id, t.status AS task_status, t.hint_level,
                t.answer_revealed, t.position,
                d.id AS device_id, d.status AS device_status,
                d.bound_student_id
         FROM learning_sessions s
         JOIN learning_tasks t
           ON t.id = ? AND t.session_id = s.id
          AND t.family_id = s.family_id AND t.student_id = s.student_id
         JOIN devices d
           ON d.id = ? AND d.family_id = s.family_id
          AND d.bound_student_id = s.student_id AND d.status = 'active'
         WHERE s.id = ? AND s.family_id = ? AND s.student_id = ?`
      )
      .get(
        taskId,
        scope.deviceId,
        sessionId,
        scope.familyId,
        scope.studentId
      );
  }

  function domainMatchesCurrent(domainView, current) {
    const task = domainView.task;
    return Boolean(
      current &&
        current.session_status === domainView.session.status &&
        current.current_task_id === task.id &&
        current.task_id === task.id &&
        current.task_status === task.status &&
        Number(current.hint_level) === Number(task.hintLevel || 0) &&
        Boolean(current.answer_revealed) === Boolean(task.answerRevealed) &&
        ACTIVE_TASK_STATUSES.has(current.task_status)
    );
  }

  function issueForSession(context, domainView) {
    const scope = requireDeviceContext(context);
    const spec = buildPageSpec(domainView);
    if (!spec) return null;
    const sessionId = String(domainView.session.id);
    const taskId = String(domainView.task.id);
    const current = loadCurrentScope(scope, sessionId, taskId);
    if (!domainMatchesCurrent(domainView, current)) return null;

    const issuedAt = now();
    const nowIso = issuedAt.toISOString();
    const sessionExpiry = Date.parse(current.session_expires_at);
    const expiresAt = new Date(
      Math.min(
        issuedAt.getTime() + PAGE_GRANT_TTL_MS,
        Number.isFinite(sessionExpiry) ? sessionExpiry : 0
      )
    );
    if (expiresAt.getTime() <= issuedAt.getTime()) return null;

    expireGrantRows(db, nowIso);
    const payloadJson = JSON.stringify(spec.renderModel);
    const existing = db
      .prepare(
        `SELECT page_id, render_payload_json, render_layout_version, expires_at
         FROM learning_page_grants
         WHERE session_id = ? AND task_id = ? AND page_type = ? AND state_key = ?`
      )
      .get(sessionId, taskId, spec.pageType, spec.stateKey);
    if (existing) {
      if (
        existing.render_payload_json !== payloadJson ||
        existing.render_layout_version !== EINK_LEARNING_LAYOUT_VERSION
      ) {
        db.prepare(
          `UPDATE learning_page_grants
           SET render_payload_json = ?, render_layout_version = ?, expires_at = ?
           WHERE page_id = ?`
        ).run(
          payloadJson,
          EINK_LEARNING_LAYOUT_VERSION,
          expiresAt.toISOString(),
          existing.page_id
        );
        cache.delete(existing.page_id);
      }
      return existing.page_id;
    }

    const pageId = idFactory();
    db.prepare(
      `INSERT INTO learning_page_grants (
        page_id, family_id, student_id, device_id, session_id, task_id,
        page_type, state_key, hint_level, answer_revealed,
        render_layout_version, render_payload_json, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      pageId,
      scope.familyId,
      scope.studentId,
      scope.deviceId,
      sessionId,
      taskId,
      spec.pageType,
      spec.stateKey,
      spec.hintLevel,
      spec.answerRevealed ? 1 : 0,
      EINK_LEARNING_LAYOUT_VERSION,
      payloadJson,
      nowIso,
      expiresAt.toISOString()
    );
    return pageId;
  }

  function issueResultForSession(context, domainView) {
    const scope = requireDeviceContext(context);
    const spec = buildCompletionPageSpec(domainView);
    if (!spec) return null;
    const sessionId = String(domainView.session.id);
    const session = db
      .prepare(
        `SELECT s.id, s.family_id, s.student_id, s.kind, s.status,
                s.expires_at
         FROM learning_sessions s
         JOIN devices d
           ON d.id = ? AND d.family_id = s.family_id
          AND d.bound_student_id = s.student_id AND d.status = 'active'
         WHERE s.id = ? AND s.family_id = ? AND s.student_id = ?`
      )
      .get(
        scope.deviceId,
        sessionId,
        scope.familyId,
        scope.studentId
      );
    if (
      !session ||
      session.kind !== "dictation" ||
      session.status !== "completed"
    ) {
      return null;
    }

    const issuedAt = now();
    const nowIso = issuedAt.toISOString();
    const sessionExpiry = Date.parse(session.expires_at);
    const expiresAt = new Date(
      Math.min(
        issuedAt.getTime() + PAGE_GRANT_TTL_MS,
        Number.isFinite(sessionExpiry) ? sessionExpiry : 0
      )
    );
    if (expiresAt.getTime() <= issuedAt.getTime()) return null;

    expireGrantRows(db, nowIso);
    const payloadJson = JSON.stringify(spec.renderModel);
    const existing = db
      .prepare(
        `SELECT page_id, render_payload_json, render_layout_version
         FROM learning_result_page_grants
         WHERE session_id = ? AND page_type = ?`
      )
      .get(sessionId, spec.pageType);
    if (existing) {
      if (
        existing.render_payload_json !== payloadJson ||
        existing.render_layout_version !== EINK_LEARNING_LAYOUT_VERSION
      ) {
        db.prepare(
          `UPDATE learning_result_page_grants
           SET render_payload_json = ?, render_layout_version = ?, expires_at = ?
           WHERE page_id = ?`
        ).run(
          payloadJson,
          EINK_LEARNING_LAYOUT_VERSION,
          expiresAt.toISOString(),
          existing.page_id
        );
        cache.delete(existing.page_id);
      }
      return existing.page_id;
    }

    const pageId = idFactory();
    db.prepare(
      `INSERT INTO learning_result_page_grants (
        page_id, family_id, student_id, device_id, session_id, page_type,
        render_layout_version, render_payload_json, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      pageId,
      scope.familyId,
      scope.studentId,
      scope.deviceId,
      sessionId,
      spec.pageType,
      EINK_LEARNING_LAYOUT_VERSION,
      payloadJson,
      nowIso,
      expiresAt.toISOString()
    );
    return pageId;
  }

  function pageTypeMatchesCurrent(grant, current) {
    if (current.kind === "dictation") {
      return (
        grant.page_type === "dictation_prompt" &&
        Number(current.answer_revealed) === 0
      );
    }
    if (Number(current.answer_revealed) === 1) {
      return grant.page_type === "math_retry";
    }
    if (Number(current.hint_level) > 0) {
      return grant.page_type === "math_hint";
    }
    return grant.page_type === "math_question";
  }

  function authorizePage(context, pageId) {
    const scope = requireDeviceContext(context);
    const pageKey = String(pageId || "");
    let row = db
      .prepare(
        `SELECT g.page_id, g.family_id, g.student_id, g.device_id,
                g.session_id, g.task_id, g.page_type, g.state_key,
                g.hint_level, g.answer_revealed, g.render_layout_version,
                g.render_payload_json, g.created_at, g.expires_at,
                s.kind, s.subject, s.status AS session_status,
                s.current_task_id, s.expires_at AS session_expires_at,
                t.status AS task_status, t.hint_level AS current_hint_level,
                t.answer_revealed AS current_answer_revealed,
                d.status AS device_status, d.bound_student_id, d.cache_epoch
         FROM learning_page_grants g
         JOIN learning_sessions s
           ON s.id = g.session_id AND s.family_id = g.family_id
          AND s.student_id = g.student_id
         JOIN learning_tasks t
           ON t.id = g.task_id AND t.session_id = s.id
          AND t.family_id = g.family_id AND t.student_id = g.student_id
         JOIN devices d
           ON d.id = g.device_id AND d.family_id = g.family_id
         WHERE g.page_id = ? AND g.family_id = ? AND g.student_id = ?
           AND g.device_id = ?`
      )
      .get(
        pageKey,
        scope.familyId,
        scope.studentId,
        scope.deviceId
      );
    let resultGrant = false;
    if (!row) {
      row = db
        .prepare(
          `SELECT g.page_id, g.family_id, g.student_id, g.device_id,
                  g.session_id, g.page_type, g.render_layout_version,
                  g.render_payload_json, g.created_at, g.expires_at,
                  s.kind, s.subject, s.status AS session_status,
                  s.expires_at AS session_expires_at,
                  d.status AS device_status, d.bound_student_id, d.cache_epoch
           FROM learning_result_page_grants g
           JOIN learning_sessions s
             ON s.id = g.session_id AND s.family_id = g.family_id
            AND s.student_id = g.student_id
           JOIN devices d
             ON d.id = g.device_id AND d.family_id = g.family_id
           WHERE g.page_id = ? AND g.family_id = ? AND g.student_id = ?
             AND g.device_id = ?`
        )
        .get(
          pageKey,
          scope.familyId,
          scope.studentId,
          scope.deviceId
        );
      resultGrant = Boolean(row);
    }
    if (!row) {
      fail(404, "LEARNING_PAGE_NOT_FOUND", "学习页面不存在或无权访问");
    }

    const current = now();
    if (
      Date.parse(row.expires_at) <= current.getTime() ||
      Date.parse(row.session_expires_at) <= current.getTime()
    ) {
      fail(410, "LEARNING_PAGE_EXPIRED", "学习页面授权已过期");
    }
    if (resultGrant && (
      row.page_type !== "dictation_complete" ||
      row.kind !== "dictation" ||
      row.session_status !== "completed" ||
      row.device_status !== "active" ||
      Number(row.bound_student_id) !== scope.studentId
    )) {
      fail(
        409,
        "LEARNING_PAGE_STALE",
        "听写核对页已经失效"
      );
    }
    if (!resultGrant && (
      !ACTIVE_SESSION_STATUSES.has(row.session_status) ||
      row.current_task_id !== row.task_id ||
      !ACTIVE_TASK_STATUSES.has(row.task_status) ||
      row.device_status !== "active" ||
      Number(row.bound_student_id) !== scope.studentId ||
      Number(row.current_hint_level) !== Number(row.hint_level) ||
      Number(row.current_answer_revealed) !== Number(row.answer_revealed) ||
      !pageTypeMatchesCurrent(row, {
        kind: row.kind,
        answer_revealed: row.current_answer_revealed,
        hint_level: row.current_hint_level
      })
    )) {
      fail(
        409,
        "LEARNING_PAGE_STALE",
        "学习任务已经变化，请使用会话返回的新页面"
      );
    }

    const renderModel = parseJson(row.render_payload_json);
    if (!renderModel || typeof renderModel !== "object") {
      fail(
        500,
        "LEARNING_PAGE_PAYLOAD_INVALID",
        "学习页面快照不可用"
      );
    }
    return {
      pageId: row.page_id,
      familyId: Number(row.family_id),
      studentId: Number(row.student_id),
      deviceId: Number(row.device_id),
      sessionId: row.session_id,
      taskId: resultGrant ? null : row.task_id,
      pageType: row.page_type,
      cacheEpoch: Number(row.cache_epoch || 1),
      layoutVersion: row.render_layout_version,
      renderModel,
      payloadDigest: digest(
        `${row.render_layout_version}\n${row.render_payload_json}`
      ),
      expiresAt: row.expires_at
    };
  }

  async function getPage(
    context,
    pageId,
    { ifNoneMatch = "", textScale = "default" } = {}
  ) {
    const normalizedTextScale = normalizeTextScale(textScale);
    if (!normalizedTextScale) {
      fail(
        400,
        "LEARNING_TEXT_SCALE_INVALID",
        "字号只能是 xsmall、small、default、large 或 xlarge"
      );
    }
    const grant = authorizePage(context, pageId);
    const cacheKey =
      `${grant.pageId}:${grant.payloadDigest}:${normalizedTextScale}`;
    let rendered = cache.get(cacheKey);
    let cacheHit = true;
    if (!rendered) {
      cacheHit = false;
      rendered = await renderer(grant.renderModel, {
        textScale: normalizedTextScale
      });
      if (!rendered?.frame || rendered.frame.length !== EINK_FRAME_BYTES) {
        fail(
          500,
          "LEARNING_PAGE_FRAME_INVALID",
          "学习页面帧生成失败"
        );
      }
      rendered = {
        frame: Buffer.from(rendered.frame),
        layoutVersion:
          rendered.layoutVersion || EINK_LEARNING_LAYOUT_VERSION,
        textScale: normalizedTextScale
      };
      cache.set(cacheKey, rendered);
    }
    if (!PAGE_TYPES.has(grant.pageType)) {
      fail(500, "LEARNING_PAGE_TYPE_INVALID", "学习页面类型无效");
    }
    const etag = `"${digest(
      Buffer.concat([
        Buffer.from(
          `${grant.layoutVersion}\n${grant.payloadDigest}\n` +
          `${normalizedTextScale}\n`
        ),
        rendered.frame
      ])
    )}"`;
    return {
      frame: rendered.frame,
      etag,
      layoutVersion: grant.layoutVersion,
      textScale: normalizedTextScale,
      pageType: grant.pageType,
      expiresAt: grant.expiresAt,
      cacheEpoch: grant.cacheEpoch,
      notModified: etagMatches(ifNoneMatch, etag),
      cacheHit
    };
  }

  return {
    issueForSession,
    issueResultForSession,
    authorizePage,
    getPage
  };
}
