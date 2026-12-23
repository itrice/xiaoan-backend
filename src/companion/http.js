import { timingSafeEqual } from "node:crypto";

const MAX_JSON_BYTES = 16 * 1024;
const MEMORY_PATH = /^\/api\/companion\/memories\/([A-Za-z0-9_-]+)$/;

class CompanionHttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "CompanionHttpError";
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw new CompanionHttpError(413, "COMPANION_BODY_TOO_LARGE", "请求体过大");
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("not object");
    }
    return value;
  } catch {
    throw new CompanionHttpError(400, "INVALID_JSON", "请求体必须是 JSON 对象");
  }
}

function header(request, names) {
  for (const name of names) {
    const value = request.headers[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function bearer(request) {
  const value = header(request, ["authorization"]);
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match ? match[1].trim() : "";
}

function sameSecret(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function positiveInteger(value, code, message) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CompanionHttpError(400, code, message);
  }
  return parsed;
}

export function createCompanionHttpHandlers({
  memoryService,
  agentServiceToken = ""
}) {
  if (!memoryService) throw new TypeError("伙伴 HTTP 处理器缺少 memoryService");

  function authorizeAgent(request) {
    if (!String(agentServiceToken || "").trim()) {
      throw new CompanionHttpError(
        503,
        "AGENT_SERVICE_AUTH_UNCONFIGURED",
        "内部伙伴接口尚未配置服务凭据"
      );
    }
    const provided =
      bearer(request) || header(request, ["x-agent-service-token"]);
    if (!sameSecret(provided, agentServiceToken)) {
      throw new CompanionHttpError(
        401,
        "AGENT_SERVICE_UNAUTHORIZED",
        "Agent 服务凭据无效"
      );
    }
    return memoryService.resolveInternalContext({
      familyId: positiveInteger(
        header(request, ["x-xiaoan-family-id", "x-family-id"]),
        "COMPANION_SCOPE_REQUIRED",
        "缺少有效的家庭上下文"
      ),
      studentId: positiveInteger(
        header(request, ["x-xiaoan-child-id", "x-student-id"]),
        "COMPANION_SCOPE_REQUIRED",
        "缺少有效的孩子上下文"
      ),
      devicePublicId: header(request, [
        "x-xiaoan-device-id",
        "x-device-id"
      ])
    });
  }

  async function handleBrowser(request, response, url) {
    if (!url.pathname.startsWith("/api/companion/")) return false;
    if (
      request.method === "GET" &&
      url.pathname === "/api/companion/memories"
    ) {
      sendJson(
        response,
        200,
        memoryService.listMemories(request.tenantContext, {
          status: url.searchParams.get("status"),
          category: url.searchParams.get("category")
        })
      );
      return true;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/companion/memories"
    ) {
      const body = await readJson(request);
      sendJson(
        response,
        201,
        memoryService.createMemory(request.tenantContext, body)
      );
      return true;
    }
    const match = MEMORY_PATH.exec(url.pathname);
    if (match && request.method === "PATCH") {
      const body = await readJson(request);
      sendJson(
        response,
        200,
        memoryService.updateMemory(request.tenantContext, match[1], body)
      );
      return true;
    }
    if (match && request.method === "DELETE") {
      sendJson(
        response,
        200,
        memoryService.deleteMemory(request.tenantContext, match[1])
      );
      return true;
    }
    throw new CompanionHttpError(
      404,
      "COMPANION_ROUTE_NOT_FOUND",
      "伙伴接口不存在或请求方法不支持"
    );
  }

  async function handleInternal(request, response, url) {
    if (!url.pathname.startsWith("/internal/v1/companion/")) return false;
    const context = authorizeAgent(request);
    if (
      request.method === "POST" &&
      url.pathname === "/internal/v1/companion/memories/retrieve"
    ) {
      const body = await readJson(request);
      sendJson(
        response,
        200,
        { memories: memoryService.retrieveForAgent(context, body) }
      );
      return true;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/internal/v1/companion/memories/propose"
    ) {
      const body = await readJson(request);
      sendJson(
        response,
        201,
        memoryService.proposeFromAgent(context, body)
      );
      return true;
    }
    throw new CompanionHttpError(
      404,
      "COMPANION_ROUTE_NOT_FOUND",
      "伙伴内部接口不存在或请求方法不支持"
    );
  }

  function handleError(response, error) {
    const status = Number(error?.status) || 500;
    const code =
      error?.code ||
      (status === 500 ? "COMPANION_INTERNAL_ERROR" : "COMPANION_REQUEST_FAILED");
    sendJson(response, status, {
      error: status === 500 ? "伙伴记忆服务暂时不可用" : error.message,
      code
    });
  }

  return { handleBrowser, handleInternal, handleError };
}
