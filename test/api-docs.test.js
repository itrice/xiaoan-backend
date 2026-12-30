import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { projectRoot, startServer, stopServer } from "./helpers/http-fixture.js";

const DOCUMENTED_PATHS = [
  "/api/health",
  "/api/auth/setup",
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/family",
  "/api/family/students",
  "/api/family/current-student",
  "/api/family/students/{id}/subject-books",
  "/api/family/students/{id}",
  "/api/family/students/{id}/archive",
  "/api/family/audit",
  "/api/family/devices",
  "/api/family/devices/pairing-codes",
  "/api/family/devices/{id}",
  "/api/family/devices/{id}/revoke",
  "/api/devices/pair",
  "/api/devices/me",
  "/api/devices/heartbeat",
  "/api/devices/pairing-claims",
  "/api/devices/pairing-claims/{claimId}",
  "/api/devices/pairing-claims/{claimId}/approve",
  "/api/devices/pairing-claims/{claimId}/claim",
  "/api/devices/pairing-claims/{claimId}/page",
  "/api/admin/login",
  "/api/admin/logout",
  "/api/admin/invite-codes",
  "/api/admin/invite-codes/{id}/revoke",
  "/api/admin/families",
  "/api/admin/families/{id}",
  "/api/admin/families/{id}/status",
  "/api/admin/families/{id}/quota",
  "/api/admin/devices/{id}/revoke",
  "/api/admin/feature-flags",
  "/api/admin/feature-flags/{key}",
  "/api/admin/audit",
  "/api/admin/question-bank",
  "/api/admin/question-bank/{id}/versions",
  "/api/admin/question-bank/{id}/publish",
  "/api/admin/question-bank/{id}/retire",
  "/api/learning/v2/sessions",
  "/api/learning/v2/sessions/{sessionId}",
  "/api/learning/v2/sessions/{sessionId}/tasks/{taskId}/assets/{assetRef}",
  "/api/learning/v2/sessions/{sessionId}/events",
  "/api/learning/v2/record-sessions",
  "/api/learning/v2/record-sessions/{sessionId}",
  "/api/learning/v2/record-sessions/{sessionId}/verification",
  "/api/learning/v2/audio/{audioId}",
  "/api/learning/v2/progress",
  "/api/learning/v2/reports/weekly",
  "/api/learning/v2/reports/history",
  "/api/learning/v2/reports/history/{reportType}/{periodKey}",
  "/api/parent/children/{child_id}/daily-learning",
  "/api/parent/children/{child_id}/daily-learning/records/{record_id}",
  "/api/parent/children/{child_id}/daily-learning/assets/{asset_ref}",
  "/api/parent/learning-records",
  "/api/parent/learning-records/{sessionId}",
  "/api/tools",
  "/api/ai/status",
  "/api/ai/test",
  "/api/bootstrap",
  "/api/openapi.json",
  "/api/docs",
  "/api/curriculum",
  "/api/curriculum/unmapped",
  "/api/curriculum/switch/preview",
  "/api/curriculum/switch/execute",
  "/api/curriculum/switches",
  "/api/curriculum/mistakes/{mistakeId}/resolve",
  "/api/attachments",
  "/api/attachments/{id}",
  "/api/attachments/{id}/extract",
  "/api/attachments/{id}/ocr-boxes",
  "/api/attachments/{id}/ocr-boxes/confirm",
  "/api/attachments/{id}/crop",
  "/api/dashboard",
  "/api/home/summary",
  "/api/eink/queue",
  "/api/eink/dashboard",
  "/api/eink/bundle",
  "/api/eink/page",
  "/api/eink/preview",
  "/api/eink/audio",
  "/api/eink/vocab/page",
  "/api/eink/vocab/preview",
  "/api/operations/metrics",
  "/api/learning-data",
  "/api/feedback/daily",
  "/api/feedback/weekly",
  "/api/feedback/calendar",
  "/api/feedback/day",
  "/api/knowledge-points",
  "/api/knowledge-base",
  "/api/knowledge-base/search",
  "/api/knowledge-base/{cardId}",
  "/api/mistakes",
  "/api/diagnose",
  "/api/review/next",
  "/api/review/queue",
  "/api/vocab/items",
  "/api/vocab/items/{id}",
  "/api/vocab/catalog",
  "/api/vocab/textbooks",
  "/api/vocab/textbooks/{id}",
  "/api/vocab/textbooks/{id}/import",
  "/api/vocab/textbooks/{id}/audio-summary",
  "/api/vocab/textbooks/{id}/audio-jobs",
  "/api/vocab/textbooks/{id}/audio-jobs/{jobId}",
  "/api/vocab/audio",
  "/api/vocab/occurrences",
  "/api/vocab/occurrences/{id}",
  "/api/vocab/review/today",
  "/api/vocab/reviews",
  "/api/vocab/settings",
  "/api/vocab/training-plan",
  "/api/vocab/dictation",
  "/api/demo",
  "/api/mistakes/{id}",
  "/api/mistakes/{id}/evidence",
  "/api/mistakes/{id}/edit-session",
  "/api/mistakes/{id}/edit",
  "/api/mistakes/{id}/update",
  "/api/mistakes/{id}/attempts",
  "/api/review/{id}",
  "/api/review/{id}/hints",
  "/api/review/{id}/follow-up",
  "/api/questions",
  "/api/question-bank",
  "/api/question-bank/{id}",
  "/api/questions/{id}",
  "/api/questions/{id}/tags",
  "/api/question-tags",
  "/api/question-groups",
  "/api/question-groups/{id}",
  "/api/question-groups/{id}/items",
  "/api/question-groups/{id}/items/{questionId}",
  "/api/questions/scans",
  "/api/questions/scans/{id}",
  "/api/questions/scans/{id}/cancel",
  "/api/questions/scans/{id}/selection",
  "/api/questions/scans/{id}/analyze",
  "/api/questions/scans/{id}/import",
  "/api/questions/scans/{id}/candidates/{candidateId}",
  "/api/questions/scans/{id}/candidates",
  "/api/questions/scans/{id}/candidates/{candidateId}/confirm",
  "/api/questions/scans/{id}/candidates/{candidateId}/exclude",
  "/api/questions/scans/{id}/candidates/{candidateId}/restore",
  "/api/questions/scans/{id}/candidates/{candidateId}/split",
  "/api/questions/scans/{id}/candidates/{candidateId}/merge",
  "/api/questions/scans/{id}/candidates/{candidateId}/image"
];


function collectOperations(document) {
  const operations = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      operations.push({ path, method, operation });
    }
  }
  return operations;
}

function collectRefs(value, refs = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, refs);
    return refs;
  }
  if (!value || typeof value !== "object") return refs;
  if (typeof value.$ref === "string") refs.push(value.$ref);
  for (const child of Object.values(value)) collectRefs(child, refs);
  return refs;
}

function pathParameters(template) {
  return [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
}

function normalizeRoutePath(pathname) {
  return pathname.replace(/\/+$/, "").replace(/\{[^}]+\}/g, "{param}");
}

function collectServerRoutePaths(source) {
  const routes = new Set();
  for (const match of source.matchAll(
    /(?:url\.)?pathname\s*===\s*"(\/api\/[^"]+)"/g
  )) {
    routes.add(normalizeRoutePath(match[1]));
  }
  for (const match of source.matchAll(
    /url\.pathname\.match\(\s*\/\^([^\n]+?)\$\/?\s*\)/g
  )) {
    const unescaped = match[1]
      .replace(/\\\//g, "/")
      .replace(/\$/g, "");
    const alternatives = /\(([a-z]+(?:\|[a-z]+)+)\)/.exec(unescaped);
    if (alternatives) {
      const base = unescaped
        .replace(alternatives[0], "{ACTION}")
        .replace(/\((?:\?:)?[^)]*\)/g, "{param}");
      for (const action of alternatives[1].split("|")) {
        routes.add(normalizeRoutePath(base.replace("{ACTION}", action)));
      }
      continue;
    }
    const converted = unescaped.replace(/\((?:\?:)?[^)]*\)/g, "{param}");
    routes.add(normalizeRoutePath(converted));
  }
  return routes;
}

test(
  "OpenAPI 契约和交互式 API 文档可离线使用",
  { timeout: 30_000 },
  async () => {
    const { child, directory, baseUrl } = await startServer({
      prefix: "math-coach-api-docs-"
    });

    try {
      const response = await fetch(`${baseUrl}/api/openapi.json`);
      assert.equal(response.status, 200);
      assert.match(
        response.headers.get("content-type") || "",
        /application\/json/
      );
      assert.equal(response.headers.get("content-encoding"), null);
      assert.equal(response.headers.get("cache-control"), "no-store");

      const document = await response.json();
      assert.equal(document.openapi, "3.1.0");
      assert.equal(document.servers[0].url, baseUrl);
      assert.equal(document["x-authentication"], "none");
      assert.equal(document["x-idempotency-header"], "Idempotency-Key");

      const tags = new Set(document.tags.map((tag) => tag.name));
      for (const expected of DOCUMENTED_PATHS) {
        assert.ok(document.paths[expected], `缺少接口：${expected}`);
      }
      assert.equal(Object.keys(document.paths).length, DOCUMENTED_PATHS.length);

      const operations = collectOperations(document);
      assert.equal(operations.length, 170);
      const operationIds = operations.map(
        ({ operation }) => operation.operationId
      );
      assert.equal(new Set(operationIds).size, operationIds.length);

      for (const { path: route, method, operation } of operations) {
        assert.ok(operation.summary, `${method} ${route} 缺少 summary`);
        assert.ok(operation.operationId, `${method} ${route} 缺少 operationId`);
        assert.ok(
          operation.tags?.length && tags.has(operation.tags[0]),
          `${method} ${route} 使用了未声明的 tag`
        );
        assert.ok(
          Object.keys(operation.responses || {}).length,
          `${method} ${route} 缺少 responses`
        );

        const declaredPathParameters = new Set(
          (operation.parameters || [])
            .filter((parameter) => parameter.in === "path")
            .map((parameter) => parameter.name)
        );
        for (const parameter of pathParameters(route)) {
          assert.ok(
            declaredPathParameters.has(parameter),
            `${method} ${route} 未声明路径参数 ${parameter}`
          );
        }
      }

      const refs = collectRefs(document);
      for (const ref of refs) {
        assert.match(ref, /^#\/components\/schemas\/[\w-]+$/);
        const name = ref.split("/").pop();
        assert.ok(
          document.components.schemas[name],
          `引用不存在：${ref}`
        );
      }

      assert.equal(
        document.paths["/api/learning-data"].delete["x-dangerous"],
        true
      );
      assert.equal(
        document.paths["/api/review/queue"].get.parameters.find(
          (parameter) => parameter.name === "limit"
        ).schema.maximum,
        20
      );
      assert.equal(
        document.paths["/api/attachments"].post.requestBody.required,
        true
      );
      assert.equal(
        document.paths["/api/eink/bundle"].get.parameters[0].schema.maximum,
        20
      );
      assert.deepEqual(
        document.paths["/api/eink/vocab/page"].get.parameters.find(
          (parameter) => parameter.name === "view"
        ).schema.enum,
        ["question", "answer"]
      );
      assert.equal(
        document.paths["/api/feedback/calendar"].get.parameters[0].schema
          .pattern,
        "^\\d{4}-\\d{2}$"
      );
      assert.equal(
        document.paths["/api/feedback/day"].get.parameters[0].schema.format,
        "date"
      );
      assert.equal(
        document.paths["/api/questions"].get.parameters.find(
          (parameter) => parameter.name === "tag"
        ).schema.maxLength,
        20
      );
      assert.equal(
        document.components.schemas.SetQuestionTagsInput.properties.tags
          .maxItems,
        10
      );
      assert.equal(
        document.components.schemas.ImportQuestionScanInput.properties.tags
          .maxItems,
        5
      );
      assert.deepEqual(
        document.paths["/api/learning/v2/sessions/{sessionId}/events"].post
          .requestBody.content["application/json"].schema.properties.kind.enum,
        [
          "request_hint",
          "reveal_answer",
          "submit_answer",
          "submit_manual_check",
          "request_audio_replay",
          "pause",
          "resume",
          "next_item",
          "previous_item",
          "complete_session",
          "end_session"
        ]
      );
      const dailyPath =
        "/api/parent/children/{child_id}/daily-learning";
      const dailyOperation = document.paths[dailyPath].get;
      assert.deepEqual(Object.keys(document.paths[dailyPath]), ["get"]);
      assert.match(dailyOperation.description, /只读/);
      assert.match(dailyOperation.description, /summary.*整.*日期/);
      assert.match(dailyOperation.description, /private, no-store/);
      assert.equal(
        dailyOperation.parameters.find(
          (parameter) => parameter.name === "date"
        ).schema.format,
        "date"
      );
      assert.deepEqual(
        dailyOperation.parameters.find(
          (parameter) => parameter.name === "subject"
        ).schema.enum,
        ["english", "chinese", "math"]
      );
      assert.equal(
        dailyOperation.parameters.find(
          (parameter) => parameter.name === "limit"
        ).schema.maximum,
        100
      );
      assert.equal(
        dailyOperation.responses[200].headers["Cache-Control"].schema.enum[0],
        "private, no-store"
      );
      assert.deepEqual(
        Object.keys(
          document.paths[
            "/api/parent/children/{child_id}/daily-learning/assets/{asset_ref}"
          ]
        ),
        ["get"]
      );
      assert.deepEqual(
        Object.keys(
          document.paths[
            "/api/parent/children/{child_id}/daily-learning/records/{record_id}"
          ]
        ),
        ["get"]
      );
      for (const parentRecordsPath of [
        "/api/parent/learning-records",
        "/api/parent/learning-records/{sessionId}"
      ]) {
        assert.deepEqual(
          Object.keys(document.paths[parentRecordsPath]),
          ["get"]
        );
        const operation = document.paths[parentRecordsPath].get;
        assert.match(operation.description, /只读/);
        assert.match(operation.description, /private, no-store/);
        assert.equal(
          operation.responses[200].headers["Cache-Control"].schema.enum[0],
          "private, no-store"
        );
      }
      assert.match(
        document.paths["/api/learning/v2/record-sessions/{sessionId}/verification"]
          .post.description,
        /unchecked.*不写证据.*不消费复习实例/
      );
      for (const legacyPath of [
        "/api/learning/v2/reports/history",
        "/api/learning/v2/reports/history/{reportType}/{periodKey}"
      ]) {
        assert.deepEqual(
          Object.keys(document.paths[legacyPath]),
          ["get"]
        );
        const operation = document.paths[legacyPath].get;
        assert.match(operation.description, /只读/);
        assert.match(operation.description, /report_snapshots|快照/);
        assert.match(operation.description, /private, no-store/);
        assert.equal(
          operation.responses[200].headers["Cache-Control"].schema.enum[0],
          "private, no-store"
        );
      }

      const calendarResponse = await fetch(
        `${baseUrl}/api/feedback/calendar?month=2026-11`
      );
      assert.equal(calendarResponse.status, 200);
      const calendar = await calendarResponse.json();
      assert.equal(calendar.month, "2026-11");
      assert.match(calendar.today, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Array.isArray(calendar.days) && calendar.days.length > 0);
      assert.deepEqual(Object.keys(calendar.summary).sort(), [
        "checkInDays",
        "completedCount",
        "correctCount"
      ]);

      const dayResponse = await fetch(
        `${baseUrl}/api/feedback/day?date=2026-11-15`
      );
      assert.equal(dayResponse.status, 200);
      const day = await dayResponse.json();
      assert.equal(day.date, "2026-11-15");
      assert.ok(Array.isArray(day.items));
      assert.deepEqual(Object.keys(day.summary).sort(), [
        "attemptCount",
        "completedCount",
        "correctCount",
        "needsCorrectionCount"
      ]);

      for (const invalidPath of [
        "/api/feedback/calendar?month=2026-13",
        "/api/feedback/day?date=2026-02-30"
      ]) {
        const invalid = await fetch(`${baseUrl}${invalidPath}`);
        assert.equal(invalid.status, 400, `${invalidPath} 应返回 400`);
      }

      for (const trailingPath of [
        "/api/health/",
        "/api/mistakes/?subject=math",
        "/api/feedback/daily/",
        "/api/feedback/weekly/",
        "/api/feedback/calendar/?month=2026-11",
        "/api/feedback/day/?date=2026-11-15",
        "/api/review/queue/?subject=math&limit=1"
      ]) {
        const normalized = await fetch(`${baseUrl}${trailingPath}`);
        assert.equal(normalized.status, 200, `${trailingPath} 应正常工作`);
      }

      const normalizedPost = await fetch(`${baseUrl}/api/diagnose/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      assert.equal(normalizedPost.status, 400);
      assert.notEqual(normalizedPost.status, 404);

      for (const [aliasPath, canonicalPath] of [
        ["/api", "/api/docs"],
        ["/api/", "/api/docs"],
        ["/api-docs", "/api/docs"],
        ["/api-docs/", "/api/docs"],
        ["/docs", "/api/docs"],
        ["/docs/", "/api/docs"],
        ["/openapi.json", "/api/openapi.json"],
        ["/openapi.json/", "/api/openapi.json"]
      ]) {
        const redirected = await fetch(`${baseUrl}${aliasPath}`, {
          redirect: "manual"
        });
        assert.equal(redirected.status, 308, `${aliasPath} 应重定向`);
        assert.equal(redirected.headers.get("location"), canonicalPath);
      }

      const forwarded = await fetch(`${baseUrl}/api/openapi.json`, {
        headers: {
          "x-forwarded-proto": "https",
          "x-forwarded-host": "api.example.com"
        }
      });
      const forwardedDocument = await forwarded.json();
      assert.equal(
        forwardedDocument.servers[0].url,
        "https://api.example.com"
      );

      for (const docsPath of ["/api/docs", "/api/docs/"]) {
        const docs = await fetch(`${baseUrl}${docsPath}`);
        assert.equal(docs.status, 200);
        assert.match(docs.headers.get("content-type") || "", /text\/html/);
        assert.match(
          docs.headers.get("content-security-policy") || "",
          /default-src 'self'/
        );
        assert.equal(docs.headers.get("x-content-type-options"), "nosniff");
        const html = await docs.text();
        assert.match(html, /\/api-docs\.js/);
        assert.match(html, /\/api\/openapi\.json/);
        assert.doesNotMatch(html, /<script(?![^>]*src=)[^>]*>/i);
        assert.doesNotMatch(html, /<style[\s>]/i);
        assert.match(html, /rel="icon" href="\/assets\/brand\/ziyu-mark\.svg"/);
      }

      const css = await fetch(`${baseUrl}/api-docs.css`);
      assert.equal(css.status, 200);
      assert.match(css.headers.get("content-type") || "", /text\/css/);
      const cssText = await css.text();
      assert.match(cssText, /\.method-get/);
      assert.match(cssText, /@media \(max-width: 720px\)/);
      assert.match(cssText, /\.copy-buffer/);
      assert.match(cssText, /\.pill-danger/);

      const script = await fetch(`${baseUrl}/api-docs.js`);
      assert.equal(script.status, 200);
      assert.match(
        script.headers.get("content-type") || "",
        /text\/javascript/
      );
      const scriptText = await script.text();
      assert.match(scriptText, /fetch\("\/api\/openapi\.json"/);
      assert.match(scriptText, /crypto\.getRandomValues/);
      assert.doesNotMatch(scriptText, /crypto\.randomUUID/);
      assert.match(scriptText, /copyText/);
      assert.doesNotMatch(scriptText, /\.style\s*=|style\s*=/);
    } finally {
      await stopServer(child);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);

test("OpenAPI 生成器可独立构建且包含第三方接入说明", async () => {
  const { buildOpenApiDocument, TAGS } = await import("../src/openapi.js");
  const document = buildOpenApiDocument({ baseUrl: "https://example.test" });

  assert.equal(document.info.title, "子鱼学习AI 学习数据 API");
  assert.match(document.info.description, /第三方/);
  assert.match(document.info.description, /Idempotency-Key/);
  assert.match(document.info.description, /未内置账号体系|无内置鉴权|鉴权/);
  assert.match(document.info.description, /尾斜杠/);
  assert.equal(document.info.version, "0.40.0");
  assert.deepEqual(
    document.components.schemas.Attachment.properties.assetRole.enum,
    ["content", "ocr_evidence"]
  );
  assert.equal(
    document.components.schemas.Attachment.required.includes("assetRole"),
    true
  );
  assert.equal(
    document.components.schemas.Attachment.example.assetRole,
    "content"
  );
  assert.match(
    document.components.schemas.Question.properties.attachments.description,
    /只包含 assetRole=content/
  );
  assert.equal(
    document.components.schemas.Question.properties.ocrEvidence.items.$ref,
    "#/components/schemas/Attachment"
  );
  assert.equal(
    Object.hasOwn(
      document.components.schemas.Question.properties.imageDerivations.items
        .properties,
      "storageKey"
    ),
    false
  );
  assert.match(
    document.paths["/api/attachments"].post.description,
    /assetRole=content/
  );
  assert.notEqual(
    document.paths["/api/attachments/{id}/crop"].post.responses[409],
    undefined
  );
  assert.notEqual(
    document.paths["/api/attachments/{id}/crop"].delete.responses[409],
    undefined
  );
  assert.equal(
    document.components.schemas.VocabSettings.properties
      .englishAutoWaitSeconds.minimum,
    3
  );
  assert.equal(
    document.components.schemas.VocabSettings.properties
      .englishAutoWaitSeconds.maximum,
    60
  );
  assert.equal(
    document.components.schemas.VocabSettings.properties
      .chineseAutoWaitSeconds.minimum,
    3
  );
  assert.equal(
    document.components.schemas.VocabSettings.properties
      .chineseAutoWaitSeconds.maximum,
    60
  );
  assert.deepEqual(
    document.components.schemas.QuestionScanCandidate.properties.parts.items.$ref,
    "#/components/schemas/QuestionScanPart"
  );
  for (const schemaName of [
    "QuestionScanPart",
    "QuestionScanPartInput",
    "MistakePart",
    "MistakePartInput"
  ]) {
    const layoutSchema = JSON.stringify(
      document.components.schemas[schemaName].properties.calculationLayout
    );
    assert.match(layoutSchema, /horizontal/);
    assert.match(layoutSchema, /vertical/);
    assert.match(layoutSchema, /stepwise/);
  }
  assert.equal(
    Object.hasOwn(
      document.components.schemas.ExtractAttachmentInput.properties,
      "consent"
    ),
    false
  );
  assert.deepEqual(
    document.components.schemas.CreateQuestionScanInput.required,
    ["subject", "attachmentIds"]
  );
  assert.equal(
    document.paths["/api/questions/scans"].post.parameters.find(
      (parameter) => parameter.name === "Idempotency-Key"
    ).required,
    true
  );
  assert.equal(
    document.paths["/api/questions/scans"].post.responses[202] !== undefined,
    true
  );
  assert.equal(
    document.paths["/api/questions/scans/{id}/analyze"].post.responses[202] !==
      undefined,
    true
  );
  assert.equal(document.servers[0].url, "https://example.test");
  assert.deepEqual(
    TAGS.map((tag) => tag.name),
    [
      "系统",
      "教材",
      "附件",
      "错题",
      "题库",
      "复习",
      "知识库",
      "反馈",
      "墨水屏",
      "运维",
      "字词",
      "学习",
      "家庭",
      "后台"
    ]
  );
  assert.equal(
    Object.keys(document.paths).length,
    DOCUMENTED_PATHS.length
  );
  assert.equal(
    collectOperations(document).length,
    170
  );
});

test("OpenAPI paths 与服务端已注册 API 路由双向覆盖", async () => {
  const { buildOpenApiDocument } = await import("../src/openapi.js");
  const serverSource = fs.readFileSync(
    path.join(projectRoot, "src/server.js"),
    "utf8"
  );
  const registered = collectServerRoutePaths(serverSource);
  for (const route of [
    "/api/learning/v2/sessions",
    "/api/learning/v2/sessions/{param}",
    "/api/learning/v2/sessions/{param}/tasks/{param}/assets/{param}",
    "/api/learning/v2/sessions/{param}/events",
    "/api/learning/v2/record-sessions",
    "/api/learning/v2/record-sessions/{param}",
    "/api/learning/v2/record-sessions/{param}/verification",
    "/api/learning/v2/audio/{param}",
    "/api/learning/v2/progress",
    "/api/learning/v2/reports/weekly",
    "/api/learning/v2/reports/history",
    "/api/learning/v2/reports/history/{param}/{param}",
    "/api/parent/children/{param}/daily-learning",
    "/api/parent/children/{param}/daily-learning/records/{param}",
    "/api/parent/children/{param}/daily-learning/assets/{param}",
    "/api/parent/learning-records",
    "/api/parent/learning-records/{param}"
  ]) {
    registered.add(route);
  }
  const documented = new Set(
    Object.keys(buildOpenApiDocument().paths).map(normalizeRoutePath)
  );

  assert.deepEqual(
    [...registered].filter((route) => !documented.has(route)).sort(),
    [],
    "存在已注册但未写入 OpenAPI paths 的路由"
  );
  assert.deepEqual(
    [...documented].filter((route) => !registered.has(route)).sort(),
    [],
    "OpenAPI paths 中存在服务端未注册的路由"
  );
});
