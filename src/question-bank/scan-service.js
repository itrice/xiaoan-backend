import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { LearningValidationError } from "../domain/errors.js";
import { readAttachmentContent } from "../attachment-crop.js";
import { ATTACHMENT_ASSET_ROLE } from "../attachments.js";
import {
  MAX_SCAN_IMPORT_TAGS,
  normalizeQuestionTags
} from "./tags.js";
import {
  assertQuestionScanSupported
} from "./subject-policy.js";

function failedScan(
  repository,
  subject,
  attachmentIds,
  message,
  scanner = {},
  scanMode = "single"
) {
  return repository.createQuestionScanTask({
    subject,
    attachmentIds,
    scanMode,
    status: "failed",
    errorMessage: message,
    scanner
  });
}

function scanProgressPercent(stage, current, total) {
  const ratio =
    Number(total) > 0
      ? Math.max(0, Math.min(1, Number(current) / Number(total)))
      : 0;
  const ranges = {
    queued: [0, 0],
    ocr: [5, 30],
    grouping: [30, 40],
    question_analysis: [40, 70],
    evidence_validation: [70, 80],
    content_validation: [80, 95],
    complete: [100, 100]
  };
  const [start, end] = ranges[stage] || ranges.queued;
  return Math.round(start + (end - start) * ratio);
}

function analysisProgressPercent(current, total) {
  const ratio =
    Number(total) > 0
      ? Math.max(0, Math.min(1, Number(current) / Number(total)))
      : 0;
  return Math.round(40 + 55 * ratio);
}

function questionScanCancelledError() {
  const error = new LearningValidationError(
    "SCAN_CANCELLED",
    "扫描任务已取消"
  );
  error.status = 409;
  return error;
}

export async function enqueueQuestionScan({
  repository,
  subject: subjectValue,
  attachmentIds,
  scanMode = "single",
  idempotencyKey,
  requestFingerprint
}) {
  const subject = assertQuestionScanSupported(subjectValue);
  const ids = (Array.isArray(attachmentIds) ? attachmentIds : []).map(Number);
  if (ids.length !== 1) {
    throw analysisError(
      "SCAN_SINGLE_IMAGE_ONLY",
      "首期只支持单页单图，多图请分别扫描"
    );
  }
  if (!idempotencyKey) {
    throw analysisError(
      "IDEMPOTENCY_KEY_REQUIRED",
      "创建扫描任务必须提供 Idempotency-Key"
    );
  }
  const existing = repository.findQuestionScanByIdempotencyKey(
    String(idempotencyKey)
  );
  if (existing) {
    if (
      existing.requestFingerprint &&
      existing.requestFingerprint !== String(requestFingerprint || "")
    ) {
      throw analysisError(
        "IDEMPOTENCY_KEY_CONFLICT",
        "该 Idempotency-Key 已用于其他扫描请求",
        409
      );
    }
    return { scan: existing.scan, replayed: true };
  }
  const active = repository.findActiveQuestionScanForAttachment(ids[0]);
  if (active) {
    throw analysisError(
      "SCAN_ALREADY_PROCESSING",
      "这张图片已有扫描任务正在处理",
      409
    );
  }
  try {
    const scan = repository.createQuestionScanTask({
      subject,
      attachmentIds: ids,
      scanMode,
      status: "queued",
      stage: "queued",
      idempotencyKey: String(idempotencyKey),
      requestFingerprint: String(requestFingerprint || "")
    });
    return { scan, replayed: false };
  } catch (error) {
    const raced = repository.findQuestionScanByIdempotencyKey(
      String(idempotencyKey)
    );
    if (raced) {
      if (
        raced.requestFingerprint &&
        raced.requestFingerprint !== String(requestFingerprint || "")
      ) {
        throw analysisError(
          "IDEMPOTENCY_KEY_CONFLICT",
          "该 Idempotency-Key 已用于其他扫描请求",
          409
        );
      }
      return { scan: raced.scan, replayed: true };
    }
    throw error;
  }
}

export async function processQuestionScan({
  repository,
  attachmentStore,
  scanner,
  scanId,
  signal = null,
  onProgress = null
}) {
  const claimed = repository.claimQuestionScanTask(scanId);
  if (!claimed) return repository.getQuestionScan(scanId);

  const report = async (stage, current = 0, total = 1) => {
    if (signal?.aborted) throw questionScanCancelledError();
    const updated = repository.updateQuestionScanTaskProgress(scanId, {
      stage,
      current,
      total,
      percent: scanProgressPercent(stage, current, total)
    });
    if (!updated) throw questionScanCancelledError();
    if (onProgress) await onProgress({ stage, current, total });
  };

  try {
    if (!scanner?.isConfigured()) {
      throw analysisError(
        "SCAN_NOT_CONFIGURED",
        "当前没有配置内部 OCR，请改用手动录入或在配置后重试",
        503
      );
    }
    const images = [];
    for (const image of claimed.images) {
      const attachment = repository.getAttachment(image.attachmentId, {
        includeStorageKey: true
      });
      if (!attachment) {
        throw analysisError(
          "ATTACHMENT_NOT_FOUND",
          "扫描图片不存在或已被清理",
          404
        );
      }
      const content = readAttachmentContent(attachment, attachmentStore);
      images.push({
        mimeType: content.mimeType,
        buffer: content.buffer
      });
    }
    await report("ocr", 0, Math.max(1, images.length));
    const result = await scanner.scan({
      images,
      mode: claimed.scanMode,
      subject: claimed.subject,
      studentGrade: repository.getStudent()?.grade || "",
      signal,
      onProgress: async ({ stage, current, total }) => {
        await report(stage, current, total);
      }
    });
    if (signal?.aborted) throw questionScanCancelledError();
    await report("grouping", 1, 1);
    const candidates = (result.candidates || []).map((candidate) => ({
      ...candidate,
      analysisRawJson: result.rawOutput || "",
      analysisVersion: result.promptVersion || "",
      promptVersion: result.promptVersion || "",
      ocrRunId: result.ocr?.runId || "",
      pageNo: Number(candidate.pageNo) || 1
    }));
    const total = Math.max(1, candidates.length);
    await report("question_analysis", candidates.length, total);
    await report("evidence_validation", candidates.length, total);
    await report("content_validation", candidates.length, total);
    const partial = candidates.some(
      (candidate) =>
        candidate.status === "failed" ||
        candidate.analysisStatus === "failed"
    );
    return repository.completeQuestionScanTask(scanId, {
      candidates,
      scanner: {
        provider: result.provider,
        model: result.model,
        promptVersion: result.promptVersion
      },
      ocr: {
        ...(result.ocr || {}),
        runId: result.ocr?.runId || randomUUID()
      },
      status: partial ? "partial" : "ready"
    });
  } catch (error) {
    const latest = repository.getQuestionScan(scanId);
    if (
      latest?.status === "cancelled" ||
      error?.code === "SCAN_CANCELLED"
    ) {
      return latest;
    }
    console.warn("[question-scan] 异步识别失败", {
      scanId: Number(scanId),
      code: error?.code || "UNKNOWN",
      provider: scanner?.provider || "",
      model: scanner?.model || ""
    });
    return repository.failQuestionScanTask(scanId, {
      code: error?.code || "SCAN_FAILED",
      message: error?.message || "OCR 识别失败，可重拍或改用手动录入。"
    });
  }
}

export async function createQuestionScan({
  repository,
  attachmentStore,
  scanner,
  subject: subjectValue,
  attachmentIds,
  scanMode = "single"
}) {
  const subject = assertQuestionScanSupported(subjectValue);
  const normalizedScanMode = scanMode === "multi" ? "multi" : "single";
  const ids = Array.isArray(attachmentIds) ? attachmentIds : [];
  if (ids.length !== 1) {
    throw analysisError(
      "SCAN_SINGLE_IMAGE_ONLY",
      "首期只支持单页单图，多图请分别扫描"
    );
  }
  if (!scanner?.isConfigured()) {
    return failedScan(
      repository,
      subject,
      ids,
      "当前没有配置内部 OCR，图片已暂存；请改用手动录入或在配置后重试。",
      {},
      normalizedScanMode
    );
  }

  const images = [];
  try {
    for (const attachmentId of ids) {
      const attachment = repository.getAttachment(Number(attachmentId), {
        includeStorageKey: true
      });
      if (!attachment) {
        throw new LearningValidationError(
          "ATTACHMENT_NOT_FOUND",
          "扫描图片不存在或已被清理"
        );
      }
      const content = readAttachmentContent(attachment, attachmentStore);
      images.push({
        mimeType: content.mimeType,
        buffer: content.buffer
      });
    }
  } catch {
    return failedScan(
      repository,
      subject,
      ids,
      "图片读取失败，图片已暂存；请改用手动录入或重新上传。",
      {},
      normalizedScanMode
    );
  }

  try {
    const result = await scanner.scan({
      images,
      mode: normalizedScanMode,
      subject,
      studentGrade: repository.getStudent()?.grade || ""
    });
    result.ocr = {
      ...(result.ocr || {}),
      runId: result.ocr?.runId || randomUUID()
    };
    const candidates = (result.candidates || []).map((candidate) => ({
      ...candidate,
      analysisRawJson: result.rawOutput || "",
      analysisVersion: result.promptVersion || "",
      promptVersion: result.promptVersion || "",
      ocrRunId: result.ocr?.runId || "",
      pageNo: Number(candidate.pageNo) || 1
    }));
    return repository.createQuestionScanTask({
      subject,
      attachmentIds: ids,
      scanMode: normalizedScanMode,
      candidates,
      scanner: {
        provider: result.provider,
        model: result.model,
        promptVersion: result.promptVersion
      },
      ocr: result.ocr
    });
  } catch (error) {
    console.warn("[question-scan] 识别失败", {
      code: error?.code || "UNKNOWN",
      provider: scanner.provider || "",
      model: scanner.model || "",
      ...(error?.details ? { details: error.details } : {})
    });
    return failedScan(
      repository,
      subject,
      ids,
      error?.message || "OCR 识别失败，可重拍或改用手动录入。",
      {
        provider: scanner.provider,
        model: scanner.model,
        promptVersion: scanner.promptVersion || ""
      },
      normalizedScanMode
    );
  }
}

export async function enqueueQuestionAnalysis({
  repository,
  scanId,
  candidateIds
}) {
  const scan = repository.getQuestionScan(scanId);
  if (!scan) {
    throw analysisError("SCAN_NOT_FOUND", "没有找到这次扫描任务", 404);
  }
  if (scan.status === "expired") {
    throw analysisError("SCAN_EXPIRED", "扫描任务已失效，请重新扫描", 409);
  }
  assertQuestionScanSupported(scan.subject);
  if (scan.scanMode !== "multi") {
    throw analysisError(
      "SCAN_SINGLE_ALREADY_ANALYZED",
      "单题扫描已经完成小问与答案分析",
      409
    );
  }
  const ids = [
    ...new Set(
      (Array.isArray(candidateIds) ? candidateIds : [])
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  ];
  if (!ids.length) {
    throw analysisError("SCAN_SELECTION_REQUIRED", "请先勾选要分析的题目");
  }
  const requested = scan.candidates.filter((candidate) =>
    ids.includes(candidate.id)
  );
  if (requested.length !== ids.length) {
    throw analysisError(
      "SCAN_CANDIDATE_NOT_FOUND",
      "部分题目不属于这次扫描"
    );
  }
  if (requested.some((candidate) => !candidate.selected)) {
    throw analysisError(
      "SCAN_CANDIDATE_NOT_SELECTED",
      "只能分析当前已勾选的题目"
    );
  }
  const targets = requested
    .filter(
      (candidate) =>
        !candidate.importedQuestionId &&
        candidate.analysisStage !== "analyzed"
    )
    .map((candidate) => candidate.id);
  if (!targets.length) {
    return { scan, replayed: true, queued: false };
  }

  const workItem = repository.getQuestionScanWorkItem(scan.id);
  if (
    workItem?.operation === "analysis" &&
    ["queued", "processing"].includes(workItem.status)
  ) {
    return repository.queueQuestionAnalysisTask(scan.id, ids);
  }
  if (!["ready", "partial"].includes(scan.storedStatus)) {
    throw analysisError(
      "SCAN_NOT_ANALYZABLE",
      "这次扫描没有可分析的候选题目",
      409
    );
  }
  return repository.queueQuestionAnalysisTask(scan.id, targets);
}

export async function processQuestionAnalysis({
  repository,
  attachmentStore,
  scanner,
  scanId,
  signal = null
}) {
  const claimed = repository.claimQuestionAnalysisTask(scanId);
  if (!claimed) return repository.getQuestionScan(scanId);
  const workItem = repository.getQuestionScanWorkItem(scanId);
  const candidateIds = workItem?.analysisCandidateIds || [];
  const results = [];
  let lastScanner = {};

  const report = (current, total = candidateIds.length) => {
    if (signal?.aborted) throw questionScanCancelledError();
    const updated = repository.updateQuestionAnalysisTaskProgress(scanId, {
      current,
      total,
      percent: analysisProgressPercent(current, total)
    });
    if (!updated) throw questionScanCancelledError();
  };

  try {
    if (!candidateIds.length) {
      throw analysisError(
        "SCAN_SELECTION_REQUIRED",
        "没有找到待分析的候选题目"
      );
    }
    report(0);
    let current = 0;
    for (const candidateId of candidateIds) {
      if (signal?.aborted) throw questionScanCancelledError();
      const latest = repository.getQuestionScan(scanId);
      const candidate = latest?.candidates.find(
        (item) => item.id === candidateId
      );
      if (!candidate) {
        results.push({
          candidateId,
          status: "failed",
          error: "没有找到这道候选题"
        });
        current += 1;
        report(current);
        continue;
      }
      if (
        candidate.analysisStage === "analyzed" ||
        candidate.importedQuestionId
      ) {
        results.push({
          candidateId,
          status: "already_analyzed"
        });
        current += 1;
        report(current);
        continue;
      }
      repository.updateQuestionScanCandidate(scanId, candidate.id, {
        analysisStatus: "running",
        analysisStage: candidate.analysisStage,
        reviewedBy: "system"
      });
      try {
        const context = repository.getQuestionScanImageContext(
          scanId,
          candidate.id
        );
        if (!context) throw new Error("题目图片不存在");
        const cropped = await cropScanContext(attachmentStore, context);
        const result = await scanner.scan({
          images: [{ mimeType: "image/png", buffer: cropped }],
          mode: "single",
          subject: latest.subject,
          studentGrade: repository.getStudent()?.grade || "",
          signal
        });
        if (signal?.aborted) throw questionScanCancelledError();
        const analyzed = largestAnalyzedCandidate(result.candidates || []);
        if (!analyzed) throw new Error("没有识别到题目内容");
        repository.updateQuestionScanCandidate(scanId, candidate.id, {
          analysisStage: "analyzed",
          questionNo: candidate.questionNo,
          text: analyzed.text,
          questionType: analyzed.questionType,
          calculationLayout: analyzed.calculationLayout,
          options: analyzed.options,
          studentAnswer: analyzed.studentAnswer,
          suggestedAnswer: analyzed.suggestedAnswer,
          parts: analyzed.parts,
          completenessStatus: analyzed.completenessStatus,
          suspectedWrong: analyzed.suspectedWrong,
          answerPending: analyzed.answerPending,
          confidence: analyzed.confidence,
          pendingReasons: analyzed.pendingReasons,
          sourceBlocks: translateAnalysisBlocks(
            analyzed.sourceBlocks,
            candidate.region,
            context
          ),
          region: candidate.region,
          recognitionError: "",
          analysisStatus: "succeeded",
          analysisRawJson: result.rawOutput || "",
          analysisVersion: result.promptVersion || "",
          promptVersion: result.promptVersion || "",
          ocrRunId:
            result.ocr?.runId || latest.ocr?.runId || randomUUID(),
          pageNo: candidate.pageNo,
          fieldEvidence: analyzed.fieldEvidence,
          fieldOrigins: analyzed.fieldOrigins
        });
        lastScanner = {
          provider: result.provider,
          model: result.model,
          promptVersion: result.promptVersion
        };
        results.push({
          candidateId: candidate.id,
          status: "analyzed"
        });
      } catch (error) {
        if (
          signal?.aborted ||
          error?.code === "SCAN_CANCELLED"
        ) {
          throw questionScanCancelledError();
        }
        repository.updateQuestionScanCandidate(scanId, candidate.id, {
          recognitionError:
            error?.message || "逐题识别失败，可重新勾选后再试",
          analysisStatus: "failed"
        });
        results.push({
          candidateId: candidate.id,
          status: "failed",
          error: error?.message || "逐题识别失败"
        });
      }
      current += 1;
      report(current);
    }
    const status = results.some((item) => item.status === "failed")
      ? "partial"
      : "ready";
    return repository.completeQuestionAnalysisTask(scanId, {
      results,
      scanner: lastScanner,
      status
    });
  } catch (error) {
    const latest = repository.getQuestionScan(scanId);
    if (
      latest?.status === "cancelled" ||
      error?.code === "SCAN_CANCELLED"
    ) {
      return latest;
    }
    console.warn("[question-scan] 异步逐题分析失败", {
      scanId: Number(scanId),
      code: error?.code || "UNKNOWN",
      provider: scanner?.provider || "",
      model: scanner?.model || ""
    });
    return repository.failQuestionScanTask(scanId, {
      code: error?.code || "SCAN_ANALYSIS_FAILED",
      message: error?.message || "候选题目分析失败，请重试。"
    });
  }
}

function scanImportError(code, message, status = 400) {
  const error = new LearningValidationError(code, message);
  error.status = status;
  return error;
}

function splitAcceptedAnswers(value) {
  return String(value || "")
    .split(/[或;；\n]/)
    .map((answer) => answer.trim())
    .filter(Boolean);
}

async function createCandidateAttachment({
  repository,
  attachmentStore,
  context,
  candidate,
  kind = "question"
}) {
  const cropped = await cropScanContext(attachmentStore, context);
  const saved = attachmentStore.save(cropped, {
    declaredMime: "image/png",
    originalName: `scan-${candidate.candidateNo}.png`,
    kind
  });
  try {
    return repository.insertAttachment({
      ...saved,
      assetRole: ATTACHMENT_ASSET_ROLE.OCR_EVIDENCE
    });
  } catch (error) {
    repository.removeAttachmentFiles([saved.storageKey]);
    throw error;
  }
}

async function cropScanContext(attachmentStore, context) {
  const buffer = attachmentStore.read(context.storageKey);
  const width = Number(context.width);
  const height = Number(context.height);
  const region = context.region;
  const left = Math.max(
    0,
    Math.min(width - 1, Math.round(region.x * width))
  );
  const top = Math.max(
    0,
    Math.min(height - 1, Math.round(region.y * height))
  );
  const cropWidth = Math.max(
    1,
    Math.min(width - left, Math.round(region.width * width))
  );
  const cropHeight = Math.max(
    1,
    Math.min(height - top, Math.round(region.height * height))
  );
  return sharp(buffer)
    .rotate()
    .extract({
      left,
      top,
      width: cropWidth,
      height: cropHeight
    })
    .png()
    .toBuffer();
}

function analysisError(code, message, status = 400) {
  const error = new LearningValidationError(code, message);
  error.status = status;
  return error;
}

function translateAnalysisBlocks(blocks, sourceRegion, context) {
  const width = Number(context.width);
  const height = Number(context.height);
  const left = Math.round(sourceRegion.x * width);
  const top = Math.round(sourceRegion.y * height);
  return (Array.isArray(blocks) ? blocks : []).slice(0, 80).map((block) => {
    const region =
      block?.region && typeof block.region === "object"
        ? {
            x: sourceRegion.x + Number(block.region.x || 0) * sourceRegion.width,
            y: sourceRegion.y + Number(block.region.y || 0) * sourceRegion.height,
            width: Number(block.region.width || 0) * sourceRegion.width,
            height: Number(block.region.height || 0) * sourceRegion.height
          }
        : {};
    const bbox = Array.isArray(block?.bbox)
      ? [
          Number(block.bbox[0]) + left,
          Number(block.bbox[1]) + top,
          Number(block.bbox[2]) + left,
          Number(block.bbox[3]) + top
        ]
      : [];
    return {
      ...block,
      imageIndex: 0,
      region,
      bbox
    };
  });
}

function largestAnalyzedCandidate(candidates) {
  return [...candidates].sort((left, right) => {
    const area = (candidate) =>
      Math.max(0, Number(candidate.region?.width) || 0) *
      Math.max(0, Number(candidate.region?.height) || 0);
    return area(right) - area(left);
  })[0];
}

export async function analyzeQuestionScan({
  repository,
  attachmentStore,
  scanner,
  scanId,
  candidateIds
}) {
  const scan = repository.getQuestionScan(scanId);
  if (!scan) {
    throw analysisError("SCAN_NOT_FOUND", "没有找到这次扫描任务", 404);
  }
  if (scan.status === "expired") {
    throw analysisError("SCAN_EXPIRED", "扫描任务已失效，请重新扫描", 409);
  }
  if (!["ready", "partial"].includes(scan.storedStatus)) {
    throw analysisError(
      "SCAN_NOT_ANALYZABLE",
      "这次扫描没有可分析的候选题目",
      409
    );
  }
  assertQuestionScanSupported(scan.subject);
  if (scan.scanMode !== "multi") {
    throw analysisError(
      "SCAN_SINGLE_ALREADY_ANALYZED",
      "单题扫描已经完成小问与答案分析",
      409
    );
  }
  if (!scanner?.isConfigured()) {
    throw analysisError(
      "SCAN_NOT_CONFIGURED",
      "当前没有配置内部 OCR，暂时不能分析所选题目",
      503
    );
  }
  const ids = [
    ...new Set(
      (Array.isArray(candidateIds) ? candidateIds : [])
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  ];
  if (!ids.length) {
    throw analysisError("SCAN_SELECTION_REQUIRED", "请先勾选要分析的题目");
  }
  const candidates = scan.candidates.filter((candidate) =>
    ids.includes(candidate.id)
  );
  if (candidates.length !== ids.length) {
    throw analysisError(
      "SCAN_CANDIDATE_NOT_FOUND",
      "部分题目不属于这次扫描"
    );
  }
  if (candidates.some((candidate) => !candidate.selected)) {
    throw analysisError(
      "SCAN_CANDIDATE_NOT_SELECTED",
      "只能分析当前已勾选的题目"
    );
  }

  const results = [];
  for (const candidate of candidates) {
    if (
      candidate.analysisStage === "analyzed" ||
      candidate.importedQuestionId
    ) {
      results.push({
        candidateId: candidate.id,
        status: "already_analyzed"
      });
      continue;
    }
    repository.updateQuestionScanCandidate(scanId, candidate.id, {
      analysisStatus: "running",
      analysisStage: candidate.analysisStage,
      reviewedBy: "system"
    });
    try {
      const context = repository.getQuestionScanImageContext(
        scanId,
        candidate.id
      );
      if (!context) throw new Error("题目图片不存在");
      const cropped = await cropScanContext(attachmentStore, context);
      const result = await scanner.scan({
        images: [{ mimeType: "image/png", buffer: cropped }],
        mode: "single",
        subject: scan.subject,
        studentGrade: repository.getStudent()?.grade || ""
      });
      const analyzed = largestAnalyzedCandidate(result.candidates || []);
      if (!analyzed) {
        throw new Error("没有识别到题目内容");
      }
      repository.updateQuestionScanCandidate(scanId, candidate.id, {
        analysisStage: "analyzed",
        questionNo: candidate.questionNo,
        text: analyzed.text,
        questionType: analyzed.questionType,
        calculationLayout: analyzed.calculationLayout,
        options: analyzed.options,
        studentAnswer: analyzed.studentAnswer,
        suggestedAnswer: analyzed.suggestedAnswer,
        parts: analyzed.parts,
        completenessStatus: analyzed.completenessStatus,
        suspectedWrong: analyzed.suspectedWrong,
        answerPending: analyzed.answerPending,
        confidence: analyzed.confidence,
        pendingReasons: analyzed.pendingReasons,
        sourceBlocks: translateAnalysisBlocks(
          analyzed.sourceBlocks,
          candidate.region,
          context
        ),
        region: candidate.region,
        recognitionError: "",
        analysisStatus: "succeeded",
        analysisRawJson: result.rawOutput || "",
        analysisVersion: result.promptVersion || "",
        promptVersion: result.promptVersion || "",
        ocrRunId: result.ocr?.runId || scan.ocr?.runId || randomUUID(),
        pageNo: candidate.pageNo,
        fieldEvidence: analyzed.fieldEvidence,
        fieldOrigins: analyzed.fieldOrigins
      });
      results.push({
        candidateId: candidate.id,
        status: "analyzed"
      });
    } catch (error) {
      repository.updateQuestionScanCandidate(scanId, candidate.id, {
        recognitionError: error?.message || "逐题识别失败，可重新勾选后再试",
        analysisStatus: "failed"
      });
      results.push({
        candidateId: candidate.id,
        status: "failed",
        error: error?.message || "逐题识别失败"
      });
    }
  }
  const updated = repository.getQuestionScan(scanId);
  return {
    scan: updated,
    analyzedCount: results.filter((item) => item.status === "analyzed").length,
    failedCount: results.filter((item) => item.status === "failed").length,
    results
  };
}

const SCAN_BOX_REGION_EPSILON = 0.00025;

function normalizeScanBoxRegion(value, label = "题框区域") {
  const region = {
    x: Number(value?.x),
    y: Number(value?.y),
    width: Number(value?.width),
    height: Number(value?.height)
  };
  if (
    !Object.values(region).every(Number.isFinite) ||
    region.x < 0 ||
    region.y < 0 ||
    region.width <= 0 ||
    region.height <= 0 ||
    region.x + region.width > 1.000001 ||
    region.y + region.height > 1.000001
  ) {
    throw analysisError("SCAN_BOX_REGION_INVALID", `${label}无效`);
  }
  return region;
}

function scanBoxRegionsEqual(left, right) {
  return (
    Math.abs(left.x - right.x) <= SCAN_BOX_REGION_EPSILON &&
    Math.abs(left.y - right.y) <= SCAN_BOX_REGION_EPSILON &&
    Math.abs(left.width - right.width) <= SCAN_BOX_REGION_EPSILON &&
    Math.abs(left.height - right.height) <= SCAN_BOX_REGION_EPSILON
  );
}

function normalizeCachedOcrBoxes(ocr) {
  const width = Number(ocr?.width);
  const height = Number(ocr?.height);
  if (!(width > 0) || !(height > 0)) return null;
  const blocks = (Array.isArray(ocr?.blocks) ? ocr.blocks : [])
    .map((block, index) => {
      const region = {
        x: Number(block?.region?.x),
        y: Number(block?.region?.y),
        width: Number(block?.region?.width),
        height: Number(block?.region?.height)
      };
      if (
        !String(block?.id || "").trim() ||
        !String(block?.text || "").trim() ||
        !Object.values(region).every(Number.isFinite) ||
        region.width <= 0 ||
        region.height <= 0
      ) {
        return null;
      }
      const bbox = Array.isArray(block.bbox)
        ? block.bbox.map(Number)
        : [
            region.x * width,
            region.y * height,
            (region.x + region.width) * width,
            (region.y + region.height) * height
          ];
      if (bbox.length !== 4 || !bbox.every(Number.isFinite)) return null;
      return {
        id: String(block.id),
        imageIndex: 0,
        pageNo: Number(block.pageNo) || 1,
        order: Number(block.order) || index + 1,
        text: String(block.text).trim(),
        bbox,
        confidence:
          block.confidence === null || block.confidence === undefined
            ? null
            : Number.isFinite(Number(block.confidence))
              ? Number(block.confidence)
              : null,
        writingType: ["printed", "handwritten", "mixed", "unknown"].includes(
          block.writingType
        )
          ? block.writingType
          : "unknown",
        writingTypeConfidence:
          block.writingTypeConfidence === null ||
          block.writingTypeConfidence === undefined
            ? null
            : Number.isFinite(Number(block.writingTypeConfidence))
              ? Number(block.writingTypeConfidence)
              : null,
        segments: Array.isArray(block.segments) ? block.segments.slice(0, 80) : [],
        region
      };
    })
    .filter(Boolean)
    .slice(0, 120);
  return {
    provider: String(ocr?.provider || "internal-ocr"),
    model: String(ocr?.model || ocr?.engine || "ocr"),
    version: String(ocr?.version || ""),
    runId: String(ocr?.runId || ""),
    width,
    height,
    blocks
  };
}

function cachedOcrForScanBox(
  cachedOcr,
  sourceBlockIds,
  region,
  lowConfidence
) {
  if (!cachedOcr?.blocks?.length) return null;
  const byId = new Map(cachedOcr.blocks.map((block) => [block.id, block]));
  const selectedBlocks = sourceBlockIds.map((id) => byId.get(id)).filter(Boolean);
  if (
    selectedBlocks.length !== sourceBlockIds.length ||
    selectedBlocks.some(
      (block) =>
        !block.text ||
        (
          Number.isFinite(block.confidence) &&
          block.confidence < lowConfidence
        )
    )
  ) {
    return null;
  }

  const left = Math.max(
    0,
    Math.min(cachedOcr.width - 1, Math.round(region.x * cachedOcr.width))
  );
  const top = Math.max(
    0,
    Math.min(cachedOcr.height - 1, Math.round(region.y * cachedOcr.height))
  );
  const cropWidth = Math.max(
    1,
    Math.min(
      cachedOcr.width - left,
      Math.round(region.width * cachedOcr.width)
    )
  );
  const cropHeight = Math.max(
    1,
    Math.min(
      cachedOcr.height - top,
      Math.round(region.height * cachedOcr.height)
    )
  );
  const blocks = selectedBlocks.map((block) => {
    const bbox = [
      Math.max(0, Math.min(cropWidth, block.bbox[0] - left)),
      Math.max(0, Math.min(cropHeight, block.bbox[1] - top)),
      Math.max(0, Math.min(cropWidth, block.bbox[2] - left)),
      Math.max(0, Math.min(cropHeight, block.bbox[3] - top))
    ];
    return {
      ...block,
      imageIndex: 0,
      bbox,
      region: {
        x: bbox[0] / cropWidth,
        y: bbox[1] / cropHeight,
        width: Math.max(0, bbox[2] - bbox[0]) / cropWidth,
        height: Math.max(0, bbox[3] - bbox[1]) / cropHeight
      }
    };
  });
  if (
    blocks.some(
      (block) =>
        block.bbox[2] <= block.bbox[0] ||
        block.bbox[3] <= block.bbox[1] ||
        block.region.width <= 0 ||
        block.region.height <= 0
    )
  ) {
    return null;
  }
  return {
    provider: cachedOcr.provider,
    model: cachedOcr.model,
    version: cachedOcr.version,
    runId: cachedOcr.runId,
    width: cropWidth,
    height: cropHeight,
    processingTimeMs: null,
    blocks
  };
}

function unionCachedBlockRegion(blocks) {
  if (!blocks.length) return null;
  const left = Math.min(...blocks.map((block) => block.region.x));
  const top = Math.min(...blocks.map((block) => block.region.y));
  const right = Math.max(
    ...blocks.map((block) => block.region.x + block.region.width)
  );
  const bottom = Math.max(
    ...blocks.map((block) => block.region.y + block.region.height)
  );
  return {
    x: Math.max(0, left),
    y: Math.max(0, top),
    width: Math.min(1, right) - Math.max(0, left),
    height: Math.min(1, bottom) - Math.max(0, top)
  };
}

export async function confirmQuestionScanBoxes({
  repository,
  attachmentStore,
  scanner,
  subject: subjectValue,
  attachmentId,
  scanMode = "single",
  selections = [],
  ocr = {}
}) {
  const subject = assertQuestionScanSupported(subjectValue);
  const normalizedMode = scanMode === "multi" ? "multi" : "single";
  const attachment = repository.getAttachment(Number(attachmentId), {
    includeStorageKey: true
  });
  if (!attachment) {
    throw analysisError("ATTACHMENT_NOT_FOUND", "验证图片不存在或已被清理", 404);
  }
  const seen = new Set();
  const normalizedSelections = (Array.isArray(selections) ? selections : [])
    .slice(0, 20)
    .map((selection, index) => {
      const groupId = String(selection?.groupId || selection?.blockId || "").trim();
      const sourceBlockIds = [
        ...new Set(
          (Array.isArray(selection?.sourceBlockIds)
            ? selection.sourceBlockIds
            : [selection?.blockId]
          )
            .map((id) => String(id || "").trim())
            .filter(Boolean)
        )
      ].slice(0, 80);
      if (!groupId || !sourceBlockIds.length || seen.has(groupId)) return null;
      seen.add(groupId);
      return {
        groupId,
        sourceBlockIds,
        questionNo:
          Number.isInteger(Number(selection?.questionNo)) &&
          Number(selection.questionNo) > 0
            ? Number(selection.questionNo)
            : index + 1,
        region: normalizeScanBoxRegion(selection?.region)
      };
    })
    .filter(Boolean);
  if (
    !normalizedSelections.length ||
    (normalizedMode === "single" && normalizedSelections.length !== 1)
  ) {
    throw analysisError(
      "SCAN_BOX_SELECTION_REQUIRED",
      normalizedMode === "single"
        ? "单题模式必须确认一个题框"
        : "多题模式请至少勾选一个题框"
    );
  }

  const cachedOcr = normalizeCachedOcrBoxes(ocr);
  if (!cachedOcr?.blocks.length) {
    throw analysisError("SCAN_OCR_CACHE_INVALID", "OCR 结果已失效，请重新选择图片");
  }
  const lowConfidence = Number(scanner?.ocrClient?.lowConfidence) || 0.8;
  const sourceContext = {
    attachmentId: attachment.id,
    storageKey: attachment.storageKey,
    mimeType: attachment.originalMimeType,
    width: Number(attachment.width) || cachedOcr.width,
    height: Number(attachment.height) || cachedOcr.height
  };

  const taskCandidates = [];
  const results = [];
  let lastScanner = {};
  for (const selection of normalizedSelections) {
    const byId = new Map(cachedOcr.blocks.map((block) => [block.id, block]));
    const originalBlocks = selection.sourceBlockIds
      .map((id) => byId.get(id))
      .filter(Boolean);
    const originalRegion = unionCachedBlockRegion(originalBlocks);
    const regionChanged =
      !originalRegion ||
      originalBlocks.length !== selection.sourceBlockIds.length ||
      !scanBoxRegionsEqual(originalRegion, selection.region);
    try {
      let analysis;
      let source = "re_ocr";
      const cachedResult = regionChanged
        ? null
        : cachedOcrForScanBox(
            cachedOcr,
            selection.sourceBlockIds,
            selection.region,
            lowConfidence
          );
      if (cachedResult) {
        source = "cache";
        analysis = await scanner.scan({
          mode: "single",
          subject,
          studentGrade: repository.getStudent()?.grade || "",
          ocrResults: [cachedResult]
        });
      } else {
        const cropped = await cropScanContext(attachmentStore, {
          ...sourceContext,
          region: selection.region
        });
        analysis = await scanner.scan({
          mode: "single",
          subject,
          studentGrade: repository.getStudent()?.grade || "",
          images: [{ mimeType: "image/png", buffer: cropped }]
        });
      }
      const candidate = largestAnalyzedCandidate(analysis.candidates || []);
      if (!candidate) throw new Error("没有识别到题目内容");
      lastScanner = {
        provider: analysis.provider,
        model: analysis.model,
        promptVersion: analysis.promptVersion
      };
      taskCandidates.push({
        status: "ready",
        analysisStage: "analyzed",
        questionNo: selection.questionNo,
        text: candidate.text,
        questionType: candidate.questionType,
        options: candidate.options,
        studentAnswer: candidate.studentAnswer,
        suggestedAnswer: candidate.suggestedAnswer,
        parts: candidate.parts,
        completenessStatus: candidate.completenessStatus,
        suspectedWrong: candidate.suspectedWrong,
        answerPending: candidate.answerPending,
        confidence: candidate.confidence,
        pendingReasons: candidate.pendingReasons,
        sourceBlocks: translateAnalysisBlocks(
          candidate.sourceBlocks,
          selection.region,
          sourceContext
        ),
        region: selection.region,
        recognitionError: "",
        analysisRawJson: analysis.rawOutput || "",
        analysisVersion: analysis.promptVersion || "",
        promptVersion: analysis.promptVersion || "",
        ocrRunId: analysis.ocr?.runId || randomUUID(),
        pageNo: 1,
        fieldEvidence: candidate.fieldEvidence,
        fieldOrigins: candidate.fieldOrigins
      });
      results.push({
        groupId: selection.groupId,
        status: "analyzed",
        source
      });
    } catch (error) {
      taskCandidates.push({
        status: "failed",
        analysisStage: "discovered",
        questionNo: selection.questionNo,
        text: "",
        region: selection.region,
        recognitionError:
          error?.message || "题框识别失败，请调整题框后重试"
      });
      results.push({
        groupId: selection.groupId,
        status: "failed",
        source: regionChanged ? "re_ocr" : "cache_or_retry",
        error: error?.message || "题框识别失败"
      });
    }
  }

  const analyzedCount = results.filter(
    (result) => result.status === "analyzed"
  ).length;
  if (!analyzedCount) {
    throw analysisError(
      "SCAN_BOX_ANALYSIS_FAILED",
      results[0]?.error || "题框识别失败，请调整题框后重试",
      502
    );
  }
  const scan = repository.createQuestionScanTask({
    subject,
    attachmentIds: [attachment.id],
    scanMode: normalizedMode,
    candidates: taskCandidates,
    scanner: lastScanner,
    ocr: {
      provider: cachedOcr.provider,
      model: cachedOcr.model,
      version: cachedOcr.version,
      runId: cachedOcr.runId,
      blocks: cachedOcr.blocks
    }
  });
  return {
    scan,
    analyzedCount,
    failedCount: results.length - analyzedCount,
    cachedCount: results.filter((result) => result.source === "cache").length,
    reOcrCount: results.filter((result) => result.source === "re_ocr").length,
    results
  };
}

export async function importQuestionScan({
  repository,
  attachmentStore,
  scanId,
  candidateIds,
  expectedVersions = {},
  tags = [],
  idempotencyKey = null,
  questionGroupId = null,
  createGroup = undefined,
  groupTitle = "",
  groupType = null
}) {
  const scan = repository.getQuestionScan(scanId);
  if (!scan) {
    throw scanImportError("SCAN_NOT_FOUND", "没有找到这次扫描任务", 404);
  }
  if (scan.status === "expired") {
    throw scanImportError("SCAN_EXPIRED", "扫描任务已失效，请重新扫描", 409);
  }
  assertQuestionScanSupported(scan.subject);
  if (!["ready", "partial"].includes(scan.storedStatus)) {
    throw scanImportError(
      "SCAN_NOT_IMPORTABLE",
      "这次扫描没有可导入的候选题目",
      409
    );
  }
  const ids = [
    ...new Set(
      (Array.isArray(candidateIds) ? candidateIds : [])
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  ];
  if (!ids.length) {
    throw scanImportError("SCAN_SELECTION_REQUIRED", "请先选择要导入的题目");
  }
  let preparedTags;
  try {
    preparedTags = normalizeQuestionTags(tags, {
      maxTags: MAX_SCAN_IMPORT_TAGS
    });
  } catch (error) {
    throw scanImportError(
      "TAGS_INVALID",
      error?.message || "标签格式无效"
    );
  }
  const candidateById = new Map(
    scan.candidates.map((candidate) => [candidate.id, candidate])
  );
  const selected = ids.map((id) => candidateById.get(id));
  if (selected.some((candidate) => !candidate)) {
    throw scanImportError(
      "SCAN_CANDIDATE_NOT_FOUND",
      "部分候选题不属于这次扫描"
    );
  }
  const versionMap =
    expectedVersions &&
    typeof expectedVersions === "object" &&
    !Array.isArray(expectedVersions)
      ? expectedVersions
      : {};
  let targetGroup = null;
  if (questionGroupId !== null && questionGroupId !== undefined) {
    targetGroup = repository.getQuestionGroup(Number(questionGroupId));
    if (!targetGroup || targetGroup.subject !== scan.subject) {
      throw scanImportError(
        "QUESTION_GROUP_SUBJECT_MISMATCH",
        "题组不存在或学科与扫描不一致"
      );
    }
  }
  let batch = null;
  if (idempotencyKey) {
    batch = repository.beginQuestionScanImportBatch({
      scanId,
      idempotencyKey,
      request: {
        candidateIds: ids,
        expectedVersions: versionMap,
        tags,
        questionGroupId,
        createGroup,
        groupTitle,
        groupType
      }
    });
    if (batch.status === "completed") {
      return {
        ...batch.response,
        scan: repository.getQuestionScan(scanId),
        replayed: true
      };
    }
  }
  const importableCalculationCount = selected.filter(
    (candidate) =>
      !candidate.importedQuestionId &&
      candidate.questionType === "calculation"
  ).length;
  const shouldCreateGroup =
    !targetGroup &&
    (createGroup === true ||
      (createGroup === undefined && importableCalculationCount > 1));
  if (shouldCreateGroup) {
    targetGroup = repository.createQuestionGroup({
      subject: scan.subject,
      title: String(groupTitle || "").trim() || "计算题组",
      groupType:
        groupType === "reading_set" || groupType === "general"
          ? groupType
          : "calculation_set",
      sourceAttachmentId: scan.images[0]?.attachmentId || null
    });
  }
  const autoCreatedGroupId = shouldCreateGroup ? targetGroup?.id : null;

  const results = [];
  for (const candidate of selected) {
    if (candidate.importedQuestionId) {
      const question = preparedTags.length
        ? repository.mergeNormalizedQuestionTags(
            candidate.importedQuestionId,
            preparedTags
          )
        : repository.getQuestion(candidate.importedQuestionId);
      results.push({
        candidateId: candidate.id,
        status: "already_imported",
        questionId: candidate.importedQuestionId,
        tags: question?.tags || []
      });
      continue;
    }
    const expectedVersion =
      versionMap[String(candidate.id)] ?? candidate.version;
    if (Number(expectedVersion) !== Number(candidate.version)) {
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode: "CANDIDATE_VERSION_CONFLICT",
        error: "候选题版本已变化，请刷新后重试",
        tags: []
      });
      continue;
    }
    if (candidate.analysisStatus !== "succeeded") {
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode: "CANDIDATE_ANALYSIS_REQUIRED",
        error: "候选题尚未完成分析",
        tags: []
      });
      continue;
    }
    if (candidate.reviewStatus !== "confirmed") {
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode: "CANDIDATE_NOT_CONFIRMED",
        error: "候选题尚未确认，不能导入题库",
        tags: []
      });
      continue;
    }
    if (candidate.unresolvedBlockerCount > 0 || !candidate.canImport) {
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode:
          candidate.unresolvedBlockerCount > 0
            ? "CANDIDATE_HAS_BLOCKERS"
            : "CANDIDATE_NOT_IMPORTABLE",
        error:
          candidate.unresolvedBlockerCount > 0
            ? "候选题还有未解决的阻塞问题"
            : "候选题内容不满足导入条件",
        tags: []
      });
      continue;
    }
    if (!String(candidate.text || "").trim()) {
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode: "CANDIDATE_CONTENT_REQUIRED",
        error: "题干为空",
        tags: []
      });
      continue;
    }
    let attachment = null;
    let answerAttachment = null;
    try {
      const context = repository.getQuestionScanImageContext(
        scanId,
        candidate.id
      );
      if (!context) throw new Error("扫描图片不存在");
      attachment = await createCandidateAttachment({
        repository,
        attachmentStore,
        context,
        candidate
      });
      if (
        candidate.calculationLayout === "vertical" ||
        candidate.parts?.some(
          (part) => part.calculationLayout === "vertical"
        )
      ) {
        answerAttachment = await createCandidateAttachment({
          repository,
          attachmentStore,
          context,
          candidate,
          kind: "answer"
        });
      }
      const parts = (
        candidate.parts?.length
          ? candidate.parts
          : [
              {
                label: "小问 1",
                prompt: candidate.text,
                studentAnswer: candidate.studentAnswer,
                suggestedAnswer: candidate.suggestedAnswer,
                answerType: "auto",
                pendingReasons: candidate.pendingReasons,
                answerSource: "system_suggested"
              }
            ]
      ).map((part, index) => ({
        label: part.label || `小问 ${index + 1}`,
        prompt: part.prompt || (index === 0 ? candidate.text : ""),
        studentAnswer: part.studentAnswer || "",
        answerType: part.answerType || "auto",
        comparisonRule: "auto",
        calculationLayout: part.calculationLayout || null,
        acceptedAnswers: splitAcceptedAnswers(part.suggestedAnswer)
      }));
      const studentAnswer = parts
        .map((part) => part.studentAnswer)
        .filter(Boolean)
        .join("；");
      const suggestedAnswer = parts
        .map((part) => part.acceptedAnswers[0] || "")
        .filter(Boolean)
        .join("；");
      const imported = repository.importQuestionScanCandidate({
        scanId,
        candidateId: candidate.id,
        input: {
          question: candidate.text,
          studentAnswer,
          correctAnswer: suggestedAnswer,
          analysis: candidate.solutionThought || "",
          solutionSteps: candidate.solutionSteps || [],
          knowledgePoint: "",
          errorType: candidate.suspectedWrong ? "扫描识别待确认" : "",
          attachmentIds: [],
          sourceRegion: context.region,
          parts
        },
        evidenceAttachmentIds: [
          attachment.id,
          ...(answerAttachment ? [answerAttachment.id] : [])
        ],
        questionType: candidate.questionType,
        calculationLayout: candidate.calculationLayout,
        completenessStatus: "confirmed",
        answerPending: false,
        suspectedWrong: candidate.suspectedWrong,
        options: candidate.options,
        normalizedTags: preparedTags,
        expectedVersion,
        importBatchId: batch?.id || null,
        sourceAttachmentId: context.attachmentId,
        pageNo: context.pageNo || candidate.pageNo || 1
      });
      if (imported.alreadyImported) {
        for (const created of [attachment, answerAttachment].filter(Boolean)) {
          const removed = repository.deleteUnboundAttachment(created.id);
          if (removed.deleted) {
            repository.removeAttachmentFiles(
              removed.storageKeys || [removed.storageKey]
            );
          }
        }
        results.push({
          candidateId: candidate.id,
          status: "already_imported",
          questionId: imported.question.id,
          tags: imported.question.tags || []
        });
        continue;
      }
      if (targetGroup) {
        repository.addQuestionGroupItems(targetGroup.id, [
          imported.question.id
        ]);
        targetGroup = repository.getQuestionGroup(targetGroup.id);
      }
      results.push({
        candidateId: candidate.id,
        status: "imported",
        questionId: imported.question.id,
        groupId: targetGroup?.id || null,
        groupPosition:
          targetGroup?.questions.find(
            (question) => question.id === imported.question.id
          )?.groupPosition || null,
        tags: imported.question.tags || []
      });
    } catch (error) {
      for (const created of [attachment, answerAttachment].filter(Boolean)) {
        try {
          const removed = repository.deleteUnboundAttachment(created.id);
          if (removed.deleted) {
            repository.removeAttachmentFiles(
              removed.storageKeys || [removed.storageKey]
            );
          }
        } catch {
          // A retained attachment can be removed by the next cleanup pass.
        }
      }
      results.push({
        candidateId: candidate.id,
        status: "failed",
        errorCode: error?.code || "IMPORT_FAILED",
        error: error.message || "导入失败",
        tags: []
      });
    }
  }
  if (
    autoCreatedGroupId &&
    !results.some((item) => item.status === "imported")
  ) {
    repository.deleteQuestionGroup(autoCreatedGroupId);
    targetGroup = null;
  }
  const updated = repository.getQuestionScan(scanId);
  const response = {
    scan: updated,
    successCount: results.filter(
      (item) => item.status === "imported" || item.status === "already_imported"
    ).length,
    failedCount: results.filter((item) => item.status === "failed").length,
    results
  };
  if (batch) {
    repository.completeQuestionScanImportBatch({
      batchId: batch.id,
      response,
      items: results,
      status: "completed"
    });
    return {
      ...response,
      batchId: batch.id,
      replayed: false
    };
  }
  return response;
}
