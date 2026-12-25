import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { LearningRepository } from "../src/database.js";
import { AttachmentStore } from "../src/attachments.js";
import {
  CANDIDATE_FAILURE_CODES,
  getCandidateFailureDefinition
} from "../src/question-bank/failures.js";
import {
  InternalOcrClient,
  OcrTextQuestionScanner
} from "../src/question-bank/scanner.js";
import {
  createQuestionScan,
  importQuestionScan
} from "../src/question-bank/scan-service.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function withTemporaryDirectory(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "question-intake-agent-")
  );
  let result;
  try {
    result = callback(directory);
    if (result && typeof result.then === "function") {
      return result.finally(() => {
        try {
          fs.rmSync(directory, {
            recursive: true,
            force: true,
            maxRetries: 20,
            retryDelay: 100
          });
        } catch {
          // Windows may release SQLite handles after the test process exits.
        }
      });
    }
    return result;
  } finally {
    if (!result || typeof result.then !== "function") {
      try {
        fs.rmSync(directory, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 100
        });
      } catch {
        // Windows may release SQLite handles after the test process exits.
      }
    }
  }
}

async function createImageAttachment(directory) {
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  const store = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  const buffer = await sharp({
    create: {
      width: 120,
      height: 100,
      channels: 3,
      background: { r: 245, g: 245, b: 245 }
    }
  })
    .png()
    .toBuffer();
  const saved = store.save(buffer, {
    declaredMime: "image/png",
    originalName: "intake.png",
    kind: "question"
  });
  const attachment = repository.insertAttachment(saved);
  return { repository, store, attachment };
}

function createPendingScan(repository, attachmentId) {
  return repository.createQuestionScanTask({
    subject: "math",
    attachmentIds: [attachmentId],
    scanner: {
      provider: "fixture",
      model: "fixture",
      promptVersion: "fixture-v1"
    },
    ocr: {
      provider: "internal-ocr",
      model: "rapidocr",
      version: "PP-OCRv6-small",
      runId: "ocr-run-fixture",
      blocks: []
    },
    candidates: [
      {
        text: "1. 计算长方形面积",
        questionType: "short_answer",
        suggestedAnswer: "12",
        completenessStatus: "complete",
        analysisRawJson: "{\"candidate\":1}",
        analysisVersion: "fixture-v1",
        promptVersion: "fixture-v1",
        ocrRunId: "ocr-run-fixture",
        pageNo: 1,
        region: { x: 0, y: 0, width: 1, height: 0.5 }
      },
      {
        text: "2. 缺少标准答案的候选题",
        questionType: "short_answer",
        completenessStatus: "incomplete",
        answerPending: true,
        region: { x: 0, y: 0.5, width: 1, height: 0.5 }
      }
    ]
  });
}

async function api(baseUrl, pathname, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return {
    status: response.status,
    body: await response.json()
  };
}

test("v25 迁移创建异步状态、失败项、追溯与导入批次结构", () => {
  const repository = new LearningRepository(":memory:");
  try {
  assert.equal(repository.getSchemaVersion(), 47);
    const taskColumns = new Set(
      repository.db
        .prepare("PRAGMA table_info(question_scan_tasks)")
        .all()
        .map((row) => row.name)
    );
    for (const column of [
      "ocr_run_id",
      "ocr_service_version",
      "progress_json",
      "stage",
      "error_code",
      "idempotency_key",
      "request_fingerprint",
      "started_at",
      "completed_at"
    ]) {
      assert.ok(taskColumns.has(column));
    }
    const candidateColumns = new Set(
      repository.db
        .prepare("PRAGMA table_info(question_scan_candidates)")
        .all()
        .map((row) => row.name)
    );
    for (const column of [
      "analysis_status",
      "review_status",
      "version",
      "analysis_raw_json",
      "analysis_version",
      "prompt_version",
      "ocr_run_id",
      "page_no",
      "reviewed_by",
      "reviewed_at",
      "imported_at",
      "import_batch_id"
    ]) {
      assert.ok(candidateColumns.has(column));
    }
    for (const table of [
      "candidate_failures",
      "question_source_regions",
      "question_scan_import_batches",
      "question_scan_import_items"
    ]) {
      assert.ok(
        repository.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
          )
          .get(table)
      );
    }
  } finally {
    repository.close();
  }
});

test("失败码注册表覆盖首期 P0 码并包含恢复语义", () => {
  for (const code of [
    "UNGROUNDED_TEXT",
    "UNVERIFIED_VISION_TEXT",
    "HANDWRITING_UNCERTAIN",
    "HANDWRITING_UNRECOGNIZED",
    "STUDENT_ANSWER_UNMAPPED",
    "LOW_OCR_CONFIDENCE",
    "QUESTION_BOUNDARY_UNCERTAIN",
    "MISSING_QUESTION",
    "NO_ANSWER_REQUIRED",
    "ANSWER_MISSING",
    "MISSING_PART",
    "INVALID_REGION",
    "FORMULA_UNRECOGNIZED",
    "FIGURE_PRESENT",
    "FIGURE_MISSING",
    "MULTI_QUESTION_REGION",
    "PAGE_BREAK_CONTINUATION",
    "ANALYSIS_STALE",
    "OCR_UNAVAILABLE",
    "LLM_UNAVAILABLE",
    "VLM_TIMEOUT",
    "TAGS_INVALID"
  ]) {
    assert.ok(CANDIDATE_FAILURE_CODES.includes(code), code);
    const definition = getCandidateFailureDefinition(code);
    assert.ok(["blocker", "warning"].includes(definition.severity));
    assert.equal(typeof definition.retryable, "boolean");
    assert.ok(definition.targetType);
    assert.ok(definition.resolution);
    assert.ok(definition.message);
  }
});

test("内部 OCR 契约保留书写类型、segments、页码与 null 置信度", async () => {
  const client = new InternalOcrClient({
    baseUrl: "https://ocr.example",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          engine: "rapidocr",
          modelVersion: "PP-OCRv6-small",
          runId: "run-42",
          width: 100,
          height: 80,
          blocks: [
            {
              pageNo: 1,
              order: 1,
              text: "题干12",
              bbox: [10, 10, 80, 30],
              confidence: null,
              writingType: "mixed",
              writingTypeConfidence: 0.73,
              segments: [
                {
                  text: "题干",
                  bbox: [10, 10, 50, 30],
                  confidence: 0.95,
                  writingType: "printed",
                  writingTypeConfidence: 0.98
                },
                {
                  text: "12",
                  bbox: [50, 10, 80, 30],
                  confidence: null,
                  writingType: "handwritten",
                  writingTypeConfidence: 0.72
                }
              ]
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-OCR-Run-Id": "header-run"
          }
        }
      )
  });
  const result = await client.recognize({
    buffer: Buffer.from("fixture"),
    mimeType: "image/jpeg"
  });
  assert.equal(result.runId, "run-42");
  assert.equal(result.blocks[0].confidence, null);
  assert.equal(result.blocks[0].writingType, "mixed");
  assert.equal(result.blocks[0].writingTypeConfidence, 0.73);
  assert.equal(result.blocks[0].pageNo, 1);
  assert.equal(result.blocks[0].segments.length, 2);
  assert.equal(result.blocks[0].segments[1].writingType, "handwritten");
  assert.equal(result.blocks[0].segments[1].confidence, null);
});

test("抽取字段由 blockId 与字符区间重建，缺失证据拒绝", async () => {
  const blocks = [
    {
      order: 1,
      text: "求长方形面积",
      bbox: [0, 0, 500, 100],
      confidence: 0.95
    }
  ];
  const makeScanner = (candidate) =>
    new OcrTextQuestionScanner({
      ocrClient: new InternalOcrClient({
        baseUrl: "https://ocr.example",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              engine: "rapidocr",
              modelVersion: "PP-OCRv6-small",
              width: 500,
              height: 100,
              blocks
            }),
            { status: 200 }
          )
      }),
      llmGateway: {
        model: "fixture",
        isConfigured: () => true,
        chat: async () => ({
          provider: "fixture",
          model: "fixture",
          message: {
            content: JSON.stringify({ candidates: [candidate] })
          }
        })
      }
    });
  const image = await sharp({
    create: {
      width: 500,
      height: 100,
      channels: 3,
      background: { r: 250, g: 250, b: 250 }
    }
  })
    .png()
    .toBuffer();
  const grounded = await makeScanner({
    evidence: [
      {
        field: "text",
        blockId: "i1b1",
        start: 0,
        end: 6
      },
      {
        field: "parts[0].prompt",
        blockId: "i1b1",
        start: 0,
        end: 6
      }
    ],
    text: "求长方形面积",
    questionType: "short_answer",
    completeness: "complete",
    parts: [
      {
        prompt: "求长方形面积",
        suggestedAnswer: "12",
        answerType: "number"
      }
    ]
  }).scan({
    subject: "math",
    images: [{ mimeType: "image/png", buffer: image }]
  });
  assert.equal(grounded.candidates[0].text, "求长方形面积");
  assert.equal(grounded.candidates[0].fieldEvidence.text[0].blockId, "i1b1");
  assert.equal(grounded.candidates[0].fieldOrigins.text, "ocr");
  assert.equal(
    grounded.candidates[0].parts[0].origin,
    "printed"
  );
  assert.equal(
    grounded.candidates[0].parts[0].answerReviewStatus,
    "pending"
  );
  assert.equal(
    grounded.candidates[0].parts[0].suggestedAnswerOrigin,
    "model"
  );

  await assert.rejects(
    () =>
      makeScanner({
        text: "求长方形面积",
        questionType: "short_answer",
        completeness: "complete",
        parts: [
          {
            prompt: "求长方形面积",
            suggestedAnswer: "12"
          }
        ]
      }).scan({
        subject: "math",
        images: [{ mimeType: "image/png", buffer: image }]
      }),
    (error) =>
      error.code === "UNGROUNDED_TEXT" &&
      error.details.field === "text"
  );
});

test("确认、版本、编辑重置与非数学前置拒绝遵循状态机", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, store, attachment } =
      await createImageAttachment(directory);
    try {
      const scan = createPendingScan(repository, attachment.id);
      const first = scan.candidates[0];
      assert.equal(first.analysisStatus, "succeeded");
      assert.equal(first.reviewStatus, "pending");
      assert.equal(first.version, 1);

      assert.throws(
        () =>
          repository.updateQuestionScanCandidate(scan.id, first.id, {
            expectedVersion: first.version,
            reviewStatus: "confirmed"
          }),
        (error) => error.code === "REVIEW_STATUS_IMMUTABLE"
      );
      assert.throws(
        () =>
          repository.updateQuestionScanCandidate(scan.id, first.id, {
            expectedVersion: 99,
            text: "版本冲突"
          }),
        (error) => error.code === "SCAN_CANDIDATE_VERSION_CONFLICT"
      );

      const confirmed = repository.confirmQuestionScanCandidate(
        scan.id,
        first.id,
        { expectedVersion: 1, reviewedBy: "product-owner" }
      );
      assert.equal(confirmed.candidates[0].reviewStatus, "confirmed");
      assert.equal(confirmed.candidates[0].reviewedBy, "product-owner");
      assert.equal(confirmed.candidates[0].version, 2);

      const edited = repository.updateQuestionScanCandidate(
        scan.id,
        first.id,
        {
          expectedVersion: 2,
          text: "1. 用户修改后的长方形面积题"
        }
      );
      assert.equal(edited.candidates[0].reviewStatus, "pending");
      assert.equal(edited.candidates[0].version, 3);

      assert.throws(
        () =>
          repository.confirmQuestionScanCandidate(
            scan.id,
            scan.candidates[1].id,
            { expectedVersion: scan.candidates[1].version }
          ),
        (error) => error.code === "CANDIDATE_HAS_BLOCKERS"
      );

      let scannerCalls = 0;
      const scanner = {
        isConfigured: () => true,
        scan: async () => {
          scannerCalls += 1;
          throw new Error("should not run");
        }
      };
      await assert.rejects(
        () =>
          createQuestionScan({
            repository,
            attachmentStore: store,
            scanner,
            subject: "english",
            attachmentIds: [attachment.id]
          }),
        (error) =>
          error.code === "QUESTION_SUBJECT_ANALYSIS_UNSUPPORTED"
      );
      assert.equal(scannerCalls, 0);
      const secondAttachment = repository.insertAttachment(
        store.save(
          await sharp({
            create: {
              width: 10,
              height: 10,
              channels: 3,
              background: { r: 250, g: 250, b: 250 }
            }
          })
            .png()
            .toBuffer(),
          {
            declaredMime: "image/png",
            originalName: "second.png",
            kind: "question"
          }
        )
      );
      await assert.rejects(
        () =>
          createQuestionScan({
            repository,
            attachmentStore: store,
            scanner,
            subject: "math",
            attachmentIds: [
              attachment.id,
              secondAttachment.id
            ]
          }),
        (error) => error.code === "SCAN_SINGLE_IMAGE_ONLY"
      );
      assert.equal(scannerCalls, 0);
    } finally {
      repository.close();
    }
  });
});

test("HTTP 确认后幂等导入，写入标签与原图区域追溯", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, attachment } = await createImageAttachment(directory);
    const scan = createPendingScan(repository, attachment.id);
    repository.close();

    const server = await startServer({ directory });
    try {
      const task = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}`
      );
      assert.equal(task.status, 200);
      const candidateId = task.body.candidates[0].id;

      const invalidPartLayout = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          body: {
            expectedVersion: task.body.candidates[0].version,
            parts: [
              {
                label: "（1）",
                prompt: "356 + 128",
                studentAnswer: "484",
                suggestedAnswer: "484",
                answerType: "number",
                calculationLayout: "diagonal"
              }
            ]
          }
        }
      );
      assert.equal(invalidPartLayout.status, 400);
      assert.match(invalidPartLayout.body.error, /小问.*计算形式.*无效/);

      const invalidQuestionLayout = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          body: {
            expectedVersion: task.body.candidates[0].version,
            calculationLayout: "diagonal"
          }
        }
      );
      assert.equal(invalidQuestionLayout.status, 400);
      assert.match(invalidQuestionLayout.body.error, /计算形式.*无效/);

      const immutable = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          body: {
            expectedVersion: task.body.candidates[0].version,
            reviewStatus: "confirmed"
          }
        }
      );
      assert.equal(immutable.status, 400);
      assert.equal(immutable.body.code, "REVIEW_STATUS_IMMUTABLE");

      const edited = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/candidates/${candidateId}`,
        {
          method: "PATCH",
          body: {
            expectedVersion: task.body.candidates[0].version,
            text: "1. 人工核对后的长方形面积题",
            suggestedAnswer: "12平方厘米"
          }
        }
      );
      assert.equal(edited.status, 200);
      assert.equal(edited.body.candidates[0].reviewStatus, "pending");

      const confirmed = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/candidates/${candidateId}/confirm`,
        {
          method: "POST",
          body: {
            expectedVersion: edited.body.candidates[0].version
          },
          headers: { "X-Actor-Id": "reviewer-1" }
        }
      );
      assert.equal(confirmed.status, 200);
      assert.equal(confirmed.body.candidates[0].reviewStatus, "confirmed");
      assert.equal(confirmed.body.candidates[0].reviewedBy, "reviewer-1");
      const expectedVersion = confirmed.body.candidates[0].version;

      const noKey = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/import`,
        {
          method: "POST",
          body: {
            candidateIds: [candidateId],
            expectedVersions: { [candidateId]: expectedVersion },
            tags: ["期末复习"]
          }
        }
      );
      assert.equal(noKey.status, 400);
      assert.equal(noKey.body.code, "IDEMPOTENCY_KEY_REQUIRED");

      const versionConflict = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/import`,
        {
          method: "POST",
          headers: { "Idempotency-Key": "intake-conflict-1" },
          body: {
            candidateIds: [candidateId],
            expectedVersions: { [candidateId]: expectedVersion - 1 }
          }
        }
      );
      assert.equal(versionConflict.status, 200);
      assert.equal(
        versionConflict.body.results[0].errorCode,
        "CANDIDATE_VERSION_CONFLICT"
      );

      const importBody = {
        candidateIds: [candidateId],
        expectedVersions: { [candidateId]: expectedVersion },
        tags: ["期末复习"]
      };
      const imported = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/import`,
        {
          method: "POST",
          headers: { "Idempotency-Key": "intake-import-1" },
          body: importBody
        }
      );
      assert.equal(imported.status, 200);
      assert.equal(imported.body.successCount, 1);
      assert.equal(imported.body.results[0].status, "imported");
      assert.equal(imported.body.replayed, false);
      assert.deepEqual(imported.body.results[0].tags, ["期末复习"]);
      const questionId = imported.body.results[0].questionId;

      const replay = await api(
        server.baseUrl,
        `/api/questions/scans/${scan.id}/import`,
        {
          method: "POST",
          headers: { "Idempotency-Key": "intake-import-1" },
          body: importBody
        }
      );
      assert.equal(replay.status, 200);
      assert.equal(replay.body.replayed, true);
      assert.equal(replay.body.successCount, 1);

      const question = await api(
        server.baseUrl,
        `/api/questions/${questionId}?subject=math`
      );
      assert.equal(question.status, 200);
      assert.deepEqual(question.body.tags, ["期末复习"]);
      assert.equal(question.body.sourceRegions.length, 1);
      assert.equal(question.body.sourceRegions[0].pageNo, 1);
      assert.equal(question.body.sourceRegions[0].candidateId, candidateId);
      assert.equal(question.body.sourceRegions[0].attachmentId, attachment.id);
      assert.equal(question.body.answerReviewStatus, "confirmed");

      const questions = await api(
        server.baseUrl,
        "/api/questions?subject=math"
      );
      assert.equal(questions.body.total, 1);
    } finally {
      await stopServer(server.child);
    }
  });
});

test("手工补录可在 OCR 失败任务中继续，排除恢复递增版本", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository } = await createImageAttachment(directory);
    try {
      const attachment = repository.db
        .prepare("SELECT id FROM attachments ORDER BY id LIMIT 1")
        .get();
      const failed = repository.createQuestionScanTask({
        subject: "math",
        attachmentIds: [attachment.id],
        status: "failed",
        errorMessage: "OCR unavailable"
      });
      const supplemented = repository.addManualQuestionScanCandidate(failed.id, {
        text: "手工补录题",
        questionType: "short_answer",
        suggestedAnswer: "答案",
        region: { x: 0, y: 0, width: 1, height: 1 }
      });
      assert.equal(supplemented.status, "ready");
      assert.equal(supplemented.candidates.length, 1);
      const candidate = supplemented.candidates[0];
      assert.equal(candidate.reviewStatus, "pending");
      assert.equal(candidate.analysisStatus, "succeeded");

      const excluded = repository.excludeQuestionScanCandidate(
        failed.id,
        candidate.id,
        { expectedVersion: candidate.version, reviewedBy: "reviewer" }
      );
      assert.equal(excluded.candidates[0].reviewStatus, "excluded");
      const restored = repository.restoreQuestionScanCandidate(
        failed.id,
        candidate.id,
        {
          expectedVersion: excluded.candidates[0].version,
          reviewedBy: "reviewer"
        }
      );
      assert.equal(restored.candidates[0].reviewStatus, "pending");
      assert.equal(
        restored.candidates[0].version,
        excluded.candidates[0].version + 1
      );
    } finally {
      repository.close();
    }
  });
});

test("一框多题可拆分，同页候选可重新合并为待分析题", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, attachment } =
      await createImageAttachment(directory);
    try {
      const scan = createPendingScan(repository, attachment.id);
      const source = scan.candidates[0];
      const split = repository.splitQuestionScanCandidate(
        scan.id,
        source.id,
        {
          expectedVersion: source.version,
          reviewedBy: "reviewer",
          regions: [
            {
              questionNo: 1,
              region: { x: 0, y: 0, width: 1, height: 0.25 }
            },
            {
              questionNo: 2,
              region: { x: 0, y: 0.25, width: 1, height: 0.25 }
            }
          ]
        }
      );
      assert.equal(split.candidates[0].reviewStatus, "excluded");
      const newCandidates = split.candidates.filter(
        (candidate) => candidate.candidateNo > scan.candidates.length
      );
      assert.equal(newCandidates.length, 2);
      assert.ok(
        newCandidates.every(
          (candidate) =>
            candidate.analysisStage === "discovered" &&
            candidate.analysisStatus === "pending"
        )
      );

      const merged = repository.mergeQuestionScanCandidates(
        scan.id,
        newCandidates[0].id,
        {
          expectedVersion: newCandidates[0].version,
          candidateIds: [newCandidates[1].id],
          reviewedBy: "reviewer"
        }
      );
      const mergedCandidate = merged.candidates.find(
        (candidate) => candidate.id === newCandidates[0].id
      );
      const mergedAway = merged.candidates.find(
        (candidate) => candidate.id === newCandidates[1].id
      );
      assert.equal(mergedCandidate.analysisStage, "discovered");
      assert.equal(mergedCandidate.reviewStatus, "pending");
      assert.deepEqual(mergedCandidate.region, {
        x: 0,
        y: 0,
        width: 1,
        height: 0.5
      });
      assert.equal(mergedAway.reviewStatus, "excluded");
    } finally {
      repository.close();
    }
  });
});

test("导入原始模型输出只写一次，逐候选事务支持部分成功", async () => {
  await withTemporaryDirectory(async (directory) => {
    const { repository, store, attachment } =
      await createImageAttachment(directory);
    try {
      const scan = createPendingScan(repository, attachment.id);
      const first = scan.candidates[0];
      repository.updateQuestionScanCandidate(scan.id, first.id, {
        expectedVersion: first.version,
        analysisStatus: "succeeded",
        analysisRawJson: "{\"second\":true}"
      });
      const raw = repository.db
        .prepare(
          "SELECT analysis_raw_json FROM question_scan_candidates WHERE id = ?"
        )
        .get(first.id).analysis_raw_json;
      assert.equal(raw, "{\"candidate\":1}");

      repository.confirmQuestionScanCandidate(scan.id, first.id, {
        expectedVersion: repository.getQuestionScan(scan.id).candidates[0]
          .version
      });
      const confirmed = repository.getQuestionScan(scan.id).candidates[0];
      const result = await importQuestionScan({
        repository,
        attachmentStore: store,
        scanId: scan.id,
        candidateIds: [first.id, scan.candidates[1].id],
        expectedVersions: {
          [first.id]: confirmed.version,
          [scan.candidates[1].id]: scan.candidates[1].version
        },
        idempotencyKey: "partial-import-1"
      });
      assert.equal(result.successCount, 1);
      assert.equal(result.failedCount, 1);
      assert.equal(result.results[0].status, "imported");
      assert.equal(
        result.results[1].errorCode,
        "CANDIDATE_NOT_CONFIRMED"
      );
      assert.equal(repository.listQuestions().length, 1);
    } finally {
      repository.close();
    }
  });
});
