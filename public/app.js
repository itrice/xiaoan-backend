import { createRequestKey } from "./request-key.js";
import {
  normalizeSettingsSubpage,
  parseSettingsRoute
} from "./settings-route.js";
import {
  clampPage,
  getPageSize,
  pageForFirstItem,
  paginationWindow
} from "./pagination.js";
import {
  filterMistakes,
  matchingMistakeParts,
  normalizeSearchTerms
} from "./mistake-search.js";
import {
  REVIEW_AUTO_ADVANCE_DELAY_MS,
  reviewNavigationBoundaries,
  reviewNavigationTarget,
  reviewQueueIndex,
  reviewResultStatus,
  reviewResultTitle,
  reviewShouldAutoAdvance
} from "./review-flow.js";
import {
  calendarGridItems,
  formatDayDetailTitle,
  formatMonthLabel,
  monthKeyOf,
  shiftMonthKey
} from "./feedback-calendar.js";
import {
  VOCAB_AUDIO_SUBJECTS,
  buildVocabGradePlan,
  matchVocabVoice,
  vocabAudioUrl,
  vocabSpeechLang
} from "./vocab-garden.js";
import {
  buildVocabLearnSections,
  buildVocabReviewGroups,
  chunkVocabReviews,
  lessonPageTarget,
  normalizeVocabSelection,
  readVocabModuleSelection,
  unitPageTarget,
  writeVocabModuleSelection
} from "./vocab-module.js";

// 绘制层色值：仅用于遮罩与裁剪画布底色，取值来自 styles.css 既定基线。
const OVERLAY_SHADE_COLOR = "#111827";
const CROP_CANVAS_COLOR = "#132019";

const state = {
  student: null,
  knowledgePoints: [],
  dashboard: null,
  home: null,
  mistakes: [],
  knowledge: [],
  knowledgeBase: null,
  curriculum: null,
  curriculumUnmapped: null,
  curriculumPreview: null,
  curriculumResult: null,
  curriculumChoices: {},
  curriculumConfirmSplits: false,
  curriculumConfirmUnmapped: false,
  curriculumConfirmCrossGrade: false,
  curriculumGradeReason: "",
  curriculumStudentId: null,
  curriculumDialogData: null,
  curriculumStage: "preview",
  curriculumTrigger: null,
  settingsSubpage: null,
  settingsSubject: "math",
  family: {
    currentStudentId: null,
    students: [],
    subjectBooks: {},
    loaded: false,
    loading: false,
    error: "",
    switching: false
  },
  familyAudit: [],
  subjectSettings: {
    studentId: null,
    data: null,
    loading: false,
    request: 0,
    error: ""
  },
  curriculumHistory: [],
  curriculumHistoryMistake: null,
  feedback: null,
  feedbackCalendarMonth: null,
  dayDetailDate: null,
  dayDetailTrigger: null,
  knowledgeSearch: null,
  knowledgeSearchRequest: 0,
  vocab: {
    subject: "chinese",
    request: 0,
    catalog: null,
    textbookOptions: { chinese: null, english: null },
    trainingBooks: null,
    trainingPlan: null,
    chineseTrainingPlan: null,
    selection: { unitId: null, lessonId: null },
    library: {
      request: 0,
      dataRequest: 0,
      loaded: false,
      textbooks: [],
      textbookId: null,
      subject: null,
      pasteUnitId: null,
      page: 1,
      pageSize: 20,
      query: "",
      total: 0,
      units: [],
      occurrences: [],
      itemsById: new Map()
    },
    itemsById: new Map(),
    today: null,
    todayBySubject: { chinese: null, english: null },
    typeIndexBySubject: { chinese: null, english: null },
    typeIndexRequests: { chinese: null, english: null },
    settings: null,
    moduleTab: "learn",
    learnRows: [],
    learnKey: "",
    learnBannerTimer: null,
    reviewStatus: "active",
    reviewByStatus: { active: null, mastered: null },
    reviewLoading: false,
    reviewRequest: 0,
    dictation: null,
    dictationPhase: "idle",
    gradingIndex: 0,
    grading: [],
    result: null,
    submitting: false
  },
  scanTask: null,
  scanId: null,
  scanOcrBoxesBlocks: [],
  scanOcrBoxesSelection: new Set(),
  scanOcrBoxesMode: "single",
  scanOcrBoxesFocusedId: null,
  scanOcrBoxesDrag: null,
  scanOcrBoxesAttachmentId: null,
  scanOcrBoxesOcr: null,
  scanOcrBoxesBusy: false,
  filter: "all",
  mistakeQuery: "",
  mistakeSearchTimer: null,
  mistakePage: 1,
  mistakePageSize: getPageSize(window.innerWidth),
  review: null,
  reviewSessionId: null,
  reviewAttemptsThisSession: 0,
  reviewQueue: [],
  reviewDrafts: new Map(),
  reviewSubmitted: false,
  reviewAutoAdvanceTimer: null,
  reviewFocusMode: false,
  reviewFocusScrollY: 0,
  reviewFocusInert: null,
  reviewHintLevel: 0,
  hintRequestKey: null,
  followUpRequestKey: null,
  attemptRequestKey: null,
  entryChoiceTrigger: null,
  entryPhotoPickerActive: false,
  entryPhotoCancelGuard: false,
  addDialogReturnToEntryChoice: false,
  dialogMode: "create",
  editingMistakeId: null,
  editSubmissionKey: null,
  dialogAttachments: [],
  newAttachmentIds: new Set(),
  originalPreviewIds: new Set(),
  ocrAttachmentId: null,
  cropEditor: null,
  imageUploads: 0,
  lastDiagnosis: null,
  busy: false,
  diagnosisRequest: 0
};

const viewLabels = {
  home: "今日学习",
  review: "开始复习",
  scan: "拍照选题",
  mistakes: "题库",
  feedback: "学习反馈",
  knowledge: "知识点地图",
  chinese: "语文",
  english: "英语",
  settings: "系统配置"
};

const statusLabels = {
  new: "待复习",
  practicing: "练习中",
  mastered: "已掌握",
  relearning: "需巩固"
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [
  ...root.querySelectorAll(selector)
];

const cropEditorElement = $("#crop-editor");
if (cropEditorElement?.closest("dialog")) {
  document.body.append(cropEditorElement);
}

function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function appendHighlightedText(target, text, terms) {
  const value = String(text || "");
  if (!value) return;
  const cleaned = terms
    .map((term) => String(term).trim())
    .filter(Boolean);
  if (!cleaned.length) {
    target.append(document.createTextNode(value));
    return;
  }
  const pattern = new RegExp(
    `(${cleaned.map(escapeRegExp).join("|")})`,
    "gi"
  );
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index > cursor) {
      target.append(document.createTextNode(value.slice(cursor, match.index)));
    }
    target.append(createElement("mark", "mistake-search-hit", match[0]));
    cursor = match.index + match[0].length;
  }
  if (cursor < value.length) {
    target.append(document.createTextNode(value.slice(cursor)));
  }
}

function readableText(value) {
  if (typeof value === "string") {
    const text = value.trim();
    return /^\[object [A-Za-z]+\][。.]?$/.test(text) ? "" : text;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(readableText).filter(Boolean).join("；");
  }
  if (value && typeof value === "object") {
    const partNo = Number(value.partNo ?? value.part ?? value.partNumber);
    const hasPartNo = Number.isInteger(partNo) && partNo > 0;
    for (const key of [
      "message",
      "text",
      "description",
      "detail",
      "reason",
      "summary",
      "content",
      "assessment",
      "value"
    ]) {
      const text = readableText(value[key]);
      if (text) return hasPartNo ? `第 ${partNo} 小问：${text}` : text;
    }
    return hasPartNo ? `第 ${partNo} 小问` : "";
  }
  return "";
}

function displayQuestion(mistake) {
  const text = String(mistake?.question || "").trim();
  if (text) return text;
  return mistake?.attachments?.length ? "请查看题目图片" : "";
}

function createAttachmentImage(attachment, className = "") {
  const image = document.createElement("img");
  image.src = attachment.displayUrl || attachment.url;
  image.alt = attachment.hasCrop ? "已裁剪的题目图片" : "题目图片";
  image.loading = "lazy";
  image.decoding = "async";
  if (className) image.className = className;
  return image;
}

async function api(path, options = {}) {
  const { headers, ...requestOptions } = options;
  const response = await fetch(path, {
    ...requestOptions,
    headers: {
      "Content-Type": "application/json",
      ...(headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "请求失败，请稍后再试");
    error.status = response.status;
    error.code = data.code || "";
    throw error;
  }
  return data;
}

function isMissingUpdateRoute(error) {
  return (
    error?.code === "ROUTE_NOT_FOUND" ||
    error?.message === "接口不存在" ||
    error?.status === 405
  );
}

async function submitMistakeUpdate(id, data, idempotencyKey) {
  const mistakeId = Number(id);
  if (!Number.isSafeInteger(mistakeId) || mistakeId <= 0) {
    const error = new Error("题目编号无效，请刷新页面后重试。");
    error.code = "MISTAKE_ID_INVALID";
    throw error;
  }
  const request = {
    headers: {
      "Idempotency-Key": idempotencyKey
    },
    body: JSON.stringify(data)
  };
  try {
    return await api(`/api/mistakes/${mistakeId}/update`, {
      ...request,
      method: "POST"
    });
  } catch (error) {
    const routeMissing = isMissingUpdateRoute(error);
    if (!routeMissing) throw error;
    try {
      return await api(`/api/mistakes/${mistakeId}`, {
        ...request,
        method: "PATCH"
      });
    } catch (fallbackError) {
      if (isMissingUpdateRoute(fallbackError)) {
        fallbackError.message =
          "保存接口不可用，服务端版本可能不一致；请刷新页面后重试，仍失败请联系管理员升级。";
        fallbackError.code = "MISTAKE_UPDATE_ROUTE_MISMATCH";
      }
      throw fallbackError;
    }
  }
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_DIALOG_IMAGES = 6;
const MIN_CROP_SIZE_PX = 28;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function setImageUploadStatus(message, isError = false) {
  const status = $("#image-upload-status");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

async function uploadAttachment(file) {
  const response = await fetch("/api/attachments?kind=question", {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-Original-Name": encodeURIComponent(file.name || "")
    },
    body: file
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "图片上传失败");
  }
  return data;
}

async function uploadImageFiles(fileList, { autoCrop = true } = {}) {
  const files = [...(fileList || [])];
  const images = files.filter(
    (file) => !file.type || String(file.type).startsWith("image/")
  );
  if (!images.length) {
    showToast("没有找到可用的图片", true);
    return;
  }
  let lastUploaded = null;
  for (const file of images) {
    if (state.dialogAttachments.length >= MAX_DIALOG_IMAGES) {
      showToast(`每道题最多添加 ${MAX_DIALOG_IMAGES} 张图片`, true);
      break;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showToast("单张图片不能超过 8 MB", true);
      continue;
    }
    if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
      showToast("仅支持 JPG、PNG 或 WebP 图片", true);
      continue;
    }
    state.imageUploads += 1;
    setImageUploadStatus("正在上传图片…");
    try {
      const attachment = await uploadAttachment(file);
      state.dialogAttachments.push(attachment);
      state.newAttachmentIds.add(attachment.id);
      lastUploaded = attachment;
      renderDialogAttachments();
      setImageUploadStatus(
        `已添加 ${state.dialogAttachments.length} 张图片，保存错题后完成关联。`
      );
    } catch (error) {
      setImageUploadStatus(error.message, true);
      showToast(error.message, true);
    } finally {
      state.imageUploads -= 1;
    }
  }
  if (state.imageUploads === 0 && state.dialogAttachments.length) {
    setImageUploadStatus(
      `已添加 ${state.dialogAttachments.length} 张图片，保存错题后完成关联。`
    );
  }
  if (autoCrop && lastUploaded) {
    openCropEditor(lastUploaded.id);
  }
}

// 取值来源：src/question-bank/scanner.js 的 QUESTION_TYPES，前端仅补中文标签。
const SCAN_QUESTION_TYPES = [
  ["general", "通用题"],
  ["single_choice", "单选题"],
  ["multiple_choice", "多选题"],
  ["true_false", "判断题"],
  ["fill_blank", "填空题"],
  ["short_answer", "简答题"],
  ["proof", "证明题"],
  ["drawing", "作图题"],
  ["composite", "复合题"]
];
const SCAN_PENDING_LABELS = {
  LOW_CONFIDENCE: "OCR 置信度偏低",
  SPLIT_TEXT_BLOCK: "文字块可能被拆分",
  EXTRA_SYMBOL: "发现疑似额外符号",
  FORMULA_UNCERTAIN: "公式信息不足",
  GEOMETRY_UNCERTAIN: "几何关系不足",
  PART_PROMPT_MISSING: "小问文字缺失",
  PART_SPLIT_INFERRED: "按问句自动拆分小问",
  MISSING_SOURCE_BLOCKS: "缺少对应 OCR 字块",
  SUPPLEMENT_IMAGE_REGION: "候选项来自补充图",
  LLM_NOT_CONFIGURED: "文本模型未配置",
  LLM_UNAVAILABLE: "文本模型暂不可用",
  LLM_TIMEOUT: "文本模型超时",
  ANSWER_PENDING: "答案待人工确认",
  BOUNDARY_FROM_RULES: "题目边界由本地规则整理",
  SCAN_DISCOVERY_INVALID_OUTPUT: "题目边界模型结果无效"
};

function scanPendingLabel(reason) {
  return SCAN_PENDING_LABELS[reason] || String(reason || "待确认");
}

function scanCompletenessLabel(candidate) {
  if (candidate.status === "failed") return "识别失败";
  if (candidate.status === "excluded") return "已排除";
  if (candidate.completenessStatus === "incomplete") return "可能残缺";
  if (candidate.completenessStatus === "unknown") return "完整度待确认";
  return "内容完整";
}

function renderScanIntake() {
  const intake = $("#scan-intake");
  const task = $("#scan-task");
  if (intake) intake.hidden = Boolean(state.scanTask);
  if (task) task.hidden = !state.scanTask;
}

function setScanOcrBoxesStatus(message, isError = false) {
  const status = $("#scan-ocr-boxes-status");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function updateScanOcrBoxesConfirmButton() {
  const button = $("#scan-ocr-boxes-confirm");
  if (!button) return;
  const blocks = sortedScanOcrBoxes(state.scanOcrBoxesBlocks);
  const hasSelection =
    state.scanOcrBoxesMode === "single"
      ? Boolean(centralScanOcrBox(blocks))
      : blocks.some((block) =>
          state.scanOcrBoxesSelection.has(String(block.id))
        );
  button.disabled =
    state.scanOcrBoxesBusy ||
    !state.scanOcrBoxesAttachmentId ||
    !hasSelection;
  button.textContent = state.scanOcrBoxesBusy ? "正在分析…" : "确认分析";
}

function resetScanOcrBoxesState() {
  state.scanOcrBoxesBlocks = [];
  state.scanOcrBoxesSelection = new Set();
  state.scanOcrBoxesFocusedId = null;
  state.scanOcrBoxesDrag = null;
  state.scanOcrBoxesAttachmentId = null;
  state.scanOcrBoxesOcr = null;
  state.scanOcrBoxesBusy = false;
  state.scanOcrBoxesMode = "single";
  const singleMode = $(
    'input[name="scan-ocr-boxes-mode"][value="single"]'
  );
  if (singleMode) singleMode.checked = true;
  $("#scan-ocr-boxes-overlay").replaceChildren();
  updateScanOcrBoxesConfirmButton();
}

function sortedScanOcrBoxes(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .filter((block) => {
      const region = block?.region;
      return (
        region &&
        Number(region.width) > 0 &&
        Number(region.height) > 0
      );
    })
    .sort(
      (left, right) =>
        Number(left.region.y) - Number(right.region.y) ||
        Number(left.region.x) - Number(right.region.x)
    );
}

function centralScanOcrBox(blocks) {
  return sortedScanOcrBoxes(blocks).reduce((closest, block) => {
    const centerX = Number(block.region.x) + Number(block.region.width) / 2;
    const centerY = Number(block.region.y) + Number(block.region.height) / 2;
    const distance =
      (centerX - 0.5) * (centerX - 0.5) +
      (centerY - 0.5) * (centerY - 0.5);
    if (!closest || distance < closest.distance) {
      return { block, distance };
    }
    return closest;
  }, null)?.block || null;
}

function appendScanOcrBoxHandles(box, blockId) {
  for (const handle of ["nw", "ne", "sw", "se"]) {
    const resize = createElement("span", "scan-ocr-box-handle");
    resize.dataset.ocrResize = handle;
    resize.dataset.ocrBoxId = blockId;
    box.append(resize);
  }
}

function renderScanOcrBoxDim() {
  const overlay = $("#scan-ocr-boxes-overlay");
  overlay.querySelector(".scan-ocr-box-dim")?.remove();
  const image = $("#scan-ocr-boxes-image");
  if (!image?.getAttribute("src")) return;
  const block =
    state.scanOcrBoxesFocusedId === null
      ? null
      : state.scanOcrBoxesBlocks.find(
          (item) => String(item.id) === String(state.scanOcrBoxesFocusedId)
        );

  const namespace = "http://www.w3.org/2000/svg";
  const maskId = "scan-ocr-box-focus-mask";
  const svg = document.createElementNS(namespace, "svg");
  svg.classList.add("scan-ocr-box-dim");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const definitions = document.createElementNS(namespace, "defs");
  const mask = document.createElementNS(namespace, "mask");
  mask.id = maskId;
  mask.setAttribute("maskUnits", "userSpaceOnUse");
  mask.setAttribute("x", "0");
  mask.setAttribute("y", "0");
  mask.setAttribute("width", "100%");
  mask.setAttribute("height", "100%");

  const maskBackground = document.createElementNS(namespace, "rect");
  maskBackground.setAttribute("width", "100%");
  maskBackground.setAttribute("height", "100%");
  maskBackground.setAttribute("fill", "#fff");
  mask.append(maskBackground);
  if (block?.region) {
    const aperture = document.createElementNS(namespace, "rect");
    aperture.setAttribute("x", `${clampNumber(block.region.x, 0, 1) * 100}%`);
    aperture.setAttribute(
      "y",
      `${clampNumber(block.region.y, 0, 1) * 100}%`
    );
    aperture.setAttribute(
      "width",
      `${clampNumber(block.region.width, 0, 1) * 100}%`
    );
    aperture.setAttribute(
      "height",
      `${clampNumber(block.region.height, 0, 1) * 100}%`
    );
    aperture.setAttribute("rx", "8");
    aperture.setAttribute("ry", "8");
    aperture.setAttribute("fill", "#000");
    mask.append(aperture);
  }

  const shade = document.createElementNS(namespace, "rect");
  shade.setAttribute("width", "100%");
  shade.setAttribute("height", "100%");
  shade.setAttribute("fill", OVERLAY_SHADE_COLOR);
  shade.setAttribute("fill-opacity", "0.22");
  shade.setAttribute("mask", `url(#${maskId})`);
  definitions.append(mask);
  svg.append(definitions, shade);
  overlay.prepend(svg);
}

function paintScanOcrBoxFocus() {
  const overlay = $("#scan-ocr-boxes-overlay");
  const focusedId =
    state.scanOcrBoxesFocusedId === null
      ? null
      : String(state.scanOcrBoxesFocusedId);
  $$(".scan-ocr-box", overlay).forEach((box) => {
    const isFocused = box.dataset.ocrBoxId === focusedId;
    box.classList.toggle("is-focused", isFocused);
    box.querySelectorAll(".scan-ocr-box-handle").forEach((handle) => {
      handle.remove();
    });
    if (isFocused) appendScanOcrBoxHandles(box, box.dataset.ocrBoxId);
  });
  renderScanOcrBoxDim();
}

function setScanOcrBoxFocus(blockId) {
  state.scanOcrBoxesFocusedId =
    blockId === null || blockId === undefined ? null : String(blockId);
  if (state.scanOcrBoxesFocusedId === null) {
    state.scanOcrBoxesDrag = null;
  }
  paintScanOcrBoxFocus();
}

function renderScanOcrBoxes() {
  const overlay = $("#scan-ocr-boxes-overlay");
  overlay.replaceChildren();
  const blocks = sortedScanOcrBoxes(state.scanOcrBoxesBlocks);
  const visible =
    state.scanOcrBoxesMode === "single"
      ? [centralScanOcrBox(blocks)].filter(Boolean)
      : blocks;
  visible.forEach((block, index) => {
    const region = block.region;
    const selected =
      state.scanOcrBoxesMode === "single" ||
      state.scanOcrBoxesSelection.has(block.id);
    const focused = String(state.scanOcrBoxesFocusedId) === String(block.id);
    const box = createElement("div", "scan-ocr-box");
    box.dataset.ocrBoxId = block.id;
    box.tabIndex = 0;
    box.classList.toggle("is-selected", selected);
    box.classList.toggle("is-focused", focused);
    box.setAttribute(
      "aria-label",
      `第 ${index + 1} 题${block.text ? `：${block.text.slice(0, 80)}` : ""}`
    );
    box.style.left = `${clampNumber(Number(region.x) || 0, 0, 1) * 100}%`;
    box.style.top = `${clampNumber(Number(region.y) || 0, 0, 1) * 100}%`;
    box.style.width = `${
      clampNumber(Number(region.width) || 0, 0, 1) * 100
    }%`;
    box.style.height = `${
      clampNumber(Number(region.height) || 0, 0, 1) * 100
    }%`;
    if (state.scanOcrBoxesMode === "multi") {
      const marker = document.createElement("label");
      marker.className = "scan-ocr-box-marker";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.scanOcrBoxesSelection.has(block.id);
      checkbox.dataset.ocrBoxId = block.id;
      marker.append(checkbox, createElement("span", "", String(index + 1)));
      box.append(marker);
    }
    if (focused) appendScanOcrBoxHandles(box, block.id);
    overlay.append(box);
  });
  renderScanOcrBoxDim();
  updateScanOcrBoxesConfirmButton();
}

function moveScanOcrBox(event) {
  const drag = state.scanOcrBoxesDrag;
  if (
    !drag ||
    state.scanOcrBoxesFocusedId !== drag.blockId ||
    !document.hasFocus()
  ) {
    if (drag) state.scanOcrBoxesDrag = null;
    return;
  }
  const image = $("#scan-ocr-boxes-image");
  const block = state.scanOcrBoxesBlocks.find(
    (item) => String(item.id) === String(drag.blockId)
  );
  if (!block || !image) return;
  event.preventDefault();
  const bounds = image.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const dx = (event.clientX - drag.startX) / bounds.width;
  const dy = (event.clientY - drag.startY) / bounds.height;
  const start = drag.region;
  if (drag.type === "move") {
    block.region = {
      x: clampNumber(start.x + dx, 0, 1 - start.width),
      y: clampNumber(start.y + dy, 0, 1 - start.height),
      width: start.width,
      height: start.height
    };
  } else {
    const minWidth = Math.min(0.25, 24 / bounds.width);
    const minHeight = Math.min(0.25, 24 / bounds.height);
    let left = start.x;
    let top = start.y;
    let right = start.x + start.width;
    let bottom = start.y + start.height;
    if (drag.handle.includes("w")) {
      left = clampNumber(start.x + dx, 0, right - minWidth);
    }
    if (drag.handle.includes("e")) {
      right = clampNumber(start.x + start.width + dx, left + minWidth, 1);
    }
    if (drag.handle.includes("n")) {
      top = clampNumber(start.y + dy, 0, bottom - minHeight);
    }
    if (drag.handle.includes("s")) {
      bottom = clampNumber(start.y + start.height + dy, top + minHeight, 1);
    }
    block.region = {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  }
  const box = $$(".scan-ocr-box", $("#scan-ocr-boxes-overlay")).find(
    (item) => item.dataset.ocrBoxId === String(block.id)
  );
  if (box) {
    box.style.left = `${block.region.x * 100}%`;
    box.style.top = `${block.region.y * 100}%`;
    box.style.width = `${block.region.width * 100}%`;
    box.style.height = `${block.region.height * 100}%`;
  }
  renderScanOcrBoxDim();
}

function endScanOcrBoxDrag() {
  state.scanOcrBoxesDrag = null;
}

async function runScanOcrBoxesValidation(file) {
  const panel = $("#scan-ocr-boxes-panel");
  const imageElement = $("#scan-ocr-boxes-image");
  const previousAttachmentId = state.scanOcrBoxesAttachmentId;
  resetScanOcrBoxesState();
  if (previousAttachmentId) {
    api(`/api/attachments/${previousAttachmentId}`, {
      method: "DELETE"
    }).catch(() => {});
  }
  panel.hidden = false;
  setScanOcrBoxesStatus("正在加载图片…");
  if (file.size > MAX_IMAGE_BYTES) {
    setScanOcrBoxesStatus("单张图片不能超过 8 MB", true);
    return;
  }
  if (file.type && !ALLOWED_IMAGE_TYPES.has(file.type)) {
    setScanOcrBoxesStatus("仅支持 JPG、PNG 或 WebP 图片", true);
    return;
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      imageElement.onload = resolve;
      imageElement.onerror = () => reject(new Error("图片加载失败"));
      imageElement.src = objectUrl;
    });
    renderScanOcrBoxDim();
    setScanOcrBoxesStatus("图片已加载，正在识别文字和题目边界…");

    let attachmentId = null;
    try {
      const attachment = await uploadAttachment(file);
      attachmentId = attachment.id;
      state.scanOcrBoxesAttachmentId = attachment.id;
      const result = await api(`/api/attachments/${attachment.id}/ocr-boxes`, {
        method: "POST",
        body: JSON.stringify({})
      });
      state.scanOcrBoxesBlocks = Array.isArray(result.questions)
        ? result.questions
        : [];
      state.scanOcrBoxesFocusedId = null;
      state.scanOcrBoxesSelection = new Set(
        state.scanOcrBoxesBlocks.map((block) => block.id)
      );
      state.scanOcrBoxesOcr = result;
      renderScanOcrBoxes();
      updateScanOcrBoxesConfirmButton();
      const model = result.model || result.engine || "OCR";
      setScanOcrBoxesStatus(
        result.questions?.length
          ? `识别完成 · ${result.questions.length} 道题 · ${result.blocks?.length || 0} 个字块 · ${result.groupingModel || model}`
          : `识别完成，但没有定位到题目 · ${model}`,
        !result.questions?.length
      );
    } catch (error) {
      resetScanOcrBoxesState();
      $("#scan-ocr-boxes-overlay").replaceChildren();
      renderScanOcrBoxDim();
      setScanOcrBoxesStatus(
        error.message || "OCR 识别失败，请重新选择图片",
        true
      );
      if (attachmentId) {
        api(`/api/attachments/${attachmentId}`, { method: "DELETE" }).catch(
          () => {}
        );
      }
    }
  } catch (error) {
    setScanOcrBoxesStatus(error.message || "图片加载失败", true);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function confirmScanOcrBoxes() {
  const attachmentId = state.scanOcrBoxesAttachmentId;
  const blocks = sortedScanOcrBoxes(state.scanOcrBoxesBlocks);
  const selected =
    state.scanOcrBoxesMode === "single"
      ? [centralScanOcrBox(blocks)].filter(Boolean)
      : blocks.filter((block) =>
          state.scanOcrBoxesSelection.has(String(block.id))
        );
  if (!attachmentId || !selected.length || state.scanOcrBoxesBusy) return;
  const ocr = state.scanOcrBoxesOcr;
  if (!ocr) {
    setScanOcrBoxesStatus("OCR 结果已失效，请重新选择图片", true);
    return;
  }

  state.scanOcrBoxesBusy = true;
  updateScanOcrBoxesConfirmButton();
  setScanOcrBoxesStatus(
    `正在分析 ${selected.length} 个题框${state.scanOcrBoxesMode === "multi" ? "，未修改题框将复用 OCR" : ""}…`
  );
  try {
    const result = await api(
      `/api/attachments/${attachmentId}/ocr-boxes/confirm`,
      {
        method: "POST",
        body: JSON.stringify({
          scanMode: state.scanOcrBoxesMode,
          selections: selected.map((question, index) => ({
            groupId: String(question.id),
            questionNo: question.questionNo || index + 1,
            sourceBlockIds: Array.isArray(question.sourceBlockIds)
              ? question.sourceBlockIds
              : [],
            region: { ...question.region }
          })),
          ocr: {
            provider: ocr.provider,
            engine: ocr.engine,
            model: ocr.model,
            version: ocr.version,
            width: ocr.width,
            height: ocr.height,
            blocks: (ocr.blocks || []).map((block) => ({
              id: String(block.id),
              order: block.order,
              text: block.text,
              bbox: block.bbox,
              confidence: block.confidence,
              region: { ...block.region }
            }))
          }
        })
      }
    );
    state.scanTask = result.scan;
    state.scanId = result.scan.id;
    state.scanOcrBoxesAttachmentId = null;
    history.pushState(null, "", `#scan/${result.scan.id}`);
    showView("scan", { updateHash: false });
    renderQuestionScan(result.scan);
    window.setTimeout(() => {
      $("#scan-task").focus({ preventScroll: true });
    }, 40);
    const sourceMessage =
      result.reOcrCount || result.cachedCount
        ? `，复用 ${result.cachedCount || 0} 个，重识别 ${result.reOcrCount || 0} 个`
        : "";
    showToast(
      result.failedCount
        ? `分析完成：成功 ${result.analyzedCount} 道，失败 ${result.failedCount} 道${sourceMessage}`
        : `已分析 ${result.analyzedCount} 道题${sourceMessage}`,
      result.failedCount > 0
    );
  } catch (error) {
    setScanOcrBoxesStatus(error.message, true);
    showToast(error.message, true);
  } finally {
    state.scanOcrBoxesBusy = false;
    updateScanOcrBoxesConfirmButton();
  }
}

function scanCandidateTag(text, className = "") {
  return createElement("span", `tag scan-candidate-tag ${className}`.trim(), text);
}

function scanPartSourceLabel(source) {
  return source === "user_confirmed" ? "用户已修改" : "系统建议";
}

function createScanPartEditor(part, index, total, disabled) {
  const editor = createElement("article", "scan-part-editor");
  editor.dataset.answerSource = part.answerSource || "system_suggested";
  editor.dataset.label = part.label || `小问 ${index + 1}`;
  editor.dataset.confidence =
    part.confidence === null || part.confidence === undefined
      ? ""
      : String(part.confidence);
  editor.dataset.pendingReasons = JSON.stringify(part.pendingReasons || []);

  const head = createElement("div", "scan-part-head");
  head.append(createElement("strong", "scan-part-title", `小问 ${index + 1}`));
  const source = createElement(
    "span",
    "tag scan-part-source",
    scanPartSourceLabel(editor.dataset.answerSource)
  );
  head.append(source);
  const actions = createElement("div", "scan-part-actions");
  for (const [direction, label, text] of [
    [-1, "上移", "↑"],
    [1, "下移", "↓"]
  ]) {
    const button = createElement("button", "text-button", text);
    button.type = "button";
    button.dataset.scanMovePart = String(direction);
    button.dataset.tooltip = label;
    button.setAttribute("aria-label", label);
    button.disabled = disabled || (direction < 0 ? index === 0 : index === total - 1);
    actions.append(button);
  }
  const remove = createElement("button", "text-button danger", "删除");
  remove.type = "button";
  remove.dataset.scanRemovePart = "";
  remove.disabled = disabled || total === 1;
  actions.append(remove);
  head.append(actions);
  editor.append(head);

  const promptLabel = document.createElement("label");
  promptLabel.className = "scan-candidate-field";
  promptLabel.append(createElement("span", "", "小问文字"));
  const prompt = document.createElement("textarea");
  prompt.rows = 2;
  prompt.value = part.prompt || "";
  prompt.dataset.scanPartField = "prompt";
  prompt.disabled = disabled;
  promptLabel.append(prompt);
  editor.append(promptLabel);

  const answers = createElement("div", "scan-part-answer-grid");
  for (const [field, labelText, value] of [
    ["studentAnswer", "学生手写答案", part.studentAnswer],
    [
      "suggestedAnswer",
      editor.dataset.answerSource === "user_confirmed"
        ? "标准答案（用户已修改）"
        : "标准答案（系统建议）",
      part.suggestedAnswer
    ]
  ]) {
    const label = document.createElement("label");
    label.className = "scan-candidate-field";
    label.append(createElement("span", "", labelText));
    const input = document.createElement("textarea");
    input.rows = 2;
    input.value = value || "";
    input.dataset.scanPartField = field;
    input.disabled = disabled;
    label.append(input);
    answers.append(label);
  }
  editor.append(answers);

  const footer = createElement("div", "scan-part-footer");
  const typeLabel = document.createElement("label");
  typeLabel.className = "scan-candidate-field";
  typeLabel.append(createElement("span", "", "答案类型"));
  const type = document.createElement("select");
  type.dataset.scanPartField = "answerType";
  type.disabled = disabled;
  for (const [value, text] of [
    ["auto", "自动判断"],
    ["text", "文字"],
    ["number", "数值"],
    ["fraction", "分数"],
    ["percent", "百分数"],
    ["ratio", "比"]
  ]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    type.append(option);
  }
  type.value = part.answerType || "auto";
  typeLabel.append(type);
  footer.append(typeLabel);
  if (part.confidence !== null && part.confidence !== undefined) {
    footer.append(
      createElement(
        "small",
        "scan-part-meta",
        `OCR 置信度 ${Math.round(Number(part.confidence) * 100)}%`
      )
    );
  }
  editor.append(footer);

  if (part.pendingReasons?.length) {
    editor.append(
      createElement(
        "p",
        "scan-candidate-warning",
        `待确认：${part.pendingReasons.map(scanPendingLabel).join("；")}`
      )
    );
  }
  return editor;
}

function renumberScanPartEditors(card) {
  const editors = $$(".scan-part-editor", card);
  const addPart = $("[data-scan-add-part]", card);
  editors.forEach((editor, index) => {
    $(".scan-part-title", editor).textContent = `小问 ${index + 1}`;
    const moves = $$("[data-scan-move-part]", editor);
    moves[0].disabled = index === 0;
    moves[1].disabled = index === editors.length - 1;
    $("[data-scan-remove-part]", editor).disabled = editors.length === 1;
  });
  if (addPart) {
    addPart.disabled =
      addPart.dataset.locked === "true" || editors.length >= 20;
  }
}

function renderScanCandidate(candidate, task) {
  const discovered = candidate.analysisStage === "discovered";
  const card = createElement(
    "article",
    `scan-candidate${candidate.selected ? " is-selected" : ""}${
      candidate.suspectedWrong ? " is-suspected-wrong" : ""
    }${candidate.status === "excluded" ? " is-excluded" : ""}${
      discovered ? " is-discovered" : ""
    }`
  );
  card.dataset.candidateId = String(candidate.id);

  const head = createElement("div", "scan-candidate-head");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.id = `scan-candidate-${candidate.id}-selected`;
  checkbox.className = "scan-candidate-checkbox";
  checkbox.checked = candidate.selected;
  checkbox.disabled =
    task.status !== "ready" ||
    candidate.status === "failed" ||
    candidate.status === "excluded" ||
    Boolean(candidate.importedQuestionId);
  checkbox.dataset.scanSelectCandidate = String(candidate.id);
  const label = document.createElement("label");
  label.className = "scan-candidate-title";
  label.htmlFor = checkbox.id;
  label.append(
    createElement("strong", "", `第 ${candidate.questionNo} 题`),
    createElement(
      "small",
      "",
      discovered
        ? `临时候选 ${candidate.candidateNo} · OCR 已定位，勾选后再分析小问与答案`
        : `临时候选 ${candidate.candidateNo} · ${
            candidate.text ? candidate.text.slice(0, 34) : "待补充文字"
          }`
    )
  );
  head.append(checkbox, label);

  const tags = createElement("div", "scan-candidate-tags");
  if (discovered) {
    tags.append(scanCandidateTag("待分析", "is-warning"));
  } else {
    tags.append(
      scanCandidateTag(
        scanCompletenessLabel(candidate),
        candidate.completenessStatus === "complete"
          ? "is-complete"
          : "is-warning"
      )
    );
    if (candidate.suspectedWrong) {
      tags.append(scanCandidateTag("疑似错误", "is-wrong"));
    }
    if (candidate.answerPending) {
      tags.append(scanCandidateTag("答案待确认", "is-pending"));
    }
  }
  if (candidate.importedQuestionId) {
    tags.append(scanCandidateTag(`已导入 #${candidate.importedQuestionId}`, "is-complete"));
  }
  if (candidate.manuallySelected) tags.append(scanCandidateTag("手动选择", "is-manual"));
  head.append(tags);
  card.append(head);

  const preview = document.createElement("a");
  preview.className = "scan-candidate-preview";
  preview.href = candidate.imageUrl;
  preview.target = "_blank";
  preview.rel = "noopener";
  preview.setAttribute("aria-label", `查看候选 ${candidate.candidateNo} 大图`);
  const image = document.createElement("img");
  image.src = candidate.imageUrl;
  image.alt = `候选 ${candidate.candidateNo} 的题目区域`;
  image.loading = "lazy";
  preview.append(image);
  card.append(preview);

  if (!discovered && candidate.completenessStatus !== "complete") {
    card.append(
      createElement(
        "p",
        "scan-candidate-warning",
        "内容可能不完整；手动选择时会再次确认。快捷选择不会自动选中。"
      )
    );
  }
  if (candidate.status === "failed") {
    card.append(
      createElement(
        "p",
        "scan-candidate-error",
        candidate.recognitionError || "识别失败，可补充文字后继续人工处理。"
      )
    );
  }
  if (discovered) {
    card.append(
      createElement(
        "p",
        "scan-candidate-note",
        "当前只确认题目范围，不会预判小问或答案。勾选后可逐题分析。"
      )
    );
    const discoveredActions = createElement(
      "div",
      "scan-candidate-actions"
    );
    const exclude = createElement(
      "button",
      "text-button",
      candidate.status === "excluded" ? "恢复候选" : "排除候选"
    );
    exclude.type = "button";
    exclude.dataset.scanExclude = String(candidate.id);
    exclude.disabled =
      task.status !== "ready" || candidate.status === "failed";
    discoveredActions.append(exclude);
    card.append(discoveredActions);
    return card;
  }

  const textLabel = document.createElement("label");
  textLabel.className = "scan-candidate-field";
  textLabel.append(createElement("span", "", "题干文字"));
  const textarea = document.createElement("textarea");
  textarea.rows = 3;
  textarea.value = candidate.text;
  textarea.dataset.scanText = String(candidate.id);
  textarea.disabled =
    task.status !== "ready" ||
    candidate.status === "excluded" ||
    Boolean(candidate.importedQuestionId);
  textLabel.append(textarea);
  card.append(textLabel);

  const typeLabel = document.createElement("label");
  typeLabel.className = "scan-candidate-field";
  typeLabel.append(createElement("span", "", "题型"));
  const typeSelect = document.createElement("select");
  typeSelect.dataset.scanQuestionType = String(candidate.id);
  typeSelect.disabled =
    task.status !== "ready" ||
    candidate.status === "excluded" ||
    Boolean(candidate.importedQuestionId);
  for (const [value, text] of SCAN_QUESTION_TYPES) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    typeSelect.append(option);
  }
  typeSelect.value = candidate.questionType || "general";
  typeLabel.append(typeSelect);
  card.append(typeLabel);

  const partsSection = createElement("section", "scan-parts-editor");
  const partsHead = createElement("div", "scan-parts-head");
  partsHead.append(
    createElement("strong", "", "小问与标准答案"),
    createElement("small", "", "系统建议需核对；修改后的标准答案按分号拆分等价答案。")
  );
  const addPart = createElement("button", "secondary-button compact", "添加小问");
  addPart.type = "button";
  addPart.dataset.scanAddPart = String(candidate.id);
  addPart.dataset.locked = String(
    task.status !== "ready" ||
    candidate.status === "excluded" ||
      Boolean(candidate.importedQuestionId)
  );
  addPart.disabled = addPart.dataset.locked === "true";
  partsHead.append(addPart);
  const partsList = createElement("div", "scan-parts-list");
  const parts =
    candidate.parts?.length
      ? candidate.parts
      : [
          {
            label: "小问 1",
            prompt: candidate.text,
            studentAnswer: candidate.studentAnswer,
            suggestedAnswer: candidate.suggestedAnswer,
            answerType: "auto",
            confidence: candidate.confidence,
            pendingReasons: candidate.pendingReasons,
            answerSource: "system_suggested"
          }
        ];
  parts.forEach((part, index) => {
    partsList.append(
      createScanPartEditor(part, index, parts.length, addPart.disabled)
    );
  });
  partsSection.append(partsHead, partsList);
  card.append(partsSection);
  renumberScanPartEditors(card);

  if (candidate.options?.length) {
    const options = createElement("div", "scan-candidate-options");
    options.append(createElement("strong", "", "识别选项"));
    for (const option of candidate.options) {
      options.append(
        createElement(
          "span",
          "",
          `${option.label ? `${option.label}. ` : ""}${option.text}`
        )
      );
    }
    card.append(options);
  }

  if (candidate.pendingReasons?.length) {
    card.append(
      createElement(
        "p",
        "scan-candidate-warning",
        `待确认：${candidate.pendingReasons.map(scanPendingLabel).join("；")}`
      )
    );
  }

  const region = createElement("div", "scan-region-grid");
  const fields = [
    ["x", "左 %", candidate.region.x * 100],
    ["y", "上 %", candidate.region.y * 100],
    ["width", "宽 %", candidate.region.width * 100],
    ["height", "高 %", candidate.region.height * 100]
  ];
  for (const [key, labelText, value] of fields) {
    const field = document.createElement("label");
    field.append(createElement("span", "", labelText));
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = "100";
    input.step = "1";
    input.value = String(Math.round(value));
    input.dataset.scanRegion = key;
    input.dataset.candidateId = String(candidate.id);
    input.disabled =
      task.status !== "ready" ||
      candidate.status === "excluded" ||
      Boolean(candidate.importedQuestionId);
    field.append(input);
    region.append(field);
  }
  card.append(region);

  const actions = createElement("div", "scan-candidate-actions");
  const save = createElement("button", "secondary-button compact", "保存候选与小问");
  save.type = "button";
  save.dataset.scanSave = String(candidate.id);
  save.disabled =
    task.status !== "ready" ||
    candidate.status === "excluded" ||
    Boolean(candidate.importedQuestionId);
  const exclude = createElement(
    "button",
    "text-button",
    candidate.status === "excluded" ? "恢复候选" : "排除候选"
  );
  exclude.type = "button";
  exclude.dataset.scanExclude = String(candidate.id);
  exclude.disabled =
    task.status !== "ready" ||
    candidate.status === "failed" ||
    Boolean(candidate.importedQuestionId);
  actions.append(save, exclude);
  card.append(actions);
  return card;
}

function renderQuestionScan(task) {
  state.scanTask = task;
  state.scanId = task.id;
  $("#scan-intake").hidden = true;
  $("#scan-task").hidden = false;
  $("#scan-task-id").textContent = String(task.id);
  $("#scan-task-status").textContent =
    task.status === "ready"
      ? task.analysisStage === "discovered"
        ? "待选择题目"
        : task.analysisStage === "partially_analyzed"
          ? "部分已分析"
          : "可选择"
      : task.status === "expired"
        ? "已失效"
        : "识别失败";
  $("#scan-task-message").textContent =
    task.errorMessage ||
    (task.analysisStage === "discovered"
      ? `已定位 ${task.candidateCount} 道题；先勾选需要的题，再逐题分析。`
      : `共 ${task.candidateCount} 道候选；默认不选，当前选择 ${task.selectedCount} 道。`);

  const list = $("#scan-candidate-list");
  list.replaceChildren();
  task.candidates.forEach((candidate) => {
    list.append(renderScanCandidate(candidate, task));
  });
  const hasCandidates = task.candidates.length > 0;
  $("#scan-task-content").hidden = !hasCandidates;
  $("#scan-task-empty").hidden = hasCandidates;
  if (!hasCandidates) {
    $("#scan-task-empty h2").textContent =
      task.status === "expired" ? "扫描任务已失效" : "没有识别到候选题";
    $("#scan-task-empty p").textContent =
      task.errorMessage ||
      "可以重拍、改用手动录入，或返回重新选择图片。";
  }
  $$("[data-scan-action]").forEach((button) => {
    button.disabled = task.status !== "ready";
  });
  const selectWrong = $('[data-scan-action="select_wrong"]');
  if (selectWrong) selectWrong.hidden = task.analysisStage !== "analyzed";
  const selectAll = $('[data-scan-action="select_all"]');
  if (selectAll) {
    selectAll.textContent =
      task.analysisStage === "analyzed" ? "全选完整题" : "全选题目";
  }
  const summary = $("#scan-selection-summary");
  summary.textContent =
    task.status === "expired"
      ? "扫描任务已失效，选择状态只读；请重新扫描。"
      : task.incompleteSelectedCount
        ? `已选 ${task.selectedCount} 道，其中 ${task.incompleteSelectedCount} 道内容可能不完整。`
        : `已选 ${task.selectedCount} 道；未选中的候选不会进入题库。`;
  if (task.selectedDiscoveredCount > 0) {
    summary.textContent = `已选 ${task.selectedCount} 道，其中 ${task.selectedDiscoveredCount} 道等待逐题分析。`;
  }
  const analyzeButton = $("#scan-analyze-button");
  analyzeButton.hidden = !task.canAnalyze;
  analyzeButton.disabled = !task.canAnalyze;
  if (task.canAnalyze) {
    analyzeButton.textContent = `分析所选 ${task.selectedDiscoveredCount} 道题`;
  }
  const importButton = $("#scan-import-button");
  importButton.disabled = !task.canImport;
  $("#scan-import-note").textContent =
    task.status === "expired"
      ? "任务已失效，不能再导入；请重新扫描。"
      : task.canAnalyze
        ? "先分析所选题目；分析完成并核对小问、学生答案和标准答案后再导入。"
        : task.canImport
        ? "确认题干、小问、学生答案和标准答案后，点击导入所选题目。"
        : "未选择可导入的候选；未选中的题目不会进入题库。";
  renderScanIntake();
}

async function loadQuestionScan(scanId) {
  const task = await api(`/api/questions/scans/${scanId}`);
  renderQuestionScan(task);
}

async function applyScanSelection(action, candidateId = null) {
  if (!state.scanTask) return;
  try {
    const task = await api(`/api/questions/scans/${state.scanTask.id}/selection`, {
      method: "POST",
      body: JSON.stringify(
        candidateId === null || candidateId === undefined
          ? { action }
          : { action, candidateId }
      )
    });
    renderQuestionScan(task);
  } catch (error) {
    showToast(error.message, true);
    renderQuestionScan(state.scanTask);
  }
}

function scanCandidateInput(candidateId) {
  const card = document.querySelector(
    `.scan-candidate[data-candidate-id="${candidateId}"]`
  );
  if (!card) return null;
  const text = card.querySelector("[data-scan-text]")?.value || "";
  const questionType = card.querySelector("[data-scan-question-type]")?.value || "general";
  const parts = [...card.querySelectorAll(".scan-part-editor")].map(
    (editor, index) => ({
      partNo: index + 1,
      label: editor.dataset.label || `小问 ${index + 1}`,
      prompt:
        editor.querySelector('[data-scan-part-field="prompt"]')?.value || "",
      studentAnswer:
        editor.querySelector('[data-scan-part-field="studentAnswer"]')?.value ||
        "",
      suggestedAnswer:
        editor.querySelector('[data-scan-part-field="suggestedAnswer"]')
          ?.value || "",
      answerType:
        editor.querySelector('[data-scan-part-field="answerType"]')?.value ||
        "auto",
      confidence: editor.dataset.confidence
        ? Number(editor.dataset.confidence)
        : null,
      pendingReasons: JSON.parse(editor.dataset.pendingReasons || "[]"),
      answerSource: editor.dataset.answerSource || "system_suggested"
    })
  );
  const studentAnswer = parts
    .map((part) => part.studentAnswer)
    .filter(Boolean)
    .join("；");
  const suggestedAnswer = parts
    .map((part) => part.suggestedAnswer)
    .filter(Boolean)
    .join("；");
  const region = {};
  card.querySelectorAll("[data-scan-region]").forEach((input) => {
    region[input.dataset.scanRegion] = Number(input.value) / 100;
  });
  return {
    text,
    region,
    questionType,
    studentAnswer,
    suggestedAnswer,
    parts
  };
}

async function saveScanCandidate(candidateId) {
  const input = scanCandidateInput(candidateId);
  if (!input || !state.scanTask) return;
  try {
    const task = await api(
      `/api/questions/scans/${state.scanTask.id}/candidates/${candidateId}`,
      {
        method: "PATCH",
        body: JSON.stringify(input)
      }
    );
    renderQuestionScan(task);
    showToast("候选题目与答案候选已保存");
  } catch (error) {
    showToast(error.message, true);
  }
}

async function analyzeSelectedScanCandidates() {
  if (!state.scanTask) return;
  const selected = state.scanTask.candidates.filter(
    (candidate) =>
      candidate.selected &&
      candidate.analysisStage === "discovered" &&
      !candidate.importedQuestionId
  );
  if (!selected.length) {
    showToast("请先勾选要分析的题目", true);
    return;
  }
  const button = $("#scan-analyze-button");
  setBusy(button, true, `正在分析 1/${selected.length}…`);
  try {
    const result = await api(
      `/api/questions/scans/${state.scanTask.id}/analyze`,
      {
        method: "POST",
        body: JSON.stringify({
          candidateIds: selected.map((candidate) => candidate.id)
        })
      }
    );
    renderQuestionScan(result.scan);
    showToast(
      result.failedCount
        ? `分析完成：成功 ${result.analyzedCount} 道，失败 ${result.failedCount} 道`
        : `已分析 ${result.analyzedCount} 道题，请核对小问和答案`,
      result.failedCount > 0
    );
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
    if (state.scanTask) renderQuestionScan(state.scanTask);
  }
}

async function importSelectedScanCandidates() {
  if (!state.scanTask) return;
  const selected = state.scanTask.candidates.filter(
    (candidate) =>
      candidate.selected &&
      candidate.analysisStage === "analyzed" &&
      !candidate.importedQuestionId
  );
  if (!selected.length) {
    showToast("请先选择要导入的题目", true);
    return;
  }
  const incompleteCount = selected.filter(
    (candidate) => candidate.completenessStatus !== "complete"
  ).length;
  if (
    incompleteCount > 0 &&
    !window.confirm(
      `有 ${incompleteCount} 道题可能不完整，确认仍然导入吗？`
    )
  ) {
    return;
  }
  const button = $("#scan-import-button");
  setBusy(button, true, "正在导入…");
  try {
    for (const candidate of selected) {
      const input = scanCandidateInput(candidate.id);
      if (!input) continue;
      await api(
        `/api/questions/scans/${state.scanTask.id}/candidates/${candidate.id}`,
        {
          method: "PATCH",
          body: JSON.stringify(input)
        }
      );
    }
    const result = await api(
      `/api/questions/scans/${state.scanTask.id}/import`,
      {
        method: "POST",
        body: JSON.stringify({
          candidateIds: selected.map((candidate) => candidate.id),
          confirmIncomplete: incompleteCount > 0
        })
      }
    );
    const importedAll =
      Number(result.successCount) > 0 && Number(result.failedCount) === 0;
    if (importedAll) {
      resetQuestionScan();
    } else {
      renderQuestionScan(result.scan);
    }
    showToast(
      result.failedCount
        ? `导入完成：成功 ${result.successCount} 道，失败 ${result.failedCount} 道`
        : `已导入 ${result.successCount} 道题`,
      result.failedCount > 0
    );
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
    if (state.scanTask) {
      button.disabled = !state.scanTask.canImport;
    }
  }
}

async function toggleScanCandidateExcluded(candidateId) {
  if (!state.scanTask) return;
  const candidate = state.scanTask.candidates.find(
    (item) => item.id === candidateId
  );
  if (!candidate) return;
  try {
    const task = await api(
      `/api/questions/scans/${state.scanTask.id}/candidates/${candidateId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ excluded: candidate.status !== "excluded" })
      }
    );
    renderQuestionScan(task);
  } catch (error) {
    showToast(error.message, true);
  }
}

function resetQuestionScan() {
  resetScanOcrBoxesState();
  state.scanTask = null;
  state.scanId = null;
  history.replaceState(null, "", "#scan");
  const image = $("#scan-ocr-boxes-image");
  if (image) image.removeAttribute("src");
  const panel = $("#scan-ocr-boxes-panel");
  if (panel) panel.hidden = true;
  setScanOcrBoxesStatus("");
  const status = $("#scan-status");
  if (status) {
    status.textContent =
      "请选择或拍摄一张作业图片；内部 OCR 不可用时仍可改用手动录入。";
  }
  $("#scan-task").hidden = true;
  $("#scan-intake").hidden = false;
  $("#scan-task-empty").hidden = true;
  renderScanIntake();
  window.requestAnimationFrame(() => {
    $("#scan-intake").scrollIntoView({ block: "start" });
  });
}

async function removeDialogAttachment(id) {
  if (state.cropEditor?.attachmentId === id) closeCropEditor();
  state.originalPreviewIds.delete(id);
  state.dialogAttachments = state.dialogAttachments.filter(
    (attachment) => attachment.id !== id
  );
  if (state.ocrAttachmentId === id) {
    state.ocrAttachmentId = null;
    $("#ocr-panel").hidden = true;
    $("#ocr-candidate").hidden = true;
  }
  if (state.newAttachmentIds.delete(id)) {
    try {
      await api(`/api/attachments/${id}`, { method: "DELETE" });
    } catch {
      // The startup GC will remove an unreferenced file if this request fails.
    }
  }
  renderDialogAttachments();
}

function renderDialogAttachments() {
  const list = $("#attachment-list");
  list.replaceChildren();
  state.dialogAttachments.forEach((attachment, index) => {
    const card = createElement("article", "attachment-card");
    const thumb = createElement("button", "attachment-thumb");
    thumb.type = "button";
    thumb.dataset.previewAttachment = String(attachment.id);
    thumb.setAttribute("aria-label", `查看题目图片 ${index + 1} 大图`);
    thumb.title = "查看大图";
    const showOriginal = state.originalPreviewIds.has(attachment.id);
    thumb.append(
      createAttachmentImage({
        ...attachment,
        displayUrl: showOriginal ? attachment.originalUrl : attachment.displayUrl
      })
    );
    const body = createElement("div", "attachment-card-body");
    body.append(
      createElement("strong", "", `题目图片 ${index + 1}`),
      createElement(
        "small",
        "",
        `${Math.max(1, Math.round(attachment.byteSize / 1024))} KB${
          attachment.hasCrop ? " · 已裁剪" : " · 原图"
        }`
      )
    );
    const actions = createElement("div", "attachment-card-actions");
    const crop = createElement(
      "button",
      "text-button",
      attachment.hasCrop ? "重新裁剪" : "裁剪"
    );
    crop.type = "button";
    crop.dataset.cropAttachment = String(attachment.id);
    if (attachment.hasCrop) {
      const original = createElement(
        "button",
        "text-button",
        showOriginal ? "查看裁剪" : "查看原图"
      );
      original.type = "button";
      original.dataset.toggleOriginalAttachment = String(attachment.id);
      actions.append(original);
    }
    const extract = createElement("button", "text-button", "识别文字");
    extract.type = "button";
    extract.dataset.extractAttachment = String(attachment.id);
    const remove = createElement("button", "text-button danger", "移除");
    remove.type = "button";
    remove.dataset.removeAttachment = String(attachment.id);
    actions.prepend(crop);
    actions.append(extract, remove);
    body.append(actions);
    card.append(thumb, body);
    list.append(card);
  });
  if (!state.dialogAttachments.length) {
    setImageUploadStatus(
      "支持 JPG、PNG、WebP；单张不超过 8 MB，每道题最多 6 张。"
    );
  }
}

function findDialogAttachment(id) {
  return state.dialogAttachments.find((attachment) => attachment.id === id) || null;
}

function findCropAttachment(id) {
  return (
    state.dialogAttachments.find((attachment) => attachment.id === id) || null
  );
}

function openAttachmentPreview(attachmentId) {
  const attachment = findDialogAttachment(attachmentId);
  if (!attachment) return;
  const url = state.originalPreviewIds.has(attachmentId)
    ? attachment.originalUrl || attachment.url
    : attachment.displayUrl || attachment.originalUrl || attachment.url;
  window.open(url, "_blank", "noopener,noreferrer");
}

function replaceCropAttachment(updated) {
  const index = state.dialogAttachments.findIndex(
    (attachment) => attachment.id === updated.id
  );
  if (index >= 0) state.dialogAttachments[index] = updated;
}

function renderCropAttachmentList() {
  renderDialogAttachments();
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function rotatedSourceDimensions(attachment, rotation) {
  const sourceWidth = Number(
    attachment?.crop?.sourceWidth || attachment?.width || 0
  );
  const sourceHeight = Number(
    attachment?.crop?.sourceHeight || attachment?.height || 0
  );
  return {
    sourceWidth,
    sourceHeight,
    width: rotation === 90 || rotation === 270 ? sourceHeight : sourceWidth,
    height: rotation === 90 || rotation === 270 ? sourceWidth : sourceHeight
  };
}

function selectionForAttachment(attachment, rotation) {
  const dimensions = rotatedSourceDimensions(attachment, rotation);
  if (attachment?.crop) {
    return {
      x: clampNumber(Number(attachment.crop.x) / dimensions.width, 0, 1),
      y: clampNumber(Number(attachment.crop.y) / dimensions.height, 0, 1),
      width: clampNumber(Number(attachment.crop.width) / dimensions.width, 0.01, 1),
      height: clampNumber(Number(attachment.crop.height) / dimensions.height, 0.01, 1)
    };
  }
  return { x: 0.04, y: 0.04, width: 0.92, height: 0.92 };
}

function setCropStatus(message, isError = false) {
  const status = $("#crop-status");
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function renderCropSelection() {
  const editor = state.cropEditor;
  if (!editor?.image) return;
  const selection = editor.selection;
  const element = $("#crop-selection");
  element.style.left = `${selection.x * editor.displayWidth}px`;
  element.style.top = `${selection.y * editor.displayHeight}px`;
  element.style.width = `${selection.width * editor.displayWidth}px`;
  element.style.height = `${selection.height * editor.displayHeight}px`;
  const width = Math.max(1, Math.round(selection.width * editor.rotatedWidth));
  const height = Math.max(1, Math.round(selection.height * editor.rotatedHeight));
  setCropStatus(
    `原图 ${editor.sourceWidth} × ${editor.sourceHeight}，当前裁剪区域 ${width} × ${height}。`
  );
}

function renderCropEditor() {
  const editor = state.cropEditor;
  if (!editor?.image) return;
  const canvas = $("#crop-canvas");
  const panel = $(".crop-editor-panel");
  const maxWidth = Math.max(260, Math.min(900, (panel?.clientWidth || 900) - 42));
  const maxHeight = Math.max(220, Math.min(window.innerHeight * 0.58, 580));
  const sourceWidth = editor.image.naturalWidth;
  const sourceHeight = editor.image.naturalHeight;
  const rotatedWidth = editor.rotation === 90 || editor.rotation === 270
    ? sourceHeight
    : sourceWidth;
  const rotatedHeight = editor.rotation === 90 || editor.rotation === 270
    ? sourceWidth
    : sourceHeight;
  const scale = Math.min(
    1,
    maxWidth / Math.max(1, rotatedWidth),
    maxHeight / Math.max(1, rotatedHeight)
  );
  const displayWidth = Math.max(1, Math.round(rotatedWidth * scale));
  const displayHeight = Math.max(1, Math.round(rotatedHeight * scale));
  canvas.width = displayWidth;
  canvas.height = displayHeight;
  canvas.style.width = `${displayWidth}px`;
  canvas.style.height = `${displayHeight}px`;

  const context = canvas.getContext("2d");
  context.clearRect(0, 0, displayWidth, displayHeight);
  context.fillStyle = CROP_CANVAS_COLOR;
  context.fillRect(0, 0, displayWidth, displayHeight);
  context.save();
  context.translate(displayWidth / 2, displayHeight / 2);
  context.rotate((editor.rotation * Math.PI) / 180);
  context.drawImage(
    editor.image,
    -(sourceWidth * scale) / 2,
    -(sourceHeight * scale) / 2,
    sourceWidth * scale,
    sourceHeight * scale
  );
  context.restore();

  editor.sourceWidth = sourceWidth;
  editor.sourceHeight = sourceHeight;
  editor.rotatedWidth = rotatedWidth;
  editor.rotatedHeight = rotatedHeight;
  editor.displayWidth = displayWidth;
  editor.displayHeight = displayHeight;
  editor.scale = scale;
  renderCropSelection();
}

function startCropDrag(event) {
  const editor = state.cropEditor;
  if (!editor?.image || (event.pointerType === "mouse" && event.button !== 0)) {
    return;
  }
  const selection = event.target.closest("#crop-selection");
  if (!selection) return;
  event.preventDefault();
  const handle = event.target.closest("[data-crop-handle]");
  editor.drag = {
    pointerId: event.pointerId,
    handle: handle?.dataset.cropHandle || "move",
    startX: event.clientX,
    startY: event.clientY,
    selection: { ...editor.selection }
  };
  try {
    selection.setPointerCapture(event.pointerId);
  } catch {
    // Document-level pointermove still handles browsers without capture.
  }
}

function moveCropDrag(event) {
  const editor = state.cropEditor;
  if (!editor?.drag || editor.drag.pointerId !== event.pointerId) return;
  event.preventDefault();
  const drag = editor.drag;
  const dx = (event.clientX - drag.startX) / editor.displayWidth;
  const dy = (event.clientY - drag.startY) / editor.displayHeight;
  const start = drag.selection;
  const minWidth = Math.min(1, MIN_CROP_SIZE_PX / editor.displayWidth);
  const minHeight = Math.min(1, MIN_CROP_SIZE_PX / editor.displayHeight);

  if (drag.handle === "move") {
    editor.selection = {
      x: clampNumber(start.x + dx, 0, 1 - start.width),
      y: clampNumber(start.y + dy, 0, 1 - start.height),
      width: start.width,
      height: start.height
    };
  } else {
    let left = start.x;
    let top = start.y;
    let right = start.x + start.width;
    let bottom = start.y + start.height;
    if (drag.handle.includes("w")) {
      left = clampNumber(start.x + dx, 0, right - minWidth);
    }
    if (drag.handle.includes("e")) {
      right = clampNumber(start.x + start.width + dx, left + minWidth, 1);
    }
    if (drag.handle.includes("n")) {
      top = clampNumber(start.y + dy, 0, bottom - minHeight);
    }
    if (drag.handle.includes("s")) {
      bottom = clampNumber(start.y + start.height + dy, top + minHeight, 1);
    }
    editor.selection = {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top
    };
  }
  renderCropSelection();
}

function endCropDrag(event) {
  const editor = state.cropEditor;
  if (!editor?.drag || editor.drag.pointerId !== event.pointerId) return;
  editor.drag = null;
  const selection = $("#crop-selection");
  try {
    selection.releasePointerCapture(event.pointerId);
  } catch {
    // The pointer may already have been released.
  }
}

function rotateCropEditor() {
  const editor = state.cropEditor;
  if (!editor?.image) return;
  const selection = editor.selection;
  editor.selection = {
    x: 1 - (selection.y + selection.height),
    y: selection.x,
    width: selection.height,
    height: selection.width
  };
  editor.rotation = (editor.rotation + 90) % 360;
  renderCropEditor();
}

function resetCropEditor() {
  const editor = state.cropEditor;
  if (!editor?.image) return;
  editor.rotation = 0;
  editor.selection = { x: 0.01, y: 0.01, width: 0.98, height: 0.98 };
  renderCropEditor();
}

function openCropEditor(attachmentId) {
  const attachment = findCropAttachment(attachmentId);
  if (!attachment) return;
  closeCropEditor();
  const rotation = Number(attachment.crop?.rotation || 0);
  const editor = {
    attachmentId,
    attachment,
    image: null,
    rotation,
    selection: selectionForAttachment(attachment, rotation),
    drag: null,
    sourceWidth: 0,
    sourceHeight: 0,
    rotatedWidth: 0,
    rotatedHeight: 0,
    displayWidth: 0,
    displayHeight: 0,
    scale: 1
  };
  state.cropEditor = editor;
  const cropDialog = $("#crop-editor");
  if (!cropDialog.open) cropDialog.showModal();
  $("#restore-original-button").hidden = !attachment.hasCrop;
  setCropStatus("正在加载原图…");
  const image = new Image();
  image.decoding = "async";
  image.onload = () => {
    if (state.cropEditor !== editor) return;
    editor.image = image;
    renderCropEditor();
    $("#close-crop-editor-button").focus();
  };
  image.onerror = () => {
    if (state.cropEditor !== editor) return;
    setCropStatus("原图加载失败，请取消后重试。", true);
  };
  image.src = attachment.originalUrl || attachment.url;
}

function closeCropEditor() {
  const editor = state.cropEditor;
  state.cropEditor = null;
  if (editor?.image) editor.image.src = "";
  const cropDialog = $("#crop-editor");
  if (cropDialog.open) cropDialog.close();
  $("#crop-status").textContent = "";
  $("#crop-status").classList.remove("is-error");
}

function cancelCropEditor() {
  closeCropEditor();
}

function toggleOriginalPreview(attachmentId) {
  if (state.originalPreviewIds.has(attachmentId)) {
    state.originalPreviewIds.delete(attachmentId);
  } else {
    state.originalPreviewIds.add(attachmentId);
  }
  renderDialogAttachments();
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("浏览器无法生成裁剪图片"));
      },
      type,
      quality
    );
  });
}

async function createCropBlob(canvas, preferredMime) {
  const attempts = [];
  if (ALLOWED_IMAGE_TYPES.has(preferredMime)) {
    attempts.push([
      preferredMime,
      preferredMime === "image/jpeg" ? 0.95 : undefined
    ]);
  }
  if (preferredMime !== "image/jpeg") {
    attempts.push(["image/jpeg", 0.92], ["image/jpeg", 0.8]);
  }
  for (const [type, quality] of attempts) {
    const blob = await canvasToBlob(canvas, type, quality);
    if (blob.size <= MAX_IMAGE_BYTES) return blob;
  }
  throw new Error("裁剪后的图片超过 8 MB，请缩小裁剪区域后重试");
}

async function applyCropEditor() {
  const editor = state.cropEditor;
  if (!editor?.image) return;
  const button = $("#apply-crop-button");
  const sourceWidth = editor.image.naturalWidth;
  const sourceHeight = editor.image.naturalHeight;
  const rotatedWidth = editor.rotation === 90 || editor.rotation === 270
    ? sourceHeight
    : sourceWidth;
  const rotatedHeight = editor.rotation === 90 || editor.rotation === 270
    ? sourceWidth
    : sourceHeight;
  const selection = editor.selection;
  const cropX = clampNumber(
    Math.round(selection.x * rotatedWidth),
    0,
    Math.max(0, rotatedWidth - 1)
  );
  const cropY = clampNumber(
    Math.round(selection.y * rotatedHeight),
    0,
    Math.max(0, rotatedHeight - 1)
  );
  const cropWidth = clampNumber(
    Math.round(selection.width * rotatedWidth),
    1,
    rotatedWidth - cropX
  );
  const cropHeight = clampNumber(
    Math.round(selection.height * rotatedHeight),
    1,
    rotatedHeight - cropY
  );

  const output = document.createElement("canvas");
  output.width = cropWidth;
  output.height = cropHeight;
  const context = output.getContext("2d");
  context.save();
  context.translate(-cropX, -cropY);
  context.translate(rotatedWidth / 2, rotatedHeight / 2);
  context.rotate((editor.rotation * Math.PI) / 180);
  context.drawImage(
    editor.image,
    -sourceWidth / 2,
    -sourceHeight / 2,
    sourceWidth,
    sourceHeight
  );
  context.restore();

  setBusy(button, true, "正在保存…");
  setCropStatus("正在保存裁剪结果…");
  try {
    const blob = await createCropBlob(output, editor.attachment.mimeType);
    const response = await fetch(`/api/attachments/${editor.attachmentId}/crop`, {
      method: "POST",
      headers: {
        "Content-Type": blob.type,
        "X-Crop-X": String(cropX),
        "X-Crop-Y": String(cropY),
        "X-Crop-Width": String(cropWidth),
        "X-Crop-Height": String(cropHeight),
        "X-Crop-Rotation": String(editor.rotation),
        "X-Crop-Source-Width": String(sourceWidth),
        "X-Crop-Source-Height": String(sourceHeight)
      },
      body: blob
    });
    const updated = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(updated.error || "裁剪图片保存失败");
    }
    replaceCropAttachment(updated);
    state.originalPreviewIds.delete(updated.id);
    closeCropEditor();
    renderCropAttachmentList();
    showToast("裁剪已应用，识别文字将只使用裁剪区域");
  } catch (error) {
    setCropStatus(error.message || "裁剪图片保存失败，原图未改变。", true);
  } finally {
    setBusy(button, false);
  }
}

async function restoreOriginalImage() {
  const editor = state.cropEditor;
  const attachment = editor
    ? findCropAttachment(editor.attachmentId)
    : null;
  if (!attachment?.hasCrop) return;
  const button = $("#restore-original-button");
  setBusy(button, true, "正在恢复…");
  try {
    const updated = await api(`/api/attachments/${attachment.id}/crop`, {
      method: "DELETE"
    });
    replaceCropAttachment(updated);
    state.originalPreviewIds.delete(updated.id);
    closeCropEditor();
    renderCropAttachmentList();
    showToast("已恢复原图");
  } catch (error) {
    setCropStatus(error.message || "恢复原图失败，请稍后重试。", true);
  } finally {
    setBusy(button, false);
  }
}

function startOcrForAttachment(id) {
  const index = state.dialogAttachments.findIndex(
    (attachment) => attachment.id === id
  );
  if (index < 0) return;
  const attachment = state.dialogAttachments[index];
  state.ocrAttachmentId = id;
  $("#ocr-panel").hidden = false;
  $("#ocr-attachment-label").textContent = attachment.hasCrop
    ? `识别第 ${index + 1} 张图片裁剪区域中的文字（可选）`
    : `识别第 ${index + 1} 张图片中的文字（可选）`;
  $("#ocr-message").textContent = "";
  $("#ocr-candidate").hidden = true;
  $("#ocr-text").value = "";
  $("#ocr-panel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function runOcr() {
  const id = state.ocrAttachmentId;
  if (!id) return;
  const button = $("#run-ocr-button");
  setBusy(button, true, "识别中…");
  $("#ocr-message").textContent = "";
  $("#ocr-candidate").hidden = true;
  try {
    const result = await api(`/api/attachments/${id}/extract`, {
      method: "POST",
      body: JSON.stringify({})
    });
    if (!result.available) {
      $("#ocr-message").textContent = result.message;
      return;
    }
    $("#ocr-text").value = result.text;
    $("#ocr-candidate").hidden = false;
    $("#ocr-message").textContent =
      "识别完成。请核对文字，确认无误后再使用；图片仍会作为原题保留。";
    $("#ocr-text").focus();
  } catch (error) {
    $("#ocr-message").textContent =
      error.message || "识别失败，可直接填写题目文字并使用图片保存。";
  } finally {
    setBusy(button, false);
  }
}

function useOcrText() {
  const text = $("#ocr-text").value.trim();
  if (!text) {
    $("#ocr-message").textContent = "识别结果为空，可以直接手动填写题目。";
    return;
  }
  const input = $("#question-input");
  const current = input.value.trim();
  input.value = current ? `${current}\n${text}` : text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  $("#ocr-panel").hidden = true;
  state.ocrAttachmentId = null;
  showToast("已填入识别文字，请核对后保存");
}

function discardNewAttachments() {
  const ids = [...state.newAttachmentIds];
  state.newAttachmentIds.clear();
  for (const id of ids) {
    api(`/api/attachments/${id}`, { method: "DELETE" }).catch(() => {});
  }
}

function formatDate(value, options = {}) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    ...options
  }).format(date);
}

function formatRelativeDate(value) {
  if (!value) return "还未复习";
  const date = new Date(value);
  const today = new Date();
  const dayStart = (input) =>
    new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime();
  const difference = Math.round((dayStart(date) - dayStart(today)) / 86400000);
  if (difference < 0) return `逾期 ${Math.abs(difference)} 天`;
  if (difference === 0) return "今天复习";
  if (difference === 1) return "明天复习";
  return `${formatDate(value)} 复习`;
}

function statusBadge(status) {
  return createElement(
    "span",
    `status-badge status-${status}`,
    statusLabels[status] || status
  );
}

function knowledgeTag(name) {
  return createElement("span", "tag", name);
}

function showToast(message, isError = false) {
  const region = $("#toast-region");
  const toast = createElement("div", `toast${isError ? " is-error" : ""}`, message);
  region.append(toast);
  window.setTimeout(() => toast.remove(), 3200);
}

function setBusy(button, busy, busyText = "正在处理…") {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.innerHTML;
    button.textContent = busyText;
    button.disabled = true;
  } else {
    if (button.dataset.originalText) {
      button.innerHTML = button.dataset.originalText;
      delete button.dataset.originalText;
    }
    button.disabled = false;
  }
}

function setSidebarState(open, { restoreFocus = false } = {}) {
  const sidebar = $(".sidebar");
  const menuButton = $("#menu-button");
  if (!sidebar || !menuButton) return;
  const mobile = window.matchMedia("(max-width: 820px)").matches;
  if (!mobile) {
    sidebar.classList.remove("is-open");
    sidebar.inert = false;
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-label", "打开菜单");
    return;
  }
  sidebar.classList.toggle("is-open", open);
  sidebar.inert = !open;
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute("aria-label", open ? "关闭菜单" : "打开菜单");
  if (open) {
    const target =
      sidebar.querySelector(".nav-item.is-active") ||
      sidebar.querySelector("a, button");
    target?.focus({ preventScroll: true });
  } else if (restoreFocus || sidebar.contains(document.activeElement)) {
    menuButton.focus({ preventScroll: true });
  }
}

function closeSidebar(options = {}) {
  setSidebarState(false, options);
}

function syncSidebarForViewport() {
  const sidebar = $(".sidebar");
  if (!sidebar) return;
  setSidebarState(sidebar.classList.contains("is-open"));
}

function showView(name, { updateHash = true } = {}) {
  if (name !== "review") cancelReviewAutoAdvance();
  if (state.reviewFocusMode && name !== "review") {
    exitReviewFocus({ restoreFocus: false });
  }
  if (!viewLabels[name]) name = "home";
  $$("[data-view-panel]").forEach((panel) => {
    const names = String(panel.dataset.viewPanel || "")
      .split(/\s+/)
      .filter(Boolean);
    panel.classList.toggle("is-active", names.includes(name));
  });
  $$(".nav-item").forEach((item) => {
    const isActive = item.dataset.view === name;
    item.classList.toggle("is-active", isActive);
    if (isActive) {
      item.setAttribute("aria-current", "page");
    } else {
      item.removeAttribute("aria-current");
    }
  });
  $("#page-label").textContent = viewLabels[name];
  closeSidebar({ restoreFocus: document.activeElement?.closest(".sidebar") != null });
  if (name === "home") loadHomeSummary();
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (updateHash && window.location.hash !== `#${name}`) {
    history.pushState(null, "", `#${name}`);
  }
}

function readRoute() {
  const [rawView, rawId] = window.location.hash.slice(1).split("/");
  const view = viewLabels[rawView] ? rawView : "home";
  const mistakeId =
    view === "review" && /^\d+$/.test(rawId || "") ? Number(rawId) : null;
  const settings =
    view === "settings"
      ? parseSettingsRoute(window.location.hash)
      : { subpage: null, unknown: false };
  const scanId =
    view === "scan" && /^\d+$/.test(rawId || "") ? Number(rawId) : null;
  return {
    view,
    mistakeId,
    scanId,
    settingsSubpage: settings.subpage,
    unknownSettingsSubpage: settings.unknown
  };
}

const settingsSubpageMeta = {
  subjects: {
    kicker: "系统配置",
    title: "孩子与学科",
    description: "为每个孩子分别设置数学、语文、英语教材或词书。"
  },
  textbooks: {
    kicker: "系统配置",
    title: "教材管理",
    description: "选择各学科使用的教材。"
  },
  audit: {
    kicker: "系统配置",
    title: "审计日志",
    description: "只读教材切换记录。"
  },
  "vocab-chinese": {
    kicker: "系统配置",
    title: "语文字词",
    description: "查看和管理字词"
  },
  "vocab-english": {
    kicker: "系统配置",
    title: "英语单词",
    description: "查看和管理单词"
  }
};

function showSettingsSubpage(subpage, { updateHash = true } = {}) {
  const normalized = normalizeSettingsSubpage(subpage);
  state.settingsSubpage = normalized;
  const index = $("#settings-index");
  const focusTitle =
    Boolean(normalized) && Boolean(index?.contains(document.activeElement));
  if (index) index.hidden = Boolean(normalized);
  const wrapper = $("#settings-subpage");
  if (wrapper) wrapper.hidden = !normalized;
  const subjects = $("#settings-subjects");
  if (subjects) subjects.hidden = normalized !== "subjects";
  const textbooks = $("#settings-textbooks");
  if (textbooks) textbooks.hidden = normalized !== "textbooks";
  const audit = $("#curriculum-history");
  if (audit) audit.hidden = normalized !== "audit";
  const vocabSubject =
    normalized === "vocab-chinese"
      ? "chinese"
      : normalized === "vocab-english"
        ? "english"
        : null;
  const vocabLibrary = $("#settings-vocab-library");
  if (vocabLibrary) vocabLibrary.hidden = !vocabSubject;
  const chineseTraining = $("#settings-vocab-chinese-training");
  if (chineseTraining) {
    chineseTraining.hidden = normalized !== "vocab-chinese";
  }
  const vocabReview = $("#settings-vocab-review");
  if (vocabReview) vocabReview.hidden = Boolean(normalized);
  if (vocabSubject) {
    state.vocab.library.subject = vocabSubject;
    renderVocabLibraryHeading(vocabSubject);
    renderVocabSettings();
  }
  if (normalized) {
    const meta = settingsSubpageMeta[normalized];
    const kicker = $("#settings-subpage-kicker");
    if (kicker) kicker.textContent = meta.kicker;
    const title = $("#settings-subpage-title");
    if (title) title.textContent = meta.title;
    const description = $("#settings-subpage-description");
    if (description) description.textContent = meta.description;
    if (focusTitle && title) title.focus({ preventScroll: true });
  }
  if (updateHash) {
    const hash = normalized ? `#settings/${normalized}` : "#settings";
    if (window.location.hash !== hash) history.pushState(null, "", hash);
  }
  return normalized;
}

function applySettingsRoute(route) {
  if (route.unknownSettingsSubpage) {
    history.replaceState(null, "", "#settings");
  }
  showSettingsSubpage(route.settingsSubpage, { updateHash: false });
  loadFamilyContext({ silent: true })
    .then(() => {
      if (route.settingsSubpage === "subjects") {
        return loadSubjectSettings();
      }
      return null;
    })
    .catch((error) => showToast(error.message, true));
  if (
    route.settingsSubpage === "vocab-chinese" ||
    route.settingsSubpage === "vocab-english"
  ) {
    loadVocabLibrary().catch((error) => showToast(error.message, true));
  }
}

function navigateTo(name) {
  showView(name);
  if (name === "review") {
    loadNextReview();
  } else if (name === "scan") {
    const route = readRoute();
    if (route.scanId) {
      loadQuestionScan(route.scanId).catch((error) =>
        showToast(error.message, true)
      );
    } else if (state.scanTask) {
      renderQuestionScan(state.scanTask);
    }
  } else if (name === "feedback") {
    loadFeedback();
  } else if (name === "chinese" || name === "english") {
    loadVocabModule(name).catch((error) => showToast(error.message, true));
  } else if (name === "settings") {
    showSettingsSubpage(null, { updateHash: false });
    loadSettings().catch((error) => showToast(error.message, true));
  }
}

const GRADE_LABELS = Object.freeze({
  1: "一年级",
  2: "二年级",
  3: "三年级",
  4: "四年级",
  5: "五年级",
  6: "六年级",
  7: "七年级",
  8: "八年级",
  9: "九年级"
});

function gradeLabel(value) {
  const grade = Number(value);
  return GRADE_LABELS[grade] || (Number.isFinite(grade) ? `${grade} 年级` : "年级未设置");
}

function studentInitial(name) {
  const text = String(name || "").trim();
  return text ? [...text][0] : "孩";
}

function findFamilyStudent(studentId) {
  const id = Number(studentId);
  return state.family.students.find((student) => Number(student.id) === id) || null;
}

function currentFamilyStudent() {
  return (
    findFamilyStudent(state.family.currentStudentId) ||
    state.family.students[0] ||
    state.student ||
    null
  );
}

function subjectBookName(studentId, subject) {
  const books = state.family.subjectBooks[studentId];
  const data = books?.subjects?.[subject];
  if (!data) return "";
  if (subject === "math") {
    return data.currentTextbook?.displayName || "";
  }
  const current = (data.textbooks || []).find(
    (book) => Number(book.id) === Number(data.currentTextbookId)
  );
  return current?.name || "";
}

function studentTopbarMeta(student) {
  if (!student) return "正在读取家庭信息…";
  const math = subjectBookName(student.id, "math");
  return `${gradeLabel(student.grade)} · ${math ? `数学 ${math}` : "数学教材未设置"}`;
}

function studentMenuMeta(student) {
  const chinese = subjectBookName(student.id, "chinese");
  const english = subjectBookName(student.id, "english");
  return [
    gradeLabel(student.grade),
    subjectBookName(student.id, "math")
      ? `数学 ${subjectBookName(student.id, "math")}`
      : "数学未设置",
    chinese ? `语文 ${chinese}` : "语文未设置",
    english ? `英语 ${english}` : "英语未设置"
  ].join(" · ");
}

function renderFamilySettingsIndex() {
  const target = $("#settings-index-subjects");
  if (!target) return;
  const student = currentFamilyStudent();
  if (!student) {
    target.textContent = state.family.error || "家庭信息加载中…";
    return;
  }
  const math = subjectBookName(student.id, "math");
  target.textContent = `${student.name} · ${gradeLabel(student.grade)} · ${
    math || "数学教材未设置"
  }`;
}

function renderStudentSwitcher() {
  const button = $("#student-switcher-button");
  const menu = $("#student-switcher-menu");
  const name = $("#student-switcher-name");
  const meta = $("#student-switcher-meta");
  const avatar = $("#student-switcher-avatar");
  if (!button || !menu || !name || !meta || !avatar) return;

  const current = currentFamilyStudent();
  button.disabled = state.family.switching;
  button.setAttribute("aria-busy", String(state.family.loading || state.family.switching));
  if (state.family.error) {
    name.textContent = "家庭信息不可用";
    meta.textContent = state.family.error;
    avatar.textContent = "!";
  } else if (!state.family.loaded && state.family.loading) {
    name.textContent = "正在读取家庭";
    meta.textContent = "请稍候…";
    avatar.textContent = "…";
  } else if (current) {
    name.textContent = state.family.switching ? "正在切换…" : current.name;
    meta.textContent = studentTopbarMeta(current);
    avatar.textContent = studentInitial(current.name);
  } else {
    name.textContent = "暂无孩子档案";
    meta.textContent = "请先在家庭设置中创建孩子";
    avatar.textContent = "孩";
  }

  menu.replaceChildren();
  if (state.family.error) {
    const item = createElement("p", "student-switcher-empty", state.family.error);
    const retry = createElement("button", "secondary-button compact", "重新读取");
    retry.type = "button";
    retry.dataset.familyRetry = "true";
    menu.append(item, retry);
  } else if (!state.family.students.length) {
    menu.append(
      createElement(
        "p",
        "student-switcher-empty",
        state.family.loading ? "正在读取孩子列表…" : "家庭里还没有可用的孩子档案。"
      )
    );
  } else {
    for (const student of state.family.students) {
      const active = Number(student.id) === Number(state.family.currentStudentId);
      const item = createElement(
        "button",
        `student-switcher-item${active ? " is-current" : ""}`
      );
      item.type = "button";
      item.dataset.studentId = String(student.id);
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", active ? "true" : "false");
      item.disabled = state.family.switching;
      const itemAvatar = createElement(
        "span",
        "student-switcher-avatar",
        studentInitial(student.name)
      );
      itemAvatar.setAttribute("aria-hidden", "true");
      const copy = createElement("span", "student-switcher-item-copy");
      copy.append(
        createElement("strong", "", student.name),
        createElement("small", "", studentMenuMeta(student))
      );
      item.append(
        itemAvatar,
        copy,
        createElement("span", "student-switcher-state", active ? "当前" : "切换")
      );
      menu.append(item);
    }
  }
  menu.append(
    createElement(
      "p",
      "student-switcher-footnote",
      "设备绑定的孩子固定，不随家长切换；改绑请在设备管理中操作。"
    )
  );
  renderFamilySettingsIndex();
}

function setStudentSwitcherOpen(open) {
  const button = $("#student-switcher-button");
  const menu = $("#student-switcher-menu");
  if (!button || !menu) return;
  menu.hidden = !open;
  button.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    const current = menu.querySelector(".student-switcher-item.is-current");
    (current || menu.querySelector("button"))?.focus({ preventScroll: true });
  }
}

function closeStudentSwitcher({ restoreFocus = false } = {}) {
  const button = $("#student-switcher-button");
  const menu = $("#student-switcher-menu");
  if (!button || !menu || menu.hidden) return;
  setStudentSwitcherOpen(false);
  if (restoreFocus) button.focus({ preventScroll: true });
}

let familyLoadPromise = null;

function loadFamilyContext({ silent = false } = {}) {
  if (familyLoadPromise) return familyLoadPromise;
  state.family.loading = true;
  renderStudentSwitcher();
  familyLoadPromise = (async () => {
    try {
      const data = await api("/api/family/current-student");
      state.family.currentStudentId = Number(
        data.currentStudentId ?? data.currentStudent?.id ?? 0
      ) || null;
      state.family.students = Array.isArray(data.students) ? data.students : [];
      state.family.error = "";
      state.family.loaded = true;
      const entries = await Promise.allSettled(
        state.family.students.map(async (student) => {
          const books = await api(
            `/api/family/students/${student.id}/subject-books`
          );
          return [student.id, books];
        })
      );
      const subjectBooks = {};
      for (const entry of entries) {
        if (entry.status === "fulfilled") {
          subjectBooks[entry.value[0]] = entry.value[1];
        }
      }
      state.family.subjectBooks = subjectBooks;
    } catch (error) {
      state.family.error = error.message;
      state.family.loaded = false;
      state.family.students = [];
      state.family.subjectBooks = {};
      if (!silent) throw error;
    } finally {
      state.family.loading = false;
      familyLoadPromise = null;
      renderStudentSwitcher();
    }
  })();
  return familyLoadPromise;
}

function resetVocabForStudentChange() {
  const vocab = state.vocab;
  vocab.request += 1;
  vocab.catalog = null;
  vocab.today = null;
  vocab.todayBySubject = { chinese: null, english: null };
  vocab.itemsById = new Map();
  vocab.trainingBooks = null;
  vocab.trainingPlan = null;
  vocab.chineseTrainingPlan = null;
  vocab.library.loaded = false;
  vocab.library.textbookId = null;
  vocab.library.dataRequest += 1;
  vocab.reviewByStatus = { active: null, mastered: null };
  vocab.reviewRequest += 1;
}

async function refreshAfterStudentChange() {
  const failures = [];
  state.mistakePage = 1;
  state.mistakeQuery = "";
  const search = $("#mistake-search-input");
  if (search) search.value = "";
  resetVocabForStudentChange();
  try {
    await loadBootstrap();
  } catch (error) {
    failures.push(`学生信息：${error.message}`);
  }
  await loadFamilyContext({ silent: true });
  const refresh = await refreshAll();
  if (!refresh.ok) failures.push("部分学习页面刷新失败");
  await loadHomeSummary();
  const route = readRoute();
  if (route.view === "review") {
    try {
      await loadNextReview();
    } catch (error) {
      failures.push(`复习队列：${error.message}`);
    }
  } else if (route.view === "chinese" || route.view === "english") {
    try {
      await loadVocabModule(route.view);
    } catch (error) {
      failures.push(`字词模块：${error.message}`);
    }
  } else if (route.view === "settings") {
    try {
      await loadSettings();
      if (state.settingsSubpage === "subjects") {
        await loadSubjectSettings(state.family.currentStudentId);
      }
    } catch (error) {
      failures.push(`系统配置：${error.message}`);
    }
  }
  if (failures.length) {
    throw new Error(failures.join("；"));
  }
}

async function switchCurrentStudent(studentId) {
  const id = Number(studentId);
  if (!id || state.family.switching) return;
  const student = findFamilyStudent(id);
  if (id === Number(state.family.currentStudentId)) {
    closeStudentSwitcher({ restoreFocus: true });
    return;
  }
  state.family.switching = true;
  renderStudentSwitcher();
  try {
    const result = await api("/api/family/current-student", {
      method: "PUT",
      body: JSON.stringify({ studentId: id })
    });
    state.family.currentStudentId = Number(result.currentStudentId || id);
    closeStudentSwitcher({ restoreFocus: false });
    showToast(`已切换到 ${result.currentStudent?.name || student?.name || "新的孩子"}`);
    await refreshAfterStudentChange();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.family.switching = false;
    renderStudentSwitcher();
  }
}

async function loadBootstrap() {
  const data = await api("/api/bootstrap");
  state.student = data.student;
  state.knowledgePoints = data.knowledgePoints;
  $("#student-name").textContent = data.student.name;
  const avatar = $("#student-avatar");
  if (avatar) avatar.textContent = studentInitial(data.student.name);
  state.curriculum = {
    ...(state.curriculum || {}),
    student: data.student,
    currentTextbook: data.currentTextbook || null,
    textbooks: data.textbooks || [],
    mappingVersion: data.mappingVersion
  };
  if (data.currentTextbook) {
    $("#student-textbook-label").textContent = `小学数学 · ${data.currentTextbook.displayName}`;
    $("#current-textbook-label").textContent = data.currentTextbook.displayName;
    syncCurrentTextbookBadge(data.currentTextbook);
  } else {
    $("#student-textbook-label").textContent = "小学数学 · 未设置";
    const currentLabel = $("#current-textbook-label");
    if (currentLabel) currentLabel.textContent = "未设置";
    syncCurrentTextbookBadge(null);
  }

  const select = $("#knowledge-point-select");
  while (select.options.length > 1) {
    select.remove(1);
  }
  for (const point of data.knowledgePoints) {
    const option = createElement("option", "", point.name);
    option.value = point.name;
    select.append(option);
  }
}

async function loadDashboard() {
  state.dashboard = await api("/api/dashboard");
  renderDashboard();
}

function renderDashboard() {
  const dashboard = state.dashboard;
  if (!dashboard) return;
  const { stats, nextReview, recent } = dashboard;
  $("#stat-due").textContent = stats.due;
  $("#stat-total").textContent = stats.total;
  $("#stat-mastered").textContent = stats.mastered;
  $("#stat-rate").textContent = stats.total
    ? Math.round((stats.mastered / stats.total) * 100)
    : "--";
  $("#nav-due-count").textContent = stats.due;
  $("#nav-due-count").hidden = stats.due === 0;

  const priority = $("#priority-content");
  priority.replaceChildren();
  if (nextReview) {
    const box = createElement("div", "priority-question");
    const tags = createElement("div", "priority-tags");
    tags.append(knowledgeTag(nextReview.knowledgePoint));
    tags.append(createElement("span", "tag is-coral", nextReview.errorType));
    box.append(tags);
    box.append(createElement("p", "", displayQuestion(nextReview)));
    if (nextReview.attachments?.length) {
      const preview = createElement("div", "priority-attachments");
      for (const attachment of nextReview.attachments.slice(0, 2)) {
        preview.append(createAttachmentImage(attachment));
      }
      box.append(preview);
    }

    const footer = createElement("div", "priority-footer");
    const meta = createElement(
      "span",
      "",
      nextReview.attemptCount
        ? `已经练习 ${nextReview.attemptCount} 次，继续把思路补完整`
        : "这是第一次独立重做"
    );
    const button = createElement("button", "primary-button compact", "开始这道题");
    button.type = "button";
    button.dataset.reviewId = nextReview.id;
    footer.append(meta, button);
    box.append(footer);
    priority.append(box);
  } else if (stats.total === 0) {
    const empty = createElement("div", "priority-empty");
    const content = createElement("div");
    content.append(
      createElement("strong", "", "先录入一道最近不会的题"),
      createElement("br"),
      createElement("span", "", "系统会自动判断知识点，并把它放到复习首位。")
    );
    empty.append(content);
    priority.append(empty);
  } else {
    const empty = createElement("div", "priority-empty");
    empty.textContent = "今天需要复习的题已经处理完了，休息一下再回来巩固。";
    priority.append(empty);
  }

  renderWeakness();
  renderRecent(recent);
}

const HOME_WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function shiftDateValue(dateValue, deltaDays) {
  const [year, month, day] = String(dateValue).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + deltaDays))
    .toISOString()
    .slice(0, 10);
}

function weekdayLabelOf(dateValue) {
  const [year, month, day] = String(dateValue).split("-").map(Number);
  return HOME_WEEKDAY_LABELS[
    new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  ];
}

function homeGreetingText() {
  const hour = new Date().getHours();
  if (hour < 12) return "早上好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

async function loadHomeSummary() {
  try {
    state.home = await api("/api/home/summary");
  } catch (error) {
    state.home = null;
    console.error("首页摘要加载失败", error);
  }
  renderHomeSummary();
}

function homeTotalDaysCopy(days) {
  if (days <= 0) return "今天开始，就是最好的开始";
  if (days <= 2) return `已学习 ${days} 天，保持住`;
  if (days <= 6) return `已学习 ${days} 天，越来越稳`;
  return `已学习 ${days} 天，了不起！`;
}

function homeTodayEntry(home) {
  return home?.week?.find((day) => day.date === home.date) || null;
}

function homeCompletedTaskCount(home) {
  if (!home) return 0;
  const { chinese, english, math } = home.tasks;
  const today = homeTodayEntry(home);
  let count = 0;
  if (chinese.reviewedToday > 0 || chinese.due === 0) count += 1;
  if (english.reviewedToday > 0 || english.due === 0) count += 1;
  if (math.due === 0 && today?.math) count += 1;
  return count;
}

function homeStreakNote(home) {
  if (!home) return "先完成一个小任务，今天就有收获。";
  const completed = homeCompletedTaskCount(home);
  if (completed >= 3) return "三科任务全部完成，今天很扎实！";
  if (completed > 0) return `已经完成 ${completed} 项，再坚持一下。`;
  return "先完成一个小任务，今天就有收获。";
}

function renderHomeWeek(home) {
  const container = $("#home-week");
  container.replaceChildren();
  const todayValue = home?.date || localDateValue();
  const week =
    home?.week?.length === 7
      ? home.week
      : Array.from({ length: 7 }, (_, index) => ({
          date: shiftDateValue(todayValue, index - 6),
          active: false,
          math: false,
          vocab: false
        }));
  for (const day of week) {
    const item = createElement("div", "home-week-day");
    item.setAttribute("role", "listitem");
    const isToday = day.date === todayValue;
    item.classList.toggle("is-active", Boolean(day.active));
    item.classList.toggle("is-today", isToday);
    if (isToday) item.setAttribute("aria-current", "date");
    const label = weekdayLabelOf(day.date);
    const dot = createElement("span", "home-week-dot");
    dot.setAttribute("aria-hidden", "true");
    const text = createElement("span", "home-week-label", label);
    text.setAttribute("aria-hidden", "true");
    const sr = createElement(
      "span",
      "sr-only",
      `${label}${isToday ? "（今天）" : ""} ${day.active ? "已学习" : "未学习"}`
    );
    item.append(dot, text, sr);
    container.append(item);
  }
}

function renderHomeTasks(home) {
  const tasks = home?.tasks;
  const meta = (subject, text) => {
    const element = $(`#home-${subject}-meta`);
    if (element) element.textContent = text;
  };
  const setAction = (subject, label) => {
    const button = $(`#home-${subject}-action`);
    if (!button) return;
    button.textContent = label;
  };
  if (tasks) {
    for (const subject of ["chinese", "english"]) {
      const task = tasks[subject];
      meta(
        subject,
        `今日到期 ${task.due} 条 · 顺延 ${task.deferred} 条 · 已完成 ${task.reviewedToday} 条`
      );
      setAction(subject, task.due > 0 ? "开始听写" : "学习新字词");
    }
    const math = tasks.math;
    meta(
      "math",
      `今日到期 ${math.due} 道 · 已掌握 ${math.mastered} / 共 ${math.total} 道`
    );
    setAction("math", math.due > 0 ? "开始复习" : "打开题库");
  } else {
    for (const subject of ["chinese", "english"]) {
      meta(subject, "今日到期 -- 条 · 顺延 -- 条 · 已完成 -- 条");
      setAction(subject, "学习新字词");
    }
    meta("math", "今日到期 -- 道 · 已掌握 -- / 共 -- 道");
    setAction("math", "打开题库");
  }
  const clear = $("#home-task-clear");
  if (clear) {
    clear.hidden =
      !tasks ||
      tasks.chinese.due > 0 ||
      tasks.english.due > 0 ||
      tasks.math.due > 0;
  }
}

function renderHomeSummary() {
  const home = state.home;
  $("#home-greeting").textContent = homeGreetingText();
  $("#home-quote").textContent =
    home?.quote || "今天的句子暂时没有取到，先完成一个小任务吧。";
  $("#home-streak-badge").textContent = `总计学习 ${
    home ? home.totalDays : "--"
  } 天`;
  renderHomeTasks(home);
  $("#home-streak-days").textContent = home ? String(home.totalDays) : "--";
  $("#home-streak-copy").textContent = home
    ? homeTotalDaysCopy(home.totalDays)
    : "坚持记录暂时没有取到。";
  $("#home-streak-note").textContent = homeStreakNote(home);
  renderHomeWeek(home);
}

async function openHomeTask(subject) {
  const due = Number(state.home?.tasks?.[subject]?.due);
  const hasDue = Number.isFinite(due) && due > 0;
  if (subject === "math") {
    navigateTo(hasDue ? "review" : "mistakes");
    return;
  }
  if (subject !== "chinese" && subject !== "english") return;
  if (hasDue) {
    await startVocabTodayDictation(subject);
    return;
  }
  const switched = await setVocabSubject(subject);
  if (!switched) return;
  state.vocab.moduleTab = "learn";
  navigateTo(subject);
}

function renderWeakness() {
  const target = $("#weakness-list");
  target.replaceChildren();
  const weak = state.knowledge
    .filter((item) => item.total > 0 && item.mastery < 100)
    .sort((a, b) => a.mastery - b.mastery || b.total - a.total)
    .slice(0, 4);

  if (!weak.length) {
    target.append(createElement("div", "empty-mini", "还没有需要重点关注的知识点"));
    return;
  }

  for (const point of weak) {
    const item = createElement("div", "weakness-item");
    item.append(
      createElement("strong", "", point.name),
      createElement("b", "", `${point.mastery}%`)
    );
    const track = createElement("div", "mastery-track");
    const bar = createElement("i");
    bar.style.width = `${point.mastery}%`;
    track.append(bar);
    item.append(track);
    target.append(item);
  }
}

function renderRecent(recent) {
  const target = $("#recent-list");
  target.replaceChildren();
  if (!recent.length) {
    const empty = createElement("div", "recent-empty");
    empty.append(createElement("span", "", "题库还是空的，录入第一道题开始积累学习证据。"));
    const button = createElement("button", "text-button", "载入示例题看看");
    button.type = "button";
    button.dataset.loadDemo = "true";
    empty.append(button);
    target.append(empty);
    return;
  }

  for (const mistake of recent) {
    const item = createElement("article", "recent-item");
    item.tabIndex = 0;
    item.dataset.reviewId = mistake.id;
    const top = createElement("div", "recent-item-top");
    top.append(
      knowledgeTag(mistake.knowledgePoint),
      createElement("time", "", formatDate(mistake.createdAt))
    );
    item.append(
      top,
      createElement("p", "", displayQuestion(mistake))
    );
    if (mistake.attachments?.length) {
      const preview = createElement("div", "recent-attachments");
      for (const attachment of mistake.attachments.slice(0, 2)) {
        preview.append(createAttachmentImage(attachment));
      }
      item.append(preview);
    }
    item.append(
      createElement("small", "", `${statusLabels[mistake.status]} · ${mistake.errorType}`)
    );
    target.append(item);
  }
}

function questionScopeLabel() {
  return state.questionCategory === "mistake" ? "错题" : "题目";
}

function renderQuestionCategoryFilter() {
  $$("[data-question-category]").forEach((button) => {
    button.classList.toggle(
      "is-active",
      button.dataset.questionCategory === state.questionCategory
    );
  });
  const summary = $("#question-category-summary");
  if (summary) {
    summary.textContent =
      state.questionCategory === "mistake"
        ? "当前查看错题分类"
        : "当前查看全部题目";
  }
}

async function loadQuestions({ category = state.questionCategory } = {}) {
  state.questionCategory = category === "mistake" ? "mistake" : "all";
  state.filter = "all";
  state.mistakePage = 1;
  const query =
    state.questionCategory === "mistake" ? "?category=mistake" : "";
  const result = await api(`/api/questions${query}`);
  state.mistakes = result.questions || [];
  $$("[data-filter]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.filter === "all");
  });
  renderQuestionCategoryFilter();
  refreshMistakeList();
}

function searchMatchedMistakes() {
  return filterMistakes(state.mistakes, { query: state.mistakeQuery });
}

function renderMistakeCounts() {
  const matched = searchMatchedMistakes();
  const counts = {
    all: matched.length,
    new: matched.filter((item) => item.status === "new").length,
    practicing: matched.filter((item) => item.status === "practicing").length,
    relearning: matched.filter((item) => item.status === "relearning").length,
    mastered: matched.filter((item) => item.status === "mastered").length
  };
  for (const [status, count] of Object.entries(counts)) {
    $(`#filter-count-${status}`).textContent = count;
  }
}

function getFilteredMistakes() {
  return filterMistakes(state.mistakes, {
    status: state.filter,
    query: state.mistakeQuery
  });
}

function updateMistakeSearchClear() {
  const input = $("#mistake-search-input");
  const clear = $("#mistake-search-clear");
  if (!input || !clear) return;
  clear.hidden = !input.value;
}

function updateMistakeSearchStatus() {
  const status = $("#mistake-search-status");
  if (!status) return;
  if (!normalizeSearchTerms(state.mistakeQuery).length) {
    status.hidden = true;
    status.textContent = "";
    return;
  }
  const count = getFilteredMistakes().length;
  const scope = questionScopeLabel();
  status.hidden = false;
  if (count) {
    status.textContent =
      state.filter === "all"
        ? `找到 ${count} 道${scope}`
        : `在当前状态中找到 ${count} 道${scope}`;
  } else {
    status.textContent =
      state.filter === "all"
        ? `没有找到匹配的${scope}`
        : `当前状态中没有找到匹配的${scope}`;
  }
}

function refreshMistakeList() {
  renderQuestionCategoryFilter();
  renderMistakeCounts();
  renderMistakes();
  updateMistakeSearchStatus();
  updateMistakeSearchClear();
}

function clearMistakeSearch({ focus = true } = {}) {
  const input = $("#mistake-search-input");
  window.clearTimeout(state.mistakeSearchTimer);
  state.mistakeSearchTimer = null;
  state.mistakeQuery = "";
  state.mistakePage = 1;
  if (input) input.value = "";
  updateMistakeSearchClear();
  refreshMistakeList();
  if (focus) input?.focus();
}

function setPaginationStep(button, disabled) {
  button.disabled = disabled;
  button.setAttribute("aria-disabled", String(disabled));
}

function focusFirstMistake() {
  const card = $("#mistake-list .mistake-card");
  if (card) card.focus({ preventScroll: true });
}

function renderMistakePagination(totalItems) {
  const nav = $("#mistake-pagination");
  const list = $("#mistake-list");
  const pageCount = Math.max(1, Math.ceil(totalItems / state.mistakePageSize));
  nav.hidden = totalItems === 0 || pageCount <= 1;
  list.classList.toggle("has-pagination", !nav.hidden);
  if (nav.hidden) {
    $("#mistake-page-numbers").replaceChildren();
    $("#mistake-pagination-status").textContent = "";
    return;
  }

  const page = state.mistakePage;
  const numbers = $("#mistake-page-numbers");
  numbers.replaceChildren();
  for (const value of paginationWindow(page, pageCount)) {
    if (value === "gap") {
      numbers.append(createElement("span", "pagination-ellipsis", "…"));
      continue;
    }
    const button = createElement("button", "pagination-button", String(value));
    button.type = "button";
    button.dataset.page = String(value);
    button.setAttribute("aria-label", `第 ${value} 页`);
    if (value === page) button.setAttribute("aria-current", "page");
    numbers.append(button);
  }

  $("#mistake-pagination-status").textContent =
    `第 ${page} / ${pageCount} 页 · 共 ${totalItems} 道`;

  const prev = $("#mistake-page-prev");
  prev.dataset.page = String(page - 1);
  setPaginationStep(prev, page <= 1);

  const next = $("#mistake-page-next");
  next.dataset.page = String(page + 1);
  setPaginationStep(next, page >= pageCount);
}

function renderMistakes() {
  const target = $("#mistake-list");
  target.replaceChildren();
  const items = getFilteredMistakes();

  if (!items.length) {
    renderMistakePagination(0);
    const empty = createElement("div", "list-empty");
    const hasQuery = normalizeSearchTerms(state.mistakeQuery).length > 0;
    const allMatchCount = hasQuery ? searchMatchedMistakes().length : 0;
    const scope = questionScopeLabel();
    let title;
    let copy;
    if (hasQuery) {
      title =
        state.filter === "all"
          ? `没有找到匹配的${scope}`
          : `这个状态里没有匹配的${scope}`;
      copy =
        state.filter === "all"
          ? `换个关键词，或清除搜索查看全部${scope}。`
          : allMatchCount
            ? `其他状态里还有 ${allMatchCount} 道匹配的${scope}。`
            : "清除搜索，或切换其他状态看看。";
    } else {
      title = state.mistakes.length
        ? `这个状态里还没有${scope}`
        : state.questionCategory === "mistake"
          ? "错题分类里还是空的"
          : "题库还是空的";
      copy = state.mistakes.length
        ? `切换其他状态看看，或继续录入新${scope}。`
        : "从一道当前不会的题开始，先诊断知识点，再通过重做确认掌握。";
    }
    empty.append(
      createElement("strong", "", title),
      createElement("span", "", copy)
    );
    if (hasQuery) {
      const actions = createElement("div", "list-empty-actions");
      if (state.filter !== "all" && allMatchCount) {
        const viewAll = createElement(
          "button",
          "primary-button",
          `查看全部 ${allMatchCount} 道`
        );
        viewAll.type = "button";
        viewAll.dataset.viewAllSearch = "true";
        actions.append(viewAll);
      }
      const button = createElement("button", "secondary-button", "清除搜索");
      button.type = "button";
      button.dataset.clearSearch = "true";
      actions.append(button);
      empty.append(actions);
    } else if (!state.mistakes.length) {
      const button = createElement("button", "primary-button", "录入第一道题");
      button.type = "button";
      button.dataset.openAdd = "true";
      empty.append(button);
    }
    target.append(empty);
    return;
  }

  const pageCount = Math.max(1, Math.ceil(items.length / state.mistakePageSize));
  state.mistakePage = clampPage(state.mistakePage, pageCount);
  const start = (state.mistakePage - 1) * state.mistakePageSize;
  const pageItems = items.slice(start, start + state.mistakePageSize);

  pageItems.forEach((mistake, index) => {
    const card = createElement("article", "mistake-card");
    card.tabIndex = -1;
    card.setAttribute("aria-label", `第 ${start + index + 1} 道题目`);
    const number = createElement(
      "div",
      "mistake-index",
      String(start + index + 1).padStart(2, "0")
    );
    const main = createElement("div", "mistake-main");
    const line = createElement("div", "mistake-topline");
    line.append(
      statusBadge(mistake.status),
      knowledgeTag(mistake.knowledgePoint),
      createElement("span", "tag", mistake.errorType)
    );
    const question = createElement("p", "mistake-question", displayQuestion(mistake));
    const matchedParts = matchingMistakeParts(mistake, state.mistakeQuery);
    const detail = createElement("div", "mistake-detail");
    detail.append(
      createElement(
        "span",
        "",
        `录入于 ${formatDate(mistake.createdAt)}`
      ),
      createElement(
        "span",
        "",
        mistake.attemptCount
          ? `已重做 ${mistake.attemptCount} 次`
          : "还没有重做"
      ),
      createElement("span", "", formatRelativeDate(mistake.dueAt))
    );
    main.append(line, question);
    if (matchedParts.length) {
      const terms = normalizeSearchTerms(state.mistakeQuery);
      const matchLine = createElement("p", "mistake-part-match");
      matchLine.append(
        createElement("span", "mistake-part-match-label", "匹配小问")
      );
      matchedParts.slice(0, 2).forEach((part, index) => {
        if (index) matchLine.append(document.createTextNode("；"));
        const piece = createElement("span", "mistake-part-match-text");
        const label = readableText(part.label);
        const prompt = readableText(part.prompt);
        if (label) {
          piece.append(
            createElement(
              "span",
              "mistake-part-match-name",
              prompt ? `${label} · ` : label
            )
          );
        }
        appendHighlightedText(piece, prompt, terms);
        matchLine.append(piece);
      });
      main.append(matchLine);
    }
    if (mistake.attachments?.length) {
      const images = createElement("div", "mistake-attachments");
      for (const attachment of mistake.attachments) {
        images.append(createAttachmentImage(attachment));
      }
      main.append(images);
    }
    main.append(detail);

    const actions = createElement("div", "mistake-actions");
    const reviewButton = createElement(
      "button",
      "small-action",
      mistake.status === "mastered" ? "再巩固" : "去重做"
    );
    reviewButton.type = "button";
    reviewButton.dataset.reviewId = mistake.id;

    const editButton = createElement("button", "small-action", "修改");
    editButton.type = "button";
    editButton.title = "修改这道错题";
    editButton.dataset.editId = mistake.id;
    editButton.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 4.2-1 10.6-10.6-3.2-3.2L5 15.8 4 20ZM13.8 7l3.2 3.2" /></svg><span>修改</span>';

    const deleteButton = createElement("button", "small-action danger");
    deleteButton.type = "button";
    deleteButton.title = "删除这道错题";
    deleteButton.dataset.deleteId = mistake.id;
    deleteButton.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M9 7V4.5h6V7M7 7l1 12h8l1-12M10 10.5v5M14 10.5v5" /></svg>';
    actions.append(reviewButton, editButton, deleteButton);
    card.append(number, main, actions);
    target.append(card);
  });

  renderMistakePagination(items.length);
}

function applyCurriculumData(data) {
  if (!data) return;
  state.curriculum = data;
  const currentLabel = data.currentTextbook?.displayName || "未设置";
  const knowledgeLabel = $("#current-textbook-label");
  if (knowledgeLabel) knowledgeLabel.textContent = currentLabel;
  syncCurrentTextbookBadge(data.currentTextbook);
  const sidebarLabel = $("#student-textbook-label");
  if (sidebarLabel) {
    sidebarLabel.textContent = data.currentTextbook
      ? `小学数学 · ${currentLabel}`
      : "小学数学";
  }
}

async function loadKnowledge() {
  const [summaryResult, baseResult, curriculumResult, unmappedResult] = await Promise.allSettled([
    api("/api/knowledge-points"),
    api("/api/knowledge-base"),
    api("/api/curriculum"),
    api("/api/curriculum/unmapped")
  ]);
  if (summaryResult.status === "fulfilled") {
    state.knowledge = summaryResult.value;
  }
  if (baseResult.status === "fulfilled") {
    state.knowledgeBase = baseResult.value;
  }
  if (curriculumResult.status === "fulfilled") {
    applyCurriculumData(curriculumResult.value);
  }
  if (unmappedResult.status === "fulfilled") {
    state.curriculumUnmapped = unmappedResult.value;
  }
  renderKnowledge();
  renderKnowledgeBase();
  renderCurriculumUnmapped();
  renderWeakness();
  const failures = [
    summaryResult.status === "rejected"
      ? `知识点统计：${summaryResult.reason?.message || "加载失败"}`
      : null,
    baseResult.status === "rejected"
      ? `知识库：${baseResult.reason?.message || "加载失败"}`
      : null,
    curriculumResult.status === "rejected"
      ? `教材目录：${curriculumResult.reason?.message || "加载失败"}`
      : null,
    unmappedResult.status === "rejected"
      ? `未映射处理：${unmappedResult.reason?.message || "加载失败"}`
      : null
  ].filter(Boolean);
  if (failures.length) {
    throw new Error(failures.join("；"));
  }
}

const textbookSemesterLabels = {
  upper: "上册",
  lower: "下册",
  full: "上册/下册"
};

function syncCurrentTextbookBadge(textbook) {
  const badge = $("#current-textbook-review");
  if (!badge) return;
  const status = textbook?.reviewStatus;
  if (!status) {
    badge.hidden = true;
    badge.textContent = "";
    badge.removeAttribute("data-status");
    return;
  }
  badge.hidden = false;
  badge.textContent = curriculumReviewLabel(status);
  badge.dataset.status = status;
}

function curriculumReviewLabel(status) {
  if (status === "unreviewed") return "待教师审核";
  if (status === "self_reviewed") return "已自检";
  if (status === "teacher_reviewed") return "教师已审核";
  return status || "未记录";
}

const settingsSubjectLabels = { math: "数学", chinese: "语文", english: "英语" };

function settingsTextbookSubject(textbook) {
  const subject = textbook?.subject;
  return settingsSubjectLabels[subject] ? subject : "math";
}

function setSettingsSubject(subject) {
  if (!settingsSubjectLabels[subject]) return;
  state.settingsSubject = subject;
  renderSettings();
}

function syncSettingsSubjectTabs() {
  const subject = state.settingsSubject;
  $$("#settings-subject-tabs [data-settings-subject]").forEach((button) => {
    const active = button.dataset.settingsSubject === subject;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
  const note = $("#settings-textbook-note");
  if (note) {
    note.textContent =
      subject === "math"
        ? "切换会重新映射错题。"
        : `${settingsSubjectLabels[subject]}字词使用这本教材。`;
  }
}

function renderSettingsCurrent(subject) {
  const currentLabel = $("#settings-current-textbook");
  const autoButton = $("#settings-vocab-auto-button");
  if (subject === "math") {
    const current = state.curriculum?.currentTextbook;
    if (currentLabel) {
      currentLabel.textContent = current ? `当前：${current.displayName}` : "未设置";
    }
    if (autoButton) autoButton.hidden = true;
    return;
  }
  const options = state.vocab.textbookOptions?.[subject];
  if (autoButton) autoButton.hidden = !options || options.isDefault;
  if (!currentLabel) return;
  if (!options) {
    currentLabel.textContent = "加载中…";
    return;
  }
  if (!options.currentTextbookId) {
    currentLabel.textContent = "当前：暂无教材";
    return;
  }
  const name =
    options.textbooks.find(
      (textbook) => textbook.id === options.currentTextbookId
    )?.name || `#${options.currentTextbookId}`;
  currentLabel.textContent = `当前：${name}${options.isDefault ? "（自动）" : ""}`;
}

function renderSettingsCard(list, { id, name, subtitle, isCurrent, retired, badges, actions }) {
  const card = createElement(
    "article",
    `settings-textbook-card${isCurrent ? " is-current" : ""}${
      retired ? " is-retired" : ""
    }`
  );
  const titleId = `settings-textbook-title-${id}`;
  card.setAttribute("aria-labelledby", titleId);
  const head = createElement("div", "settings-textbook-head");
  const titleBlock = createElement("div", "settings-textbook-title-block");
  const title = createElement("h3", "settings-textbook-title");
  title.id = titleId;
  title.tabIndex = -1;
  title.append(createElement("strong", "", name));
  titleBlock.append(
    title,
    createElement("p", "settings-textbook-subtitle", subtitle)
  );
  const badgeBox = createElement("div", "settings-textbook-badges");
  badgeBox.append(...badges);
  head.append(titleBlock, badgeBox);
  card.append(head);
  if (actions?.length) {
    const actionBox = createElement("div", "settings-textbook-actions");
    actionBox.append(...actions);
    card.append(actionBox);
  }
  list.append(card);
}

function renderMathTextbookCards(list) {
  const data = state.curriculum;
  if (!data) {
    list.append(createElement("p", "curriculum-history-empty", "教材目录加载中…"));
    return;
  }
  const currentId = data.currentTextbook?.id;
  const textbooks = (data.allTextbooks || data.textbooks || []).filter(
    (textbook) => settingsTextbookSubject(textbook) === "math"
  );
  if (!textbooks.length) {
    list.append(
      createElement("p", "curriculum-history-empty", "还没有数学教材目录。")
    );
    return;
  }
  for (const textbook of textbooks) {
    const isCurrent = textbook.id === currentId;
    const selectable = Boolean(textbook.selectable);
    const badges = [
      createElement(
        "span",
        `settings-badge settings-badge-${textbook.reviewStatus || "unknown"}`,
        curriculumReviewLabel(textbook.reviewStatus)
      )
    ];
    if (isCurrent) {
      badges.push(createElement("span", "settings-badge is-current", "当前教材"));
    }
    if (!selectable) {
      badges.push(createElement("span", "settings-badge is-retired", "已下架"));
    }
    const actions = [];
    if (!isCurrent && !selectable) {
      actions.push(createElement("span", "settings-retired-note", "已下架，不可切换。"));
    } else if (!isCurrent) {
      const button = createElement("button", "secondary-button compact", "切换");
      button.type = "button";
      button.setAttribute("aria-label", `切换到 ${textbook.displayName}`);
      button.addEventListener("click", () => openCurriculumDialog(textbook.id));
      actions.push(button);
    }
    renderSettingsCard(list, {
      id: textbook.id,
      name: textbook.displayName,
      subtitle: `${textbook.publisher} · ${textbook.grade} 年级 · ${
        textbookSemesterLabels[textbook.semester] || textbook.semester
      }`,
      isCurrent,
      retired: !selectable,
      badges,
      actions
    });
  }
}

function renderVocabTextbookCards(list, subject) {
  const options = state.vocab.textbookOptions?.[subject];
  if (!options) {
    list.append(createElement("p", "curriculum-history-empty", "教材列表加载中…"));
    return;
  }
  const textbooks = options.textbooks.filter(
    (textbook) => textbook.kind !== "wordbook"
  );
  if (!textbooks.length) {
    list.append(
      createElement(
        "p",
        "curriculum-history-empty",
        `还没有${settingsSubjectLabels[subject]}字词教材。`
      )
    );
    return;
  }
  for (const textbook of textbooks) {
    const isCurrent = textbook.id === options.currentTextbookId;
    const badges = isCurrent
      ? [createElement("span", "settings-badge is-current", "当前教材")]
      : [];
    const actions = [];
    if (!isCurrent || options.isDefault) {
      const button = createElement("button", "secondary-button compact", "使用此教材");
      button.type = "button";
      button.setAttribute("aria-label", `使用 ${textbook.name}`);
      button.addEventListener("click", () => {
        applyVocabTextbook(state.settingsSubject, textbook.id);
      });
      actions.push(button);
    }
    renderSettingsCard(list, {
      id: `vocab-${textbook.id}`,
      name: textbook.name,
      subtitle: `${textbook.grade} 年级 · ${
        textbookSemesterLabels[textbook.semester] || textbook.semester
      }`,
      isCurrent,
      badges,
      actions
    });
  }
}

function renderSettings() {
  const list = $("#settings-textbook-list");
  if (!list) return;
  const subject = settingsSubjectLabels[state.settingsSubject]
    ? state.settingsSubject
    : "math";
  state.settingsSubject = subject;
  syncSettingsSubjectTabs();
  renderSettingsCurrent(subject);
  const indexLabel = $("#settings-index-textbook");
  if (indexLabel) {
    indexLabel.textContent =
      state.curriculum?.currentTextbook?.displayName || "未设置";
  }
  renderFamilySettingsIndex();
  renderVocabLibraryCards();
  list.replaceChildren();
  if (subject === "math") renderMathTextbookCards(list);
  else renderVocabTextbookCards(list, subject);
}

function renderVocabChineseTraining() {
  const plan = state.vocab.chineseTrainingPlan;
  const explicitId = state.vocab.settings?.textbooks?.chinese ?? null;
  const options = state.vocab.textbookOptions?.chinese;
  const textbook = options?.textbooks?.find((book) => book.id === explicitId);
  const label = $("#vocab-chinese-plan-book");
  const days = $("#vocab-chinese-training-days");
  const submit = $("#vocab-chinese-plan-form button[type='submit']");
  if (label) {
    if (!explicitId) {
      label.textContent = "尚未显式选择语文教材，请先在上方教材管理中设置。";
    } else if (!textbook) {
      label.textContent = "当前语文教材已失效，请重新选择。";
    } else {
      label.textContent = `当前教材：${textbook.name}`;
    }
  }
  const enabled = Boolean(explicitId && textbook);
  if (days) {
    days.disabled = !enabled;
    if (enabled && document.activeElement !== days) {
      days.value = String(plan?.durationDays || plan?.recommendedDays || 1);
    }
  }
  if (submit) submit.disabled = !enabled;
}

async function loadVocabChineseTrainingPlan() {
  const textbookId = state.vocab.settings?.textbooks?.chinese ?? null;
  if (!textbookId) {
    state.vocab.chineseTrainingPlan = null;
    renderVocabChineseTraining();
    return;
  }
  try {
    state.vocab.chineseTrainingPlan = await api(
      `/api/vocab/training-plan?subject=chinese&textbookId=${textbookId}`
    );
  } catch {
    state.vocab.chineseTrainingPlan = null;
  }
  renderVocabChineseTraining();
}

async function loadSettings() {
  if (!state.family.loaded) {
    await loadFamilyContext({ silent: true });
  }
  const historyInput = $("#curriculum-history-mistake");
  if (historyInput) historyInput.value = "";
  state.curriculumHistoryMistake = null;
  const [
    curriculumResult,
    historyResult,
    familyAuditResult,
    vocabSettingsResult,
    chineseTextbooksResult,
    englishTextbooksResult
  ] = await Promise.allSettled([
    api("/api/curriculum"),
    api("/api/curriculum/switches?limit=10"),
    api("/api/family/audit?limit=20"),
    api("/api/vocab/settings"),
    api("/api/vocab/textbooks?subject=chinese"),
    api("/api/vocab/textbooks?subject=english")
  ]);
  if (curriculumResult.status === "fulfilled") {
    applyCurriculumData(curriculumResult.value);
  }
  if (historyResult.status === "fulfilled") {
    state.curriculumHistory = historyResult.value;
  }
  if (familyAuditResult.status === "fulfilled") {
    state.familyAudit = familyAuditResult.value;
  }
  if (vocabSettingsResult.status === "fulfilled") {
    state.vocab.settings = vocabSettingsResult.value;
    renderVocabSettings();
  }
  const textbookOptions = {
    chinese:
      chineseTextbooksResult.status === "fulfilled"
        ? chineseTextbooksResult.value
        : state.vocab.textbookOptions.chinese,
    english:
      englishTextbooksResult.status === "fulfilled"
        ? englishTextbooksResult.value
        : state.vocab.textbookOptions.english
  };
  state.vocab.textbookOptions = textbookOptions;
  await loadVocabChineseTrainingPlan();
  renderSettings();
  renderCurriculumHistory();
  renderFamilyAudit();
  const failures = [
    curriculumResult.status === "rejected"
      ? `教材目录：${curriculumResult.reason?.message || "加载失败"}`
      : null,
    historyResult.status === "rejected"
      ? `切换审计：${historyResult.reason?.message || "加载失败"}`
      : null,
    familyAuditResult.status === "rejected"
      ? `家庭审计：${familyAuditResult.reason?.message || "加载失败"}`
      : null,
    vocabSettingsResult.status === "rejected"
      ? `字词设置：${vocabSettingsResult.reason?.message || "加载失败"}`
      : null
  ].filter(Boolean);
  if (failures.length) {
    throw new Error(failures.join("；"));
  }
}

function subjectBookOptionText(book, subject) {
  const kind = subject === "english" && book.kind === "wordbook" ? "词书" : "教材";
  const grade = book.grade ? gradeLabel(book.grade) : "年级未记录";
  const semester = textbookSemesterLabels[book.semester] || "";
  return `${book.name} · ${kind} · ${grade}${semester ? ` · ${semester}` : ""}`;
}

function subjectBookDisplayName(subjectData, subject) {
  if (!subjectData) return "尚未设置";
  if (subject === "math") {
    return subjectData.currentTextbook?.displayName || "尚未设置";
  }
  const current = (subjectData.textbooks || []).find(
    (book) => Number(book.id) === Number(subjectData.currentTextbookId)
  );
  if (current) return current.name;
  if (subjectData.isDefault) return "自动选择";
  return "尚未设置";
}

function renderSubjectCard({ subject, subjectData, student }) {
  const label = settingsSubjectLabels[subject];
  const card = createElement("article", "subject-book-card");
  const head = createElement("div", "subject-book-card-head");
  const title = createElement("div");
  title.append(
    createElement("span", "section-kicker", "学科设置"),
    createElement("h3", "", label)
  );
  const badges = createElement("div", "subject-book-badges");
  if (subjectData?.currentTextbookId) {
    badges.append(createElement("span", "settings-badge is-current", "已设置"));
  } else {
    badges.append(createElement("span", "settings-badge", "未设置"));
  }
  head.append(title, badges);
  card.append(head);

  const current = createElement("p", "subject-book-current");
  current.append(
    createElement("span", "", "当前："),
    createElement(
      "strong",
      "",
      subjectBookDisplayName(subjectData, subject)
    )
  );
  if (subject !== "math" && subjectData?.isDefault) {
    current.append(createElement("span", "tag", "自动选择"));
  }
  card.append(current);

  if (subject === "math") {
    if (subjectData?.currentTextbook) {
      card.append(
        createElement(
          "p",
          "curriculum-note",
          "已有数学教材，修改必须进入预演、确认、执行流程；错题会重新映射。"
        )
      );
      const button = createElement("button", "secondary-button", "切换数学教材");
      button.type = "button";
      button.addEventListener("click", () =>
        openCurriculumDialog(null, { studentId: student.id })
      );
      card.append(button);
    } else {
      const textbooks = subjectData?.textbooks || [];
      if (!textbooks.length) {
        card.append(
          createElement("p", "curriculum-note", "暂时没有可选的数学教材。")
        );
      } else {
        const field = document.createElement("label");
        field.className = "field";
        field.append(createElement("span", "", "首次设置数学教材"));
        const select = document.createElement("select");
        select.id = `subject-math-first-${student.id}`;
        for (const book of textbooks) {
          const option = createElement("option", "", subjectBookOptionText(book, subject));
          option.value = String(book.id);
          select.append(option);
        }
        field.append(select);
        const button = createElement("button", "primary-button", "设置数学教材");
        button.type = "button";
        button.addEventListener("click", () =>
          assignFirstMathTextbook(button, student.id, Number(select.value))
        );
        card.append(field, button);
      }
    }
    return card;
  }

  const textbooks =
    subject === "chinese"
      ? (subjectData?.textbooks || []).filter((book) => book.kind !== "wordbook")
      : subjectData?.textbooks || [];
  if (!textbooks.length) {
    card.append(
      createElement(
        "p",
        "curriculum-note",
        subject === "english" ? "暂时没有可选的英语教材或词书。" : "暂时没有可选的语文教材。"
      )
    );
    return card;
  }
  const field = document.createElement("label");
  field.className = "field";
  field.append(
    createElement("span", "", subject === "english" ? "选择教材或词书" : "选择语文教材")
  );
  const select = document.createElement("select");
  select.id = `subject-book-select-${student.id}-${subject}`;
  const automatic = createElement("option", "", "自动选择（不指定）");
  automatic.value = "";
  select.append(automatic);
  for (const book of textbooks) {
    const option = createElement("option", "", subjectBookOptionText(book, subject));
    option.value = String(book.id);
    select.append(option);
  }
  select.value = subjectData?.currentTextbookId
    ? String(subjectData.currentTextbookId)
    : "";
  field.append(select);
  const button = createElement(
    "primary-button",
    "",
    subject === "english" ? "保存英语词书" : "保存语文教材"
  );
  button.type = "button";
  button.addEventListener("click", () =>
    saveVocabSubjectBook(
      button,
      student.id,
      subject,
      select.value ? Number(select.value) : null
    )
  );
  card.append(field, button);
  return card;
}

function renderSubjectSettings() {
  const body = $("#settings-subjects-body");
  const studentSelect = $("#settings-subjects-student");
  const currentLabel = $("#settings-subjects-current");
  if (!body) return;
  const selectedId = Number(state.subjectSettings.studentId || state.family.currentStudentId || 0);
  if (studentSelect) {
    const previous = String(selectedId || "");
    studentSelect.replaceChildren();
    if (!state.family.students.length) {
      const option = createElement("option", "", "暂无孩子档案");
      option.value = "";
      studentSelect.append(option);
    } else {
      for (const student of state.family.students) {
        const option = createElement(
          "option",
          "",
          `${student.name} · ${gradeLabel(student.grade)}`
        );
        option.value = String(student.id);
        studentSelect.append(option);
      }
      studentSelect.value = state.family.students.some(
        (student) => Number(student.id) === selectedId
      )
        ? String(selectedId)
        : String(state.family.currentStudentId || state.family.students[0].id);
    }
    if (previous && document.activeElement === studentSelect) {
      studentSelect.value = previous;
    }
  }
  const data = state.subjectSettings.data;
  if (currentLabel) {
    currentLabel.textContent = data
      ? `${data.student.name} · ${gradeLabel(data.student.grade)}`
      : state.subjectSettings.loading
        ? "正在加载…"
        : "尚未选择孩子";
  }
  body.replaceChildren();
  if (state.subjectSettings.error) {
    body.append(
      createElement("p", "curriculum-history-empty", state.subjectSettings.error)
    );
    const retry = createElement("button", "secondary-button compact", "重新加载");
    retry.type = "button";
    retry.addEventListener("click", () =>
      loadSubjectSettings(state.subjectSettings.studentId).catch((error) =>
        showToast(error.message, true)
      )
    );
    body.append(retry);
    return;
  }
  if (state.subjectSettings.loading && !data) {
    body.append(createElement("p", "curriculum-history-empty", "正在读取学科教材…"));
    return;
  }
  if (!data) {
    body.append(
      createElement("p", "curriculum-history-empty", "请选择孩子后查看学科设置。")
    );
    return;
  }
  for (const subject of ["math", "chinese", "english"]) {
    body.append(
      renderSubjectCard({
        subject,
        subjectData: data.subjects?.[subject] || null,
        student: data.student
      })
    );
  }
}

async function loadSubjectSettings(studentId = null) {
  if (!state.family.loaded) {
    await loadFamilyContext({ silent: true });
  }
  const candidate = Number(
    studentId || state.subjectSettings.studentId || state.family.currentStudentId || 0
  );
  const id = state.family.students.some((student) => Number(student.id) === candidate)
    ? candidate
    : Number(state.family.currentStudentId || state.family.students[0]?.id || 0);
  const request = state.subjectSettings.request + 1;
  state.subjectSettings.request = request;
  state.subjectSettings.studentId = id || null;
  state.subjectSettings.loading = true;
  state.subjectSettings.error = "";
  if (!id) {
    state.subjectSettings.loading = false;
    state.subjectSettings.data = null;
    state.subjectSettings.error = "家庭里还没有可用的孩子档案。";
    renderSubjectSettings();
    return;
  }
  renderSubjectSettings();
  try {
    const data = await api(`/api/family/students/${id}/subject-books`);
    if (request !== state.subjectSettings.request) return;
    state.subjectSettings.data = data;
    state.subjectSettings.loading = false;
    renderSubjectSettings();
  } catch (error) {
    if (request !== state.subjectSettings.request) return;
    state.subjectSettings.loading = false;
    state.subjectSettings.error = error.message;
    renderSubjectSettings();
    throw error;
  }
}

async function refreshFamilyAuditSoon() {
  try {
    state.familyAudit = await api("/api/family/audit?limit=20");
    renderFamilyAudit();
  } catch {
    // 审计刷新失败不阻塞当前操作
  }
}

async function afterSubjectBookSaved(studentId, message) {
  showToast(message);
  await loadFamilyContext({ silent: true });
  await loadSubjectSettings(studentId);
  refreshFamilyAuditSoon();
  if (Number(studentId) === Number(state.family.currentStudentId)) {
    try {
      await loadBootstrap();
      const refresh = await refreshAll();
      if (!refresh.ok) {
        showToast("设置已保存，但部分学习页面刷新失败，请手动刷新", true);
      }
    } catch (error) {
      showToast(`设置已保存，但页面刷新失败：${error.message}`, true);
    }
  }
}

async function assignFirstMathTextbook(button, studentId, textbookId) {
  const data = state.subjectSettings.data;
  const student = data?.student || findFamilyStudent(studentId);
  const textbook = data?.subjects?.math?.textbooks?.find(
    (book) => Number(book.id) === Number(textbookId)
  );
  if (!student || !textbook) {
    showToast("请选择有效的数学教材", true);
    return;
  }
  let confirmCrossGrade = false;
  let gradeChangeReason = "";
  if (Number(textbook.grade) !== Number(student.grade)) {
    const answer = await promptCrossGradeReason({
      title: "确认跨年级设置数学教材",
      message: `${student.name} 当前${gradeLabel(
        student.grade
      )}，所选教材为${gradeLabel(textbook.grade)}。跨年级使用需要确认并填写原因。`
    });
    if (!answer) return;
    confirmCrossGrade = true;
    gradeChangeReason = answer.reason;
  }
  setBusy(button, true, "保存中…");
  try {
    await api(`/api/family/students/${studentId}/subject-books`, {
      method: "PUT",
      body: JSON.stringify({
        subject: "math",
        textbookId,
        confirmCrossGrade,
        gradeChangeReason
      })
    });
    await afterSubjectBookSaved(
      studentId,
      confirmCrossGrade
        ? "数学教材已设置，跨年级原因已写入审计"
        : "数学教材已设置"
    );
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
  }
}

async function saveVocabSubjectBook(button, studentId, subject, textbookId) {
  const message =
    subject === "english"
      ? textbookId
        ? "英语词书已保存"
        : "英语已恢复自动选择"
      : textbookId
        ? "语文教材已保存"
        : "语文已恢复自动选择";
  setBusy(button, true, "保存中…");
  try {
    await api(`/api/family/students/${studentId}/subject-books`, {
      method: "PUT",
      body: JSON.stringify({ subject, textbookId })
    });
    await afterSubjectBookSaved(studentId, message);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
  }
}

async function syncSettingsAfterSwitch() {
  const settingsPanel = $('[data-view-panel="settings"]');
  if (settingsPanel?.classList.contains("is-active")) {
    try {
      await loadSettings();
    } catch (error) {
      showToast(error.message, true);
    }
  }
}

function focusCurrentTextbookCard() {
  const currentId = state.curriculum?.currentTextbook?.id;
  const heading = currentId
    ? $(`#settings-textbook-title-${currentId}`)
    : null;
  const target = heading || $("#settings-title");
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
}

function focusKnowledgeAfterSwitch() {
  const target = $("#knowledge-title");
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest" });
}

function renderKnowledge() {
  const summary = $("#knowledge-summary");
  const grid = $("#knowledge-grid");
  summary.replaceChildren();
  grid.replaceChildren();

  const studied = state.knowledge.filter((item) => item.total > 0);
  const weak = studied.filter((item) => item.mastery < 70);
  const totalMistakes = studied.reduce((total, item) => total + item.total, 0);
  const mastered = studied.reduce((total, item) => total + item.mastered, 0);

  const summaryItems = [
    {
      label: "已覆盖知识点",
      value: studied.length,
      note: `共 ${state.knowledge.length} 个知识点 · ${
        state.curriculum?.currentTextbook?.displayName || "当前教材"
      }`
    },
    {
      label: "需要重点巩固",
      value: weak.length,
      note: "掌握度低于 70%"
    },
    {
      label: "错题掌握率",
      value: totalMistakes ? `${Math.round((mastered / totalMistakes) * 100)}%` : "--",
      note: `已掌握 ${mastered} / ${totalMistakes} 道`
    }
  ];

  for (const item of summaryItems) {
    const card = createElement("article", "knowledge-hero-stat");
    card.append(
      createElement("small", "", item.label),
      createElement("strong", "", item.value),
      createElement("span", "", item.note)
    );
    summary.append(card);
  }

  const sorted = [...state.knowledge].sort((a, b) => {
    const unitA = a.unitNo ?? Number.MAX_SAFE_INTEGER;
    const unitB = b.unitNo ?? Number.MAX_SAFE_INTEGER;
    if (unitA !== unitB) return unitA - unitB;
    if (a.mastery === null && b.mastery === null) return a.id - b.id;
    if (a.mastery === null) return 1;
    if (b.mastery === null) return -1;
    return a.mastery - b.mastery || b.total - a.total;
  });

  let currentUnit = null;
  for (const point of sorted) {
    const unitLabel = !point.mapped
      ? "当前教材未覆盖/待归类"
      : point.teachingUnitNo == null
        ? `附加板块 · ${point.unitTitle}`
        : `第 ${point.teachingUnitNo} 单元 · ${point.unitTitle}`;
    if (unitLabel !== currentUnit) {
      currentUnit = unitLabel;
      const heading = createElement("div", "knowledge-unit-heading");
      heading.append(
        createElement("span", "", unitLabel),
        createElement(
          "small",
          "",
          point.textbookLabel || state.curriculum?.currentTextbook?.displayName || ""
        )
      );
      grid.append(heading);
    }
    const card = createElement(
      "article",
      `knowledge-card${point.mastery === null ? " is-empty" : point.mastery < 70 ? " is-weak" : ""}`
    );
    const head = createElement("div", "knowledge-card-head");
    head.append(createElement("h3", "", point.name));
    if (point.reviewStatus === "unreviewed") {
      head.append(
        createElement("span", "review-badge review-unreviewed", "待教师审核")
      );
    }
    if (!point.mapped) {
      card.classList.add("is-unmapped");
    }
    const score = createElement("div", "knowledge-score");
    if (point.mastery === null) {
      score.append(document.createTextNode("--"));
    } else {
      score.append(document.createTextNode(String(point.mastery)));
      score.append(createElement("small", "", "%"));
    }
    head.append(score);
    card.append(head);

    const track = createElement("div", "mastery-track");
    const bar = createElement("i", point.mastery >= 70 ? "is-good" : "");
    bar.style.width = `${point.mastery ?? 0}%`;
    track.append(bar);
    card.append(track);

    const meta = createElement("div", "knowledge-meta");
    meta.append(
      createElement(
        "span",
        "",
        point.mapped ? point.unitTitle || "当前教材知识点" : "需要归类"
      ),
      createElement("span", "", point.total ? `${point.total} 道错题` : "暂无题目"),
      createElement(
        "span",
        "",
        point.total
          ? `待复习 ${point.new ?? 0} · 练习中 ${point.practicing ?? 0} · 需巩固 ${point.relearning ?? 0}`
          : "尚未覆盖"
      )
    );
    card.append(meta);

    if (point.mastery !== null && point.mastery < 70) {
      card.append(
        createElement(
          "p",
          "knowledge-card-note",
          "建议先独立重做错题，再用同类练习确认是否真正掌握。"
        )
      );
    }
    grid.append(card);
  }
}

const reviewLabels = {
  unreviewed: "未审核",
  self_reviewed: "项目自检",
  teacher_reviewed: "教师已审"
};

const chunkKindLabels = {
  concept: "核心概念",
  method: "方法与步骤",
  condition: "适用条件",
  common_error: "常见错误",
  example: "典型例题"
};

function knowledgeMetaLine(label, values) {
  const row = createElement("div", "knowledge-meta-row");
  row.append(createElement("span", "knowledge-meta-label", label));
  const content = createElement("div", "knowledge-meta-values");
  for (const value of values) {
    content.append(createElement("span", "tag", value));
  }
  row.append(content);
  return row;
}

function renderKnowledgeBase() {
  const meta = $("#knowledge-base-meta");
  const list = $("#knowledge-library-list");
  if (!meta || !list || !state.knowledgeBase) return;
  const { stats, cards } = state.knowledgeBase;
  meta.textContent = `${stats.knowledgePoints} 张知识卡片 · ${stats.chunks} 个知识片段 · ${stats.sources} 个来源 · ${stats.textbookVersion}`;
  list.replaceChildren();

  for (const card of cards) {
    const details = createElement("details", "knowledge-library-card");
    const summary = createElement("summary", "knowledge-library-summary");
    const titleWrap = createElement("div", "knowledge-library-title");
    titleWrap.append(
      createElement("strong", "", card.name),
      createElement("span", "", card.unit)
    );
    summary.append(
      titleWrap,
      createElement(
        "span",
        `review-badge review-${card.reviewStatus}`,
        reviewLabels[card.reviewStatus] || card.reviewStatus
      )
    );
    details.append(summary);

    const body = createElement("div", "knowledge-library-body");
    body.append(createElement("p", "knowledge-summary-text", card.summary));
    if (card.aliases.length) {
      body.append(knowledgeMetaLine("别名", card.aliases));
    }
    if (card.prerequisites.length) {
      body.append(knowledgeMetaLine("前置知识", card.prerequisites));
    }

    const method = createElement("div", "knowledge-method");
    method.append(createElement("h4", "", "方法与步骤"));
    const ordered = document.createElement("ol");
    for (const step of card.steps) ordered.append(createElement("li", "", step));
    method.append(ordered);
    body.append(method);

    const common = createElement("div", "knowledge-common-errors");
    common.append(createElement("h4", "", "常见误区"));
    const commonList = document.createElement("ul");
    for (const error of card.commonErrors) {
      commonList.append(createElement("li", "", error));
    }
    common.append(commonList);
    body.append(common);

    const chunkGrid = createElement("div", "knowledge-chunk-grid");
    for (const chunk of card.chunks) {
      const article = createElement("article", "knowledge-chunk");
      article.append(
        createElement(
          "span",
          "knowledge-chunk-kind",
          chunkKindLabels[chunk.kind] || chunk.kind
        ),
        createElement("h4", "", chunk.title),
        createElement("p", "", chunk.content),
        createElement("small", "knowledge-citation", chunk.citation)
      );
      chunkGrid.append(article);
    }
    body.append(chunkGrid);

    const sources = createElement("div", "knowledge-sources");
    sources.append(createElement("h4", "", "来源与版本"));
    for (const source of card.sources) {
      const item = createElement("div", "knowledge-source");
      item.append(
        createElement("strong", "", source.title),
        createElement("span", "", `${source.publisher} · ${source.edition}`),
        createElement("p", "", source.note),
        createElement("small", "knowledge-citation", source.citation)
      );
      sources.append(item);
    }
    body.append(sources);
    details.append(body);
    list.append(details);
  }
}

const curriculumStatusLabels = {
  exact: "精确",
  renamed: "改名",
  merged: "合并",
  split: "拆分",
  uncovered: "未覆盖",
  restored: "历史还原",
  manual: "人工确认",
  unmapped: "待归类",
  conflict: "冲突"
};

function curriculumStatusBadge(status) {
  return createElement(
    "span",
    `curriculum-status curriculum-status-${status}`,
    curriculumStatusLabels[status] || status || "待处理"
  );
}

function curriculumPointOptions(points, selectedId = null) {
  const fragment = document.createDocumentFragment();
  let currentUnit = null;
  for (const point of points) {
    const unit =
      point.teachingUnitNo == null
        ? `附加板块 · ${point.unitTitle}`
        : `第 ${point.teachingUnitNo} 单元 · ${point.unitTitle}`;
    if (unit !== currentUnit) {
      currentUnit = unit;
      const group = document.createElement("optgroup");
      group.label = unit;
      fragment.append(group);
    }
    const option = createElement("option", "", point.name);
    option.value = String(point.id);
    option.selected = Number(selectedId) === point.id;
    fragment.lastElementChild.append(option);
  }
  return fragment;
}

function renderCurriculumUnmapped() {
  const panel = $("#curriculum-unmapped");
  const list = $("#curriculum-unmapped-list");
  const count = $("#curriculum-unmapped-count");
  if (!panel || !list) return;
  const data = state.curriculumUnmapped;
  const items = data?.items || [];
  panel.hidden = items.length === 0;
  if (!items.length) {
    list.replaceChildren();
    return;
  }
  count.textContent = `${items.length} 道待处理`;
  list.replaceChildren();
  for (const item of items) {
    const row = createElement("article", "curriculum-unmapped-item");
    const main = createElement("div", "curriculum-unmapped-main");
    const head = createElement("div", "curriculum-unmapped-head");
    head.append(
      createElement("strong", "", displayQuestion(item) || `错题 #${item.id}`),
      curriculumStatusBadge(item.curriculumStatus)
    );
    main.append(
      head,
      createElement(
        "span",
        "curriculum-unmapped-meta",
        `当前记录：${item.knowledgePoint || "待归类"}`
      )
    );
    const controls = createElement("div", "curriculum-unmapped-controls");
    const select = document.createElement("select");
    select.setAttribute("aria-label", `为错题 ${item.id} 选择当前教材知识点`);
    const placeholder = createElement("option", "", "请选择当前教材知识点");
    placeholder.value = "";
    select.append(placeholder);
    select.append(curriculumPointOptions(data.targetPoints || []));
    const button = createElement("button", "secondary-button compact", "归类");
    button.type = "button";
    button.addEventListener("click", async () => {
      if (!select.value) {
        showToast("请选择一个当前教材知识点", true);
        return;
      }
      setBusy(button, true, "归类中…");
      try {
        await api(`/api/curriculum/mistakes/${item.id}/resolve`, {
          method: "POST",
          headers: { "Idempotency-Key": createRequestKey() },
          body: JSON.stringify({
            targetCurriculumPointId: Number(select.value)
          })
        });
        showToast("已归类到当前教材知识点");
        await Promise.allSettled([
          loadKnowledge(),
          loadQuestions(),
          loadDashboard()
        ]);
      } catch (error) {
        showToast(error.message, true);
      } finally {
        setBusy(button, false);
      }
    });
    controls.append(select, button);
    row.append(main, controls);
    list.append(row);
  }
}

async function loadCurriculumHistory(mistakeId = null) {
  const query = mistakeId
    ? `?mistakeId=${encodeURIComponent(mistakeId)}&limit=20`
    : "?limit=10";
  try {
    state.curriculumHistory = await api(`/api/curriculum/switches${query}`);
    state.curriculumHistoryMistake = mistakeId || null;
    renderCurriculumHistory();
  } catch (error) {
    showToast(error.message, true);
  }
}

const FAMILY_AUDIT_ACTION_LABELS = Object.freeze({
  "student.current_selected": "切换当前孩子",
  "student.curriculum_switched": "教材切换",
  "student.math_textbook_assigned": "首次设置数学教材",
  "student.vocab_textbook_selected": "设置语文/英语教材",
  "student.created": "创建孩子档案",
  "student.updated": "编辑孩子档案",
  "student.archived": "归档孩子档案",
  "device.pairing_code_created": "生成设备配对码",
  "device.paired": "设备配对",
  "device.rebound": "设备改绑",
  "device.revoked": "吊销设备",
  "family.updated": "编辑家庭信息",
  "family.login": "家长登录",
  "family.logout": "家长登出"
});

function familyAuditActionLabel(action) {
  return FAMILY_AUDIT_ACTION_LABELS[action] || action || "家庭操作";
}

function familyAuditActorLabel(event) {
  if (event.actorType === "parent" && event.actorId) return `家长 #${event.actorId}`;
  if (event.actorType === "system") return "系统";
  if (event.actorType) return `${event.actorType} #${event.actorId ?? "-"}`;
  return "未记录";
}

function familyAuditReason(event) {
  const after = event.after || {};
  const before = event.before || {};
  return (
    after.gradeChange?.reason ||
    after.reason ||
    before.reason ||
    ""
  );
}

function textbookNameForAudit(studentId, subject, textbookId) {
  const books = state.family.subjectBooks[studentId]?.subjects?.[subject];
  const list = books?.textbooks || [];
  return list.find((book) => Number(book.id) === Number(textbookId))?.name || "";
}

function familyAuditSummary(event) {
  const before = event.before || {};
  const after = event.after || {};
  if (event.action === "student.current_selected") {
    const from = findFamilyStudent(before.currentStudentId)?.name || "未记录";
    const to = findFamilyStudent(after.currentStudentId)?.name || "未记录";
    return `${from} → ${to}`;
  }
  if (event.action === "student.curriculum_switched") {
    const log = (state.curriculumHistory || []).find(
      (item) => Number(item.id) === Number(after.switchLogId)
    );
    if (log) {
      return `${log.fromTextbook?.displayName || "未知教材"} → ${
        log.toTextbook?.displayName || "未知教材"
      }`;
    }
    return `教材 #${before.textbookId ?? "-"} → #${after.textbookId ?? "-"}`;
  }
  if (event.action === "student.math_textbook_assigned") {
    const name = textbookNameForAudit(event.targetId, "math", after.textbookId);
    return name ? `数学教材 · ${name}` : `数学教材 #${after.textbookId ?? "-"}`;
  }
  if (event.action === "student.vocab_textbook_selected") {
    const subject = after.subject === "english" ? "english" : "chinese";
    const name = textbookNameForAudit(event.targetId, subject, after.textbookId);
    return `${subject === "english" ? "英语" : "语文"} · ${name || (after.textbookId ? `#${after.textbookId}` : "自动选择")}`;
  }
  if (event.action === "student.created") {
    return `新建 ${after.name || "孩子档案"}`;
  }
  if (event.action === "student.updated" || event.action === "student.archived") {
    return `孩子 #${event.targetId ?? "-"}`;
  }
  if (event.action?.startsWith("device.")) {
    return `设备 #${event.targetId ?? "-"}`;
  }
  if (event.targetType === "student" && event.targetId) {
    return `孩子 #${event.targetId}`;
  }
  return event.targetId ? `${event.targetType || "对象"} #${event.targetId}` : "家庭";
}

function updateAuditIndexCount() {
  const count = $("#settings-index-audit-count");
  if (!count) return;
  count.textContent = String(
    (state.familyAudit?.length || 0) + (state.curriculumHistory?.length || 0)
  );
}

function renderFamilyAudit() {
  const list = $("#family-audit-list");
  if (!list) return;
  const logs = state.familyAudit || [];
  updateAuditIndexCount();
  list.replaceChildren();
  if (!logs.length) {
    list.append(
      createElement("p", "curriculum-history-empty", "还没有家庭操作记录。")
    );
    return;
  }
  for (const event of logs) {
    const item = createElement(
      "article",
      "curriculum-history-item family-audit-item"
    );
    const head = createElement("div", "curriculum-history-head");
    head.append(
      createElement("strong", "", familyAuditActionLabel(event.action)),
      createElement("span", "curriculum-history-time", formatDate(event.createdAt))
    );
    item.append(head);
    item.append(
      createElement(
        "p",
        "curriculum-history-meta",
        `操作人 ${familyAuditActorLabel(event)} · 结果 成功 · ${familyAuditSummary(event)}`
      )
    );
    const reason = familyAuditReason(event);
    item.append(
      createElement(
        "p",
        "curriculum-history-meta",
        `原因：${reason || "未填写"}`
      )
    );
    list.append(item);
  }
}

function renderCurriculumHistory() {
  const list = $("#curriculum-history-list");
  if (!list) return;
  const logs = state.curriculumHistory || [];
  updateAuditIndexCount();
  list.replaceChildren();
  if (!logs.length) {
    list.append(
      createElement(
        "p",
        "curriculum-history-empty",
        state.curriculumHistoryMistake
          ? `没有找到错题 #${state.curriculumHistoryMistake} 的切换记录。`
          : "还没有教材切换记录。"
      )
    );
    return;
  }
  for (const log of logs) {
    const item = createElement("article", "curriculum-history-item");
    const isManualResolve = log.operation === "manual_resolve";
    const head = createElement("div", "curriculum-history-head");
    head.append(
      createElement(
        "strong",
        "",
        isManualResolve
          ? `${log.toTextbook?.displayName || "未知教材"} · 人工归类`
          : `${log.fromTextbook?.displayName || "未知教材"} → ${
              log.toTextbook?.displayName || "未知教材"
            }`
      ),
      createElement("span", "curriculum-history-time", formatDate(log.createdAt))
    );
    item.append(head);
    item.append(
      createElement(
        "p",
        "curriculum-history-meta",
        `#${log.id} · ${isManualResolve ? "未映射归类" : "教材切换"} · 操作人 ${
          log.actor || "未记录"
        } · 确认人 ${
          log.confirmer || "未记录"
        } · 结果 ${log.status === "confirmed" ? "成功" : log.status || "未记录"} · 映射版本 ${log.mappingVersion}`
      ),
      createElement(
        "p",
        "curriculum-history-meta",
        `影响 ${log.affectedCount} 道 · 自动 ${log.autoCount} · 人工 ${log.manualCount} · 待归类 ${log.unmappedCount} · 冲突 ${log.conflictCount}`
      )
    );
    if (log.result?.gradeChange?.reason) {
      item.append(
        createElement(
          "p",
          "curriculum-history-meta",
          `跨年级原因：${log.result.gradeChange.reason}`
        )
      );
    }
    if (log.items?.length) {
      const details = document.createElement("details");
      details.className = "curriculum-history-details";
      details.append(
        createElement("summary", "", `逐题追溯（${log.items.length}）`)
      );
      for (const row of log.items) {
        const line = createElement("div", "curriculum-history-row");
        line.append(
          createElement("span", "", `错题 #${row.mistakeId}`),
          createElement(
            "span",
            "",
            `${row.beforeKnowledgePoint || "未分类"} → ${
              row.afterKnowledgePoint || "待归类"
            }`
          ),
          createElement(
            "span",
            "curriculum-history-mode",
            `${row.mappingStatus} · ${
              row.resolutionMode === "automatic"
                ? "自动"
                : row.resolutionMode === "manual"
                  ? "人工"
                  : row.resolutionMode === "restored"
                    ? "历史还原"
                    : "待归类"
            }`
          )
        );
        details.append(line);
      }
      item.append(details);
    }
    list.append(item);
  }
}

function resetCurriculumDialog() {
  state.curriculumPreview = null;
  state.curriculumResult = null;
  state.curriculumChoices = {};
  state.curriculumConfirmSplits = false;
  state.curriculumConfirmUnmapped = false;
  state.curriculumConfirmCrossGrade = false;
  state.curriculumGradeReason = "";
  clearCurriculumError();
  $("#curriculum-preview").hidden = true;
  $("#curriculum-preview").replaceChildren();
  $("#curriculum-step-confirm").hidden = true;
  $("#curriculum-step-confirm").replaceChildren();
  $("#curriculum-step-result").hidden = true;
  $("#curriculum-step-result").replaceChildren();
  $("#curriculum-step-preview").hidden = false;
  $("#curriculum-preview").hidden = false;
  $("#curriculum-dialog-title").textContent = "预演切换影响";
  $("#curriculum-dialog-footnote").textContent = "预演不会修改任何数据。";
  $("#curriculum-preview-button").hidden = false;
  $("#curriculum-confirm-button").hidden = true;
  $("#curriculum-execute-button").hidden = true;
  $("#curriculum-rollback-button").hidden = true;
  $("#curriculum-stay-button").hidden = true;
  $("#curriculum-done-button").hidden = true;
  state.curriculumStage = "preview";
}

function populateCurriculumTargets(preselectTextbookId = null) {
  const select = $("#curriculum-target-select");
  select.replaceChildren();
  const curriculum = state.curriculumDialogData || state.curriculum;
  const textbooks = curriculum?.textbooks || [];
  const currentId = curriculum?.currentTextbook?.id;
  const targetId =
    preselectTextbookId != null ? String(preselectTextbookId) : null;
  let preselectAvailable = false;
  for (const textbook of textbooks) {
    if (textbook.id === currentId) continue;
    const option = createElement("option", "", textbook.displayName);
    option.value = String(textbook.id);
    select.append(option);
    if (targetId && option.value === targetId) preselectAvailable = true;
  }
  if (!select.options.length) {
    const option = createElement("option", "", "没有可切换的教材");
    option.value = "";
    select.append(option);
  } else if (preselectAvailable) {
    select.value = targetId;
  }
}

async function openCurriculumDialog(
  preselectTextbookId = null,
  { studentId = null } = {}
) {
  try {
    const active = document.activeElement;
    state.curriculumTrigger =
      active && active !== document.body && !$("#curriculum-dialog").contains(active)
        ? active
        : null;
    const sid = Number(
      studentId || state.family.currentStudentId || state.student?.id || 0
    ) || null;
    const curriculum = await api(
      `/api/curriculum${sid ? `?studentId=${sid}` : ""}`
    );
    state.curriculumStudentId = sid;
    state.curriculumDialogData = curriculum;
    if (!sid || sid === Number(state.family.currentStudentId || state.student?.id)) {
      applyCurriculumData(curriculum);
    }
    resetCurriculumDialog();
    populateCurriculumTargets(preselectTextbookId);
    $("#curriculum-dialog").showModal();
    $("#curriculum-target-select").focus();
    return true;
  } catch (error) {
    showToast(error.message, true);
    return false;
  }
}

function closeCurriculumDialog({ restoreFocus = true } = {}) {
  const dialog = $("#curriculum-dialog");
  const trigger = state.curriculumTrigger;
  state.curriculumTrigger = null;
  if (dialog.open) dialog.close();
  resetCurriculumDialog();
  state.curriculumDialogData = null;
  state.curriculumStudentId = null;
  if (restoreFocus && trigger?.isConnected) {
    trigger.focus({ preventScroll: true });
  }
}

function showCurriculumError(message) {
  const target = $("#curriculum-error");
  if (!target) return;
  target.textContent = message;
  target.hidden = false;
}

function clearCurriculumError() {
  const target = $("#curriculum-error");
  if (!target) return;
  target.hidden = true;
  target.textContent = "";
}

function curriculumMetric(label, value, note = "") {
  const card = createElement("div", "curriculum-metric");
  card.append(
    createElement("small", "", label),
    createElement("strong", "", String(value))
  );
  if (note) card.append(createElement("span", "", note));
  return card;
}

function curriculumMappingGroupKey(item) {
  return item.resolutionKey || `mistake:${item.mistakeId}`;
}

function renderCurriculumMappingTable(preview) {
  const section = createElement("section", "curriculum-section");
  section.append(
    createElement(
      "h3",
      "",
      `${preview.mappingTable?.length || 0} 个知识点映射`
    )
  );
  const list = createElement("div", "curriculum-mapping-list");
  for (const group of preview.mappingTable || []) {
    const row = createElement("div", "curriculum-mapping-row");
    row.append(
      createElement("strong", "", group.sourcePointName),
      curriculumStatusBadge(group.status),
      createElement(
        "span",
        "curriculum-mapping-target",
        group.mappings.length
          ? group.mappings.map((mapping) => mapping.targetPointName).join("、")
          : "当前教材未覆盖/待归类"
      )
    );
    list.append(row);
  }
  section.append(list);
  return section;
}

function renderCurriculumChoices(preview) {
  const groups = new Map();
  for (const item of preview.items) {
    if (
      !item.requiresConfirmation &&
      !item.conflict &&
      !item.unmapped &&
      item.candidateTargetPointIds.length <= 1
    ) {
      continue;
    }
    const key = curriculumMappingGroupKey(item);
    if (!groups.has(key)) groups.set(key, item);
  }
  if (!groups.size) return null;
  const section = createElement("section", "curriculum-section");
  section.append(
    createElement("h3", "", "需要人工确认的映射"),
    createElement(
      "p",
      "curriculum-note",
      "拆分或冲突项必须逐组选择；未覆盖项可保留为待归类，不会被删除。"
    )
  );
  for (const [key, item] of groups) {
    const row = createElement("div", "curriculum-choice");
    const title = createElement("div", "curriculum-choice-title");
    title.append(
      createElement("strong", "", item.beforeKnowledgePoint || "未分类"),
      curriculumStatusBadge(item.mappingStatus)
    );
    const select = document.createElement("select");
    select.setAttribute(
      "aria-label",
      `为 ${item.beforeKnowledgePoint || "未分类"} 选择目标知识点`
    );
    const option = createElement("option", "", "保留为当前教材未覆盖/待归类");
    option.value = "";
    select.append(option);
    select.append(
      curriculumPointOptions(
        preview.targetPoints,
        item.targetPointId || preview.targetPoints[0]?.id
      )
    );
    state.curriculumChoices[key] = item.targetPointId || null;
    select.value = item.targetPointId ? String(item.targetPointId) : "";
    select.addEventListener("change", () => {
      state.curriculumChoices[key] = select.value
        ? Number(select.value)
        : null;
    });
    row.append(title, select);
    section.append(row);
  }
  const needsSplitConfirm = [...groups.values()].some(
    (item) => item.mappingStatus === "split" || item.conflict
  );
  if (needsSplitConfirm) {
    const confirm = createElement("label", "curriculum-confirm-unmapped");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = "curriculum-confirm-splits";
    checkbox.addEventListener("change", () => {
      state.curriculumConfirmSplits = checkbox.checked;
      updateCurriculumConfirmButton();
    });
    confirm.append(
      checkbox,
      createElement(
        "span",
        "",
        "我已核对以上拆分/冲突映射，并确认所选目标知识点。"
      )
    );
    section.append(confirm);
  }
  return section;
}

function renderCurriculumPreview(preview) {
  const target = $("#curriculum-preview");
  target.replaceChildren();
  target.hidden = false;
  const summary = preview.summary;
  const heading = createElement("div", "curriculum-preview-heading");
  heading.append(
    createElement("strong", "", `${preview.fromTextbook.displayName} → ${preview.targetTextbook.displayName}`),
    createElement(
      "span",
      "curriculum-note",
      `映射版本 ${preview.mappingVersion} · 预演不会改数据`
    )
  );
  target.append(heading);
  if (preview.gradeChange?.crossGrade) {
    const warning = createElement("section", "curriculum-grade-warning");
    warning.append(
      createElement("strong", "", "跨年级使用提醒"),
      createElement(
        "p",
        "",
        `${preview.student?.name || "当前孩子"} 当前${gradeLabel(
          preview.gradeChange.fromGrade
        )}，目标教材为${gradeLabel(
          preview.gradeChange.targetGrade
        )}。继续确认时必须填写跨年级原因并写入审计。`
      )
    );
    target.append(warning);
  }
  const metrics = createElement("div", "curriculum-metrics");
  metrics.append(
    curriculumMetric("受影响错题", summary.affectedMistakes, "全部保留题目与答案"),
    curriculumMetric("新增知识点", summary.newPoints || 0, "待教师审核"),
    curriculumMetric("精确", summary.statusCounts?.exact || 0, "同名直接对应"),
    curriculumMetric("改名", summary.statusCounts?.renamed || 0, "按映射表对应"),
    curriculumMetric("合并", summary.statusCounts?.merged || 0, "可人工改选"),
    curriculumMetric("拆分", summary.statusCounts?.split || 0, "必须人工确认"),
    curriculumMetric("未覆盖", summary.statusCounts?.uncovered || 0, "保留为待归类"),
    curriculumMetric("自动映射", summary.autoMapped, "无需逐题操作"),
    curriculumMetric("历史还原", summary.restored, "按切换审计还原"),
    curriculumMetric("需人工确认", summary.needsConfirmation, "拆分/冲突/未覆盖"),
    curriculumMetric("待归类错题", summary.unmapped, "默认保留为待归类"),
    curriculumMetric("附件", summary.attachments, "原图与文件不动"),
    curriculumMetric("作答历史", summary.attempts, "不重算"),
    curriculumMetric("掌握证据", summary.masteryEvidence, "掌握状态不清零"),
    curriculumMetric("复习队列", summary.activeReviews, "到期时间保留"),
    curriculumMetric("历史报告", summary.historicalReportDays, "按当时教材快照")
  );
  target.append(metrics);

  if (preview.targetTextbook.reviewStatus === "unreviewed") {
    target.append(
      createElement(
        "p",
        "curriculum-review-banner",
        "目标教材为北师大版（2024）新编排，内容标记为“待教师审核”；本次切换不沿用人教版审核结论。"
      )
    );
  }

  if (preview.newTargetPoints?.length) {
    const added = createElement("section", "curriculum-section");
    added.append(createElement("h3", "", "新增知识点（待教师审核）"));
    const tags = createElement("div", "curriculum-tags");
    for (const point of preview.newTargetPoints) {
      const unitLabel =
        point.teachingUnitNo == null
          ? `附加板块 · ${point.unitTitle}`
          : `第${point.teachingUnitNo}单元 ${point.unitTitle}`;
      tags.append(
        createElement(
          "span",
          "tag",
          `${unitLabel} · ${point.name} · 待教师审核`
        )
      );
    }
    added.append(tags);
    target.append(added);
  }

  if (preview.affectedKnowledgePoints.length) {
    const affected = createElement("section", "curriculum-section");
    affected.append(createElement("h3", "", "受影响知识点"));
    const tags = createElement("div", "curriculum-tags");
    for (const item of preview.affectedKnowledgePoints) {
      tags.append(
        createElement(
          "span",
          "tag",
          `${item.knowledgePoint} · ${item.count} 道 → ${item.targetPoints.join("、")}`
        )
      );
    }
    affected.append(tags);
    target.append(affected);
  }

  target.append(renderCurriculumMappingTable(preview));
  const choices = renderCurriculumChoices(preview);
  if (choices) target.append(choices);

  if (summary.unmapped > 0 || preview.items.some((item) => item.unmapped)) {
    const confirm = createElement("label", "curriculum-confirm-unmapped");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = "curriculum-confirm-unmapped";
    checkbox.addEventListener("change", () => {
      state.curriculumConfirmUnmapped = checkbox.checked;
      updateCurriculumConfirmButton();
    });
    confirm.append(
      checkbox,
      createElement(
        "span",
        "",
        "我确认将未覆盖项保留为“当前教材未覆盖/待归类”，不删除错题，也不强行塞入错误知识点。"
      )
    );
    target.append(confirm);
  }
  const impacts = createElement("section", "curriculum-section");
  impacts.append(createElement("h3", "", "数据影响"));
  const impactList = createElement("ul", "curriculum-impact-list");
  for (const value of Object.values(preview.impacts)) {
    impactList.append(createElement("li", "", value));
  }
  impacts.append(impactList);
  target.append(impacts);
  target.append(
    createElement(
      "p",
      "curriculum-note",
      "设备绑定孩子不变；绑定该孩子的设备从下次取数起使用新教材，已缓存的墨水屏页面需要重新拉取。"
    )
  );
  updateCurriculumConfirmButton();
}

function renderCurriculumConfirm(preview) {
  const target = $("#curriculum-step-confirm");
  target.replaceChildren();
  const summary = preview.summary;
  target.append(
    createElement("h3", "", "请确认切换"),
    createElement(
      "p",
      "curriculum-confirm-copy",
      `即将把 ${preview.fromTextbook.displayName} 切换为 ${preview.targetTextbook.displayName}。确认后会在一个事务中完成重映射、审计写入和历史报告快照；任一步失败都会完整回滚。`
    )
  );
  const metrics = createElement("div", "curriculum-metrics");
  metrics.append(
    curriculumMetric("自动/历史还原", summary.autoMapped + summary.restored),
    curriculumMetric("人工选择", summary.manualSelections),
    curriculumMetric("待归类", summary.unmapped),
    curriculumMetric("受影响错题", summary.affectedMistakes)
  );
  target.append(metrics);
  if (preview.gradeChange?.crossGrade) {
    target.append(
      createElement(
        "section",
        "curriculum-grade-warning",
        `跨年级：${gradeLabel(preview.gradeChange.fromGrade)} → ${gradeLabel(
          preview.gradeChange.targetGrade
        )}；原因：${state.curriculumGradeReason}。确认后会写入审计。`
      )
    );
  }
  const list = createElement("div", "curriculum-confirm-list");
  for (const item of preview.items) {
    const row = createElement("div", "curriculum-confirm-row");
    row.append(
      createElement("span", "", item.beforeKnowledgePoint || "未分类"),
      createElement("span", "curriculum-arrow", "→"),
      createElement("strong", "", item.targetKnowledgePoint || "待归类"),
      curriculumStatusBadge(item.mappingStatus)
    );
    list.append(row);
  }
  target.append(list);
}

function renderCurriculumResult(result) {
  state.curriculumResult = result;
  const target = $("#curriculum-step-result");
  target.replaceChildren();
  const summary = result.result?.summary || {};
  target.append(
    createElement("h3", "", "教材切换已完成"),
    createElement(
      "p",
      "curriculum-confirm-copy",
      `${state.curriculumPreview?.student?.name || "当前孩子"}：${
        result.fromTextbook?.displayName || ""
      } → ${result.toTextbook?.displayName || ""} 已在一个事务中完成，审计日志 #${
        result.id
      } 已写入。`
    )
  );
  const metrics = createElement("div", "curriculum-metrics");
  metrics.append(
    curriculumMetric("重映射错题", summary.affectedMistakes || 0),
    curriculumMetric("自动", summary.autoMapped || 0),
    curriculumMetric("人工", summary.manualMapped || 0),
    curriculumMetric("待归类", summary.unmapped || 0),
    curriculumMetric("报告快照", summary.reportSnapshots || 0)
  );
  target.append(metrics);
  if (summary.unmapped) {
    target.append(
      createElement(
        "p",
        "curriculum-note",
        "未覆盖项已保留为“待归类”。可返回知识地图，在未映射处理区逐题归类。"
      )
    );
  }
  if (result.result?.gradeChange?.reason) {
    target.append(
      createElement(
        "p",
        "curriculum-note",
        `跨年级原因已写入审计：${result.result.gradeChange.reason}`
      )
    );
  }
  target.append(
    createElement(
      "p",
      "curriculum-note",
      "如需撤销，可点击“切回原教材”重新预演并执行；系统会生成新的审计记录，不删除本次记录。"
    )
  );
  const done = $("#curriculum-done-button");
  if (done) {
    done.textContent =
      Number(state.curriculumStudentId) ===
      Number(state.family.currentStudentId)
        ? "查看知识点地图"
        : "返回学科设置";
  }
  const stay = $("#curriculum-stay-button");
  if (stay) {
    stay.textContent =
      Number(state.curriculumStudentId) ===
      Number(state.family.currentStudentId)
        ? "留在系统配置"
        : "留在当前页面";
  }
}

function setCurriculumStage(stage) {
  state.curriculumStage = stage;
  $("#curriculum-step-preview").hidden = stage !== "preview";
  $("#curriculum-step-confirm").hidden = stage !== "confirm";
  $("#curriculum-step-result").hidden = stage !== "result";
  $("#curriculum-preview-button").hidden =
    stage !== "preview" || Boolean(state.curriculumPreview);
  $("#curriculum-confirm-button").hidden =
    stage !== "preview" || !state.curriculumPreview;
  $("#curriculum-execute-button").hidden = stage !== "confirm";
  $("#curriculum-rollback-button").hidden =
    stage !== "result" || !state.curriculumResult?.fromTextbook;
  $("#curriculum-stay-button").hidden = stage !== "result";
  $("#curriculum-done-button").hidden = stage !== "result";
  if (stage === "preview") {
    updateCurriculumConfirmButton();
  }
  if (stage === "preview") {
    $("#curriculum-dialog-title").textContent = "预演切换影响";
    $("#curriculum-dialog-footnote").textContent = "预演不会修改任何数据。";
  } else if (stage === "confirm") {
    $("#curriculum-dialog-title").textContent = "确认切换";
    $("#curriculum-dialog-footnote").textContent =
      "点击“确认执行切换”后才会写数据库；失败会完整回滚。";
  } else {
    $("#curriculum-dialog-title").textContent = "切换结果";
    $("#curriculum-dialog-footnote").textContent =
      "切换已完成，历史报告已按当时教材保存。";
  }
  focusCurriculumStageTitle();
}

function focusCurriculumStageTitle() {
  const dialog = $("#curriculum-dialog");
  if (!dialog?.open) return;
  $("#curriculum-dialog-title")?.focus({ preventScroll: true });
}

function curriculumSplitChoicesComplete(preview) {
  const groups = new Map();
  for (const item of preview.items) {
    if (item.mappingStatus === "split" && item.requiresConfirmation) {
      groups.set(curriculumMappingGroupKey(item), item);
    }
  }
  for (const key of groups.keys()) {
    if (state.curriculumChoices[key] === undefined) {
      return false;
    }
  }
  return groups.size === 0 || state.curriculumConfirmSplits;
}

function curriculumPreviewConfirmationReady(preview) {
  if (!preview) return false;
  const hasUnmapped = preview.items.some((item) => item.unmapped);
  return (
    curriculumSplitChoicesComplete(preview) &&
    (!hasUnmapped || state.curriculumConfirmUnmapped)
  );
}

function updateCurriculumConfirmButton() {
  const button = $("#curriculum-confirm-button");
  const ready = curriculumPreviewConfirmationReady(state.curriculumPreview);
  button.disabled = !ready;
  button.setAttribute("aria-disabled", String(!ready));
  button.title = ready
    ? ""
    : "请先完成拆分映射选择，并确认未覆盖项保留为待归类";
}

async function previewCurriculumSwitch() {
  const select = $("#curriculum-target-select");
  const targetTextbookId = Number(select.value);
  if (!targetTextbookId) {
    showToast("请选择目标教材", true);
    return;
  }
  const button = $("#curriculum-preview-button");
  setBusy(button, true, "预演中…");
  clearCurriculumError();
  try {
    const preview = await api("/api/curriculum/switch/preview", {
      method: "POST",
      body: JSON.stringify({
        studentId: state.curriculumStudentId,
        targetTextbookId
      })
    });
    state.curriculumPreview = preview;
    state.curriculumChoices = {};
    state.curriculumConfirmSplits = false;
    state.curriculumConfirmUnmapped = false;
    state.curriculumConfirmCrossGrade = false;
    state.curriculumGradeReason = "";
    renderCurriculumPreview(preview);
    if (preview.alreadyCurrent) {
      showToast("当前已经是这本教材");
      return;
    }
    setCurriculumStage("preview");
  } catch (error) {
    showCurriculumError(error.message);
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
  }
}

async function continueCurriculumConfirm() {
  const preview = state.curriculumPreview;
  if (!preview) {
    showToast("请先预演切换影响", true);
    return;
  }
  if (!curriculumSplitChoicesComplete(preview)) {
    showToast("请先确认每个拆分映射的目标知识点", true);
    return;
  }
  const needsUnmappedConfirm = preview.items.some((item) => item.unmapped);
  if (needsUnmappedConfirm && !state.curriculumConfirmUnmapped) {
    showToast("请确认未覆盖项保留为待归类", true);
    return;
  }
  if (preview.gradeChange?.crossGrade && !state.curriculumConfirmCrossGrade) {
    const answer = await promptCrossGradeReason({
      title: "确认跨年级切换",
      message: `${preview.student?.name || "当前孩子"} 将从${gradeLabel(
        preview.gradeChange.fromGrade
      )}教材切换到${gradeLabel(
        preview.gradeChange.targetGrade
      )}教材。跨年级切换需要确认并填写原因。`
    });
    if (!answer) return;
    state.curriculumConfirmCrossGrade = true;
    state.curriculumGradeReason = answer.reason;
  }
  renderCurriculumConfirm(preview);
  setCurriculumStage("confirm");
}

async function executeCurriculumSwitch() {
  const preview = state.curriculumPreview;
  if (!preview) return;
  const button = $("#curriculum-execute-button");
  setBusy(button, true, "切换中…");
  clearCurriculumError();
  try {
    const result = await api("/api/curriculum/switch/execute", {
      method: "POST",
      headers: { "Idempotency-Key": createRequestKey() },
      body: JSON.stringify({
        studentId: state.curriculumStudentId,
        targetTextbookId: preview.targetTextbook.id,
        previewToken: preview.previewToken,
        mappingChoices: state.curriculumChoices,
        confirmUnmapped: state.curriculumConfirmUnmapped,
        confirmCrossGrade: state.curriculumConfirmCrossGrade,
        gradeChangeReason: state.curriculumGradeReason
      })
    });
    renderCurriculumResult(result);
    setCurriculumStage("result");
    showToast("教材切换完成");
  } catch (error) {
    if (error.code === "PREVIEW_STALE") {
      showCurriculumError("预演已过期，请重新预演后再确认。");
      showToast("预演已过期，请重新预演", true);
      setCurriculumStage("preview");
      state.curriculumPreview = null;
      return;
    }
    showCurriculumError(`切换失败：${error.message}`);
    showToast(error.message, true);
  } finally {
    setBusy(button, false);
  }
}

async function finishCurriculumSwitch(destination = "knowledge") {
  const targetStudentId = state.curriculumStudentId;
  const targetStudentName = state.curriculumPreview?.student?.name || "";
  const isCurrentStudent =
    Number(targetStudentId) === Number(state.family.currentStudentId);
  closeCurriculumDialog();
  try {
    await loadFamilyContext({ silent: true });
    refreshFamilyAuditSoon();
    if (isCurrentStudent) {
      await loadBootstrap();
      const refresh = await refreshAll();
      if (destination === "knowledge") {
        navigateTo("knowledge");
        focusKnowledgeAfterSwitch();
      } else {
        await syncSettingsAfterSwitch();
        if (state.settingsSubpage === "subjects") {
          await loadSubjectSettings(targetStudentId);
        }
        focusCurrentTextbookCard();
      }
      if (!refresh.ok) {
        showToast("切换已完成，但部分页面刷新失败，请手动刷新", true);
      } else if (destination === "knowledge") {
        showToast("教材已切换，知识点地图已更新");
      } else {
        showToast("教材已切换，系统配置已更新");
      }
    } else {
      await syncSettingsAfterSwitch();
      await loadSubjectSettings(targetStudentId);
      showToast(
        `${targetStudentName || "孩子"}的教材已切换；当前学习页仍按原当前孩子取数`
      );
    }
  } catch (error) {
    showToast(`切换已完成，但页面刷新失败：${error.message}`, true);
  }
}

async function rollbackCurriculumSwitch() {
  const result = state.curriculumResult;
  const targetStudentId = state.curriculumStudentId;
  if (!result?.fromTextbook?.id) {
    showToast("没有可回滚的原教材记录", true);
    return;
  }
  const originalTextbookId = result.fromTextbook.id;
  closeCurriculumDialog({ restoreFocus: false });
  try {
    const opened = await openCurriculumDialog(originalTextbookId, {
      studentId: targetStudentId
    });
    if (!opened) return;
    await previewCurriculumSwitch();
    showToast("已按原教材重新预演，请确认影响后执行切回");
  } catch (error) {
    showToast(error.message, true);
  }
}

let crossGradePromptResolver = null;

function crossGradeReasonValid(value) {
  const text = String(value || "").trim();
  return text.length >= 2 && text.length <= 200;
}

function promptCrossGradeReason({ title, message } = {}) {
  if (crossGradePromptResolver) {
    crossGradePromptResolver(null);
    crossGradePromptResolver = null;
  }
  return new Promise((resolve) => {
    const dialog = $("#cross-grade-dialog");
    if (!dialog) {
      resolve(null);
      return;
    }
    crossGradePromptResolver = resolve;
    $("#cross-grade-dialog-title").textContent =
      title || "确认跨年级使用教材";
    $("#cross-grade-message").textContent =
      message || "目标教材与孩子当前年级不一致，需要确认并填写原因。";
    const input = $("#cross-grade-reason");
    input.value = "";
    const error = $("#cross-grade-error");
    error.hidden = true;
    error.textContent = "";
    const confirm = $("#cross-grade-confirm-button");
    confirm.disabled = true;
    if (dialog.open) dialog.close();
    dialog.showModal();
    input.focus({ preventScroll: true });
  });
}

function settleCrossGradePrompt(result) {
  const resolve = crossGradePromptResolver;
  crossGradePromptResolver = null;
  const dialog = $("#cross-grade-dialog");
  if (dialog?.open) dialog.close();
  resolve?.(result);
}

function updateCrossGradeConfirmState() {
  const input = $("#cross-grade-reason");
  const confirm = $("#cross-grade-confirm-button");
  const error = $("#cross-grade-error");
  if (!input || !confirm) return;
  const valid = crossGradeReasonValid(input.value);
  confirm.disabled = !valid;
  if (valid && error) {
    error.hidden = true;
    error.textContent = "";
  }
}

function submitCrossGradePrompt() {
  const input = $("#cross-grade-reason");
  const error = $("#cross-grade-error");
  const reason = String(input?.value || "").trim();
  if (!crossGradeReasonValid(reason)) {
    if (error) {
      error.textContent = "请填写 2～200 字的跨年级原因";
      error.hidden = false;
    }
    input?.focus({ preventScroll: true });
    return;
  }
  settleCrossGradePrompt({ confirm: true, reason });
}

function resetKnowledgeSearch() {
  state.knowledgeSearch = null;
  state.knowledgeSearchRequest += 1;
  const target = $("#knowledge-search-result");
  if (target) {
    target.hidden = true;
    target.replaceChildren();
  }
  const input = $("#knowledge-search-input");
  if (input) {
    input.value = "";
    input.focus({ preventScroll: true });
  }
  $(".knowledge-library")?.scrollIntoView({ block: "start" });
}

function renderKnowledgeSearch(result) {
  const target = $("#knowledge-search-result");
  if (!target) return;
  target.hidden = false;
  target.replaceChildren();

  const head = createElement("div", "knowledge-search-head");
  const headMain = createElement("div", "knowledge-search-head-main");
  headMain.append(
    createElement("strong", "", `检索：${result.query}`),
    createElement(
      "span",
      `coverage-badge coverage-${result.coverage.status}`,
      result.coverage.status === "covered"
        ? "已覆盖"
        : result.coverage.status === "insufficient"
          ? "覆盖不足"
          : "未覆盖"
    )
  );
  const reset = createElement("button", "text-button", "返回默认视图");
  reset.type = "button";
  reset.addEventListener("click", resetKnowledgeSearch);
  head.append(headMain, reset);
  target.append(head, createElement("p", "knowledge-search-note", result.coverage.note));

  if (result.coverage.status === "not_covered") {
    const suggestions = createElement("div", "knowledge-suggestions");
    suggestions.append(createElement("span", "knowledge-meta-label", "可检索的知识点"));
    for (const name of result.coverage.suggestions || []) {
      suggestions.append(createElement("span", "tag", name));
    }
    target.append(suggestions);
    return;
  }

  for (const item of result.items) {
    const card = createElement("article", "knowledge-search-item");
    const title = createElement("div", "knowledge-search-item-head");
    title.append(
      createElement("h3", "", item.knowledgePoint),
      createElement("span", "knowledge-score-chip", `匹配分 ${item.score}`)
    );
    card.append(title, createElement("p", "", item.summary));

    const chunks = createElement("div", "knowledge-search-chunks");
    for (const chunk of item.chunks) {
      const block = createElement("div", "knowledge-search-chunk");
      block.append(
        createElement(
          "span",
          "knowledge-chunk-kind",
          chunkKindLabels[chunk.kind] || chunk.kind
        ),
        createElement("strong", "", chunk.title),
        createElement("p", "", chunk.content),
        createElement("small", "knowledge-citation", chunk.citation)
      );
      chunks.append(block);
    }
    card.append(chunks);
    target.append(card);
  }
}

function localDateValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatPercent(rate) {
  return typeof rate === "number" ? `${Math.round(rate * 100)}%` : "--";
}

function feedbackMetric(label, value, note = "") {
  const card = createElement("div", "feedback-metric");
  card.append(
    createElement("small", "", label),
    createElement("strong", "", String(value))
  );
  if (note) card.append(createElement("span", "", note));
  return card;
}

function renderFeedbackScope(selector, report) {
  const target = $(selector);
  if (!target) return;
  const scope = report?.textbookScope;
  if (!scope?.label) {
    target.hidden = true;
    target.textContent = "";
    return;
  }
  target.hidden = false;
  target.textContent = `${scope.label} · ${scope.note || "按当时教材"}`;
}

function renderFeedbackMetrics(target, items) {
  const container = $(target);
  if (!container) return;
  container.replaceChildren(
    ...items.map((item) =>
      feedbackMetric(item.label, item.value, item.note)
    )
  );
}

function feedbackPointUnitLabel(point) {
  if (Number.isInteger(point?.teachingUnitNo)) {
    return `第${point.teachingUnitNo}单元 · ${
      point.unitTitle || point.knowledgePoint || "当前教材知识点"
    }`;
  }
  if (point?.unitTitle) {
    return `附加板块 · ${point.unitTitle}`;
  }
  return point?.unit || "未匹配单元";
}

function renderFeedbackPoints(target, points) {
  const container = $(target);
  if (!container) return;
  container.replaceChildren();
  const activePoints = (points || [])
    .filter((point) => point.attempts > 0 || point.hints > 0)
    .slice(0, 5);
  if (!activePoints.length) {
    container.append(
      createElement("p", "feedback-muted", "这个时间段还没有知识点记录。")
    );
    return;
  }
  for (const point of activePoints) {
    const item = createElement("div", "feedback-point-row");
    const main = createElement("div", "feedback-point-main");
    main.append(
      createElement("strong", "", point.knowledgePoint),
      createElement("small", "feedback-point-unit", feedbackPointUnitLabel(point))
    );
    item.append(
      main,
      createElement(
        "span",
        "",
        `作答 ${point.attempts} · 答对 ${point.correctAttempts} · 提示 ${point.hints}`
      )
    );
    container.append(item);
  }
}

const dayOutcomeLabels = {
  correct: "全部正确",
  partial: "部分正确",
  incorrect: "未通过",
  ungraded: "待判定"
};

function currentFeedbackMonth() {
  return monthKeyOf(state.feedback?.calendar?.today || localDateValue());
}

function formatDayDetailTime(value) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

function feedbackDayAriaLabel(dateKey, stats) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  const dayLabel = match
    ? `${Number(match[2])}月${Number(match[3])}日`
    : String(dateKey || "");
  return `${dayLabel}，完成${stats.completedCount}题，答对${stats.correctCount}题`;
}

function renderCalendar(calendar) {
  if (!calendar) return;
  const today = calendar.today;
  const currentMonth = monthKeyOf(today);
  state.feedbackCalendarMonth = calendar.month;
  $("#calendar-month-label").textContent = formatMonthLabel(calendar.month);
  $("#calendar-summary").textContent =
    `本月打卡 ${calendar.summary.checkInDays} 天 · 完成 ${calendar.summary.completedCount} 题 · 正确 ${calendar.summary.correctCount} 题`;
  $("#calendar-next-month").disabled = calendar.month >= currentMonth;
  $("#calendar-current-month").disabled = calendar.month === currentMonth;
  $("#calendar-prev-month").disabled = false;

  const grid = $("#calendar-grid");
  grid.replaceChildren();
  const statsByDate = new Map(
    (calendar.days || []).map((day) => [day.date, day])
  );
  for (const cell of calendarGridItems(calendar.month, today)) {
    if (cell.blank) {
      const blank = createElement("div", "calendar-blank");
      blank.setAttribute("aria-hidden", "true");
      grid.append(blank);
      continue;
    }
    const stats = statsByDate.get(cell.date) || {
      completedCount: 0,
      correctCount: 0,
      attemptCount: 0,
      hintCount: 0,
      hasActivity: false
    };
    const button = document.createElement("button");
    button.type = "button";
    button.className = "calendar-day";
    button.dataset.calendarDate = cell.date;
    button.disabled = cell.future;
    if (cell.today) button.classList.add("is-today");
    if (cell.future) button.classList.add("is-future");
    if (!stats.hasActivity) button.classList.add("is-empty");
    button.setAttribute(
      "aria-label",
      feedbackDayAriaLabel(cell.date, stats)
    );
    button.append(
      createElement("span", "calendar-day-number", String(cell.day)),
      createElement(
        "span",
        "calendar-day-stats",
        `${stats.completedCount}题/对${stats.correctCount}`
      )
    );
    grid.append(button);
  }
}

async function loadCalendar(month = state.feedbackCalendarMonth) {
  const query = month ? `?month=${encodeURIComponent(month)}` : "";
  const calendar = await api(`/api/feedback/calendar${query}`);
  state.feedbackCalendarMonth = calendar.month;
  state.feedback = { ...(state.feedback || {}), calendar };
  renderCalendar(calendar);
  return calendar;
}

async function changeCalendarMonth(delta) {
  const current = state.feedbackCalendarMonth || currentFeedbackMonth();
  const next = shiftMonthKey(current, delta);
  if (next > currentFeedbackMonth()) return;
  try {
    await loadCalendar(next);
  } catch (error) {
    showToast(error.message, true);
  }
}

function renderDayDetail(detail) {
  $("#day-detail-loading").hidden = true;
  renderFeedbackMetrics("#day-detail-metrics", [
    { label: "完成题数", value: detail.summary.completedCount },
    { label: "作答次数", value: detail.summary.attemptCount },
    { label: "正确题数", value: detail.summary.correctCount },
    { label: "待订正", value: detail.summary.needsCorrectionCount }
  ]);
  const list = $("#day-detail-list");
  list.replaceChildren();
  $("#day-detail-empty").hidden = Boolean(detail.items.length);
  for (const item of detail.items) {
    const row = createElement("article", "day-detail-item");
    const unitLabel = item.unitMapped
      ? item.teachingUnitNo == null
        ? item.unitTitle
        : `第 ${item.teachingUnitNo} 单元 · ${item.unitTitle}`
      : "待归类";
    row.append(
      createElement("h3", "day-detail-question", item.question),
      createElement(
        "p",
        "day-detail-meta",
        `${unitLabel} · ${item.knowledgePoint || "待归类"}`
      ),
      createElement(
        "p",
        "day-detail-stats",
        `作答 ${item.attemptCount} 次 · 提示 ${item.hintCount} 次 · ${dayOutcomeLabels[item.lastOutcome] || "待判定"} · ${formatDayDetailTime(item.lastAt)}`
      )
    );
    list.append(row);
  }
}

async function loadDayDetail(date) {
  const detail = await api(`/api/feedback/day?date=${encodeURIComponent(date)}`);
  if (state.dayDetailDate !== date) return;
  renderDayDetail(detail);
}

function openDayDetail(date, trigger = document.activeElement) {
  if (!date) return;
  const dialog = $("#day-detail-dialog");
  state.dayDetailDate = date;
  state.dayDetailTrigger = trigger;
  $("#day-detail-title").textContent = formatDayDetailTitle(date);
  $("#day-detail-metrics").replaceChildren();
  $("#day-detail-list").replaceChildren();
  $("#day-detail-empty").hidden = true;
  $("#day-detail-loading").hidden = false;
  if (!dialog.open) dialog.showModal();
  $("#day-detail-title").focus({ preventScroll: true });
  loadDayDetail(date).catch((error) => {
    if (state.dayDetailDate !== date) return;
    $("#day-detail-loading").hidden = true;
    $("#day-detail-empty").hidden = false;
    showToast(error.message, true);
  });
}

function closeDayDetail() {
  const dialog = $("#day-detail-dialog");
  if (dialog.open) dialog.close();
}

function renderFeedback() {
  const daily = state.feedback?.daily;
  const weekly = state.feedback?.weekly;
  const calendar = state.feedback?.calendar;
  $("#feedback-loading").hidden = true;
  const hasAny = Boolean(daily || weekly || calendar);
  $("#feedback-content").hidden = !hasAny;
  $("#feedback-empty").hidden = hasAny;
  if (!hasAny) return;

  if (daily) {
    $("#daily-date-label").textContent = new Intl.DateTimeFormat("zh-CN", {
      month: "long",
      day: "numeric",
      weekday: "long"
    }).format(new Date(daily.period.from));
    $("#daily-status-pill").textContent = daily.hasData ? "有记录" : "暂无记录";
    const sentences = (daily.childSummary?.sentences || []).filter(Boolean);
    $("#daily-copy").textContent = sentences.length
      ? sentences.join(" ")
      : daily.childSummary?.headline || "";
    renderFeedbackScope("#daily-scope", daily);
    renderFeedbackMetrics("#daily-metrics", [
      {
        label: "今日作答",
        value: daily.totals.attempts,
        note: `答对 ${daily.totals.correctAttempts} 次`
      },
      {
        label: "独立答对",
        value: daily.totals.independentCorrectAttempts,
        note: "不计提示帮助"
      },
      {
        label: "提示次数",
        value: daily.totals.hints,
        note: "来自今天"
      },
      {
        label: "到期复习",
        value: daily.dueCount,
        note: "当前队列"
      }
    ]);
    renderFeedbackPoints("#daily-points", daily.knowledgePoints);
    $("#daily-next").textContent = daily.childSummary?.nextStep || "";
  }

  if (weekly) {
    $("#weekly-period-label").textContent = `${formatDate(
      weekly.period.from
    )} - ${formatDate(weekly.period.to)}`;
    $("#weekly-status-pill").textContent = weekly.hasData
      ? "有数据"
      : "数据不足";
    $("#weekly-copy").textContent =
      weekly.parentReport?.summaryText ||
      "本周还没有作答记录，无法判断掌握变化。";
    renderFeedbackScope("#weekly-scope", weekly);
    renderFeedbackMetrics("#weekly-metrics", [
      {
        label: "本周作答",
        value: weekly.totals.attempts,
        note: `答对 ${weekly.totals.correctAttempts} 次`
      },
      {
        label: "独立答对",
        value: weekly.totals.independentCorrectAttempts,
        note: "有独立证据"
      },
      {
        label: "提示依赖率",
        value: formatPercent(weekly.rates.hintDependencyRate),
        note: weekly.dependency.rateAvailable
          ? `${weekly.dependency.knownAttempts} 次有效样本`
          : "样本不足"
      },
      {
        label: "掌握变化",
        value: `+${weekly.masteryChanges.toMastered}`,
        note: `回到巩固 ${weekly.masteryChanges.toRelearning} 道`
      }
    ]);
    renderFeedbackPoints("#weekly-points", weekly.knowledgePoints);

    const changes = $("#weekly-changes");
    changes.replaceChildren();
    const items = weekly.parentReport?.masteryChanges || [];
    if (items.length) {
      changes.append(createElement("h3", "", "本周掌握状态变化"));
      for (const item of items.slice(-6).reverse()) {
        const row = createElement("div", "feedback-change-row");
        row.append(
          createElement("span", "", item.knowledgePoint || "未分类"),
          createElement(
            "strong",
            "",
            `${statusLabels[item.previousStatus] || item.previousStatus || "新题"} → ${
              statusLabels[item.nextStatus] || item.nextStatus
            }`
          ),
          createElement("time", "", formatDate(item.createdAt))
        );
        changes.append(row);
      }
    }

    const limitations = $("#weekly-limitations");
    limitations.replaceChildren();
    const notes = weekly.parentReport?.limitations || [];
    if (notes.length) {
      limitations.append(createElement("h3", "", "数据边界"));
      const list = createElement("ul");
      for (const note of notes) list.append(createElement("li", "", note));
      limitations.append(list);
    }
  }

  if (calendar) renderCalendar(calendar);
}

async function loadFeedback() {
  const date = localDateValue();
  const calendarQuery = state.feedbackCalendarMonth
    ? `?month=${encodeURIComponent(state.feedbackCalendarMonth)}`
    : "";
  const [dailyResult, weeklyResult, calendarResult] = await Promise.allSettled([
    api(`/api/feedback/daily?date=${date}`),
    api(`/api/feedback/weekly?end=${date}`),
    api(`/api/feedback/calendar${calendarQuery}`)
  ]);
  const feedback = { ...(state.feedback || {}) };
  if (dailyResult.status === "fulfilled") {
    feedback.daily = dailyResult.value;
  }
  if (weeklyResult.status === "fulfilled") {
    feedback.weekly = weeklyResult.value;
  }
  if (calendarResult.status === "fulfilled") {
    feedback.calendar = calendarResult.value;
    state.feedbackCalendarMonth = calendarResult.value.month;
  }
  state.feedback = feedback;
  renderFeedback();
  const failures = [
    dailyResult.status === "rejected"
      ? `日总结：${dailyResult.reason?.message || "加载失败"}`
      : null,
    weeklyResult.status === "rejected"
      ? `周报：${weeklyResult.reason?.message || "加载失败"}`
      : null,
    calendarResult.status === "rejected"
      ? `打卡月历：${calendarResult.reason?.message || "加载失败"}`
      : null
  ].filter(Boolean);
  if (failures.length) {
    throw new Error(failures.join("；"));
  }
}

async function refreshAll() {
  const targets = [
    { name: "学习概览", load: loadDashboard },
    { name: "题库", load: loadQuestions },
    { name: "学习反馈", load: loadFeedback },
    { name: "知识点地图", load: loadKnowledge }
  ];
  const results = await Promise.allSettled(
    targets.map((target) => target.load())
  );
  const failures = results
    .map((result, index) => ({ result, name: targets[index].name }))
    .filter(({ result }) => result.status === "rejected");
  if (failures.length) {
    console.error(
      "页面刷新失败",
      failures.map(({ name, result }) => ({
        name,
        error: result.reason
      }))
    );
  }
  return { ok: failures.length === 0, failures };
}

async function loadNextReview() {
  cancelReviewAutoAdvance();
  const loading = $("#review-loading");
  const card = $("#review-card");
  const empty = $("#review-empty");
  loading.hidden = false;
  card.hidden = true;
  empty.hidden = true;
  try {
    const [review, queue] = await Promise.all([
      api("/api/review/next"),
      api("/api/review/queue?limit=20").catch(() => ({ items: [] }))
    ]);
    state.reviewQueue = queue.items || [];
    if (!review) {
      state.review = null;
      showReviewEmpty();
      return;
    }
    state.review = review;
    renderReview();
  } catch (error) {
    loading.hidden = true;
    showToast(error.message, true);
    showReviewEmpty("复习内容暂时加载失败", "请稍后重新进入当前页面。");
  }
}

function showReviewEmpty(
  title = "今天暂时没有要复习的题",
  copy = "可以录入一道最近不会的题，系统会把它放到优先位置。"
) {
  cancelReviewAutoAdvance();
  state.review = null;
  $("#review-loading").hidden = true;
  $("#review-card").hidden = true;
  const empty = $("#review-empty");
  $("#review-empty-title").textContent = title;
  $("#review-empty-copy").textContent = copy;
  empty.hidden = false;
  $("#review-progress").style.width = "100%";
  $("#review-session-label").textContent = "本轮复习已完成";
  syncReviewFocusChrome();
}

const reviewFocusInertSelectors = [
  "#main-sidebar",
  ".topbar",
  "#view-review .page-heading"
];

function setReviewFocusInert(active) {
  if (active) {
    const previous = new Map();
    for (const selector of reviewFocusInertSelectors) {
      const element = $(selector);
      if (!element) continue;
      previous.set(element, element.inert);
      element.inert = true;
    }
    state.reviewFocusInert = previous;
    return;
  }
  if (!state.reviewFocusInert) return;
  for (const [element, wasInert] of state.reviewFocusInert) {
    element.inert = wasInert;
  }
  state.reviewFocusInert = null;
}

function reviewFocusProgressText() {
  const review = state.review;
  if (!review) return "本轮复习已完成";
  const queue = state.reviewQueue || [];
  const index = queue.findIndex((item) => item.id === review.id);
  if (index >= 0 && queue.length) return `第 ${index + 1} / ${queue.length} 题`;
  return "第 1 题";
}

function syncReviewNavigation() {
  const review = state.review;
  const queue = state.reviewQueue || [];
  const boundaries = reviewNavigationBoundaries(review, queue);
  const previousButtons = [
    $("#review-prev-button"),
    $("#review-focus-prev-button")
  ];
  const nextButtons = [
    $("#review-next-button"),
    $("#review-focus-next-button")
  ];
  for (const button of previousButtons) {
    if (button) button.disabled = !boundaries.previous;
  }
  for (const button of nextButtons) {
    if (button) button.disabled = !boundaries.next;
  }

  const position = reviewFocusProgressText();
  const positionLabel = $("#review-position");
  if (positionLabel) positionLabel.textContent = position;
  const focusProgress = $("#review-focus-progress");
  if (focusProgress) focusProgress.textContent = position;
  const index = reviewQueueIndex(review, queue);
  if (index >= 0 && queue.length) {
    $("#review-progress").style.width = `${Math.round(
      ((index + 1) / queue.length) * 100
    )}%`;
  }
  if (review) {
    const sessionState =
      review.status === "new" ? "优先处理当前不会的题" : "逐步把思路补完整";
    $("#review-session-label").textContent = `${position} · ${sessionState}`;
  }
}

function cancelReviewAutoAdvance() {
  if (state.reviewAutoAdvanceTimer === null) return;
  window.clearTimeout(state.reviewAutoAdvanceTimer);
  state.reviewAutoAdvanceTimer = null;
}

function completeReviewQueue() {
  cancelReviewAutoAdvance();
  state.review = null;
  if (window.location.hash.startsWith("#review/")) {
    history.replaceState(null, "", "#review");
  }
  showReviewEmpty(
    "本轮复习已完成",
    "今天到期的复习已经全部完成。可以回到题库继续整理。"
  );
}

async function advanceReviewAfterCorrect() {
  if (!state.review || state.busy) return;
  const index = reviewQueueIndex(state.review, state.reviewQueue || []);
  if (index < 0) {
    await loadNextReview();
    return;
  }
  const target = reviewNavigationTarget(
    state.review,
    state.reviewQueue || [],
    "next"
  );
  if (target) {
    await navigateReview("next");
  } else {
    completeReviewQueue();
  }
}

function scheduleReviewAutoAdvance() {
  cancelReviewAutoAdvance();
  state.reviewAutoAdvanceTimer = window.setTimeout(() => {
    state.reviewAutoAdvanceTimer = null;
    advanceReviewAfterCorrect().catch((error) => {
      showToast(error.message, true);
    });
  }, REVIEW_AUTO_ADVANCE_DELAY_MS);
}

function captureReviewDraft() {
  const review = state.review;
  if (!review || state.reviewSubmitted) return;
  const inputs = $$("[data-review-part-id]", $("#review-parts"));
  const values = inputs.map((input) => ({
    partId: Number(input.dataset.reviewPartId),
    value: input.value
  }));
  const hasInput = values.some((item) => String(item.value || "").trim());
  const hintLevel = state.reviewHintLevel || 0;
  const reviewId = Number(review.id);
  if (!hasInput && hintLevel === 0) {
    state.reviewDrafts.delete(reviewId);
    return;
  }
  const draft = {
    values,
    hintLevel,
    hintRequestKey: state.hintRequestKey,
    followUpRequestKey: state.followUpRequestKey,
    attemptRequestKey: state.attemptRequestKey,
    hint: null
  };
  const hintPanel = $("#hint-panel");
  if (hintLevel > 0 && hintPanel && !hintPanel.hidden) {
    draft.hint = {
      level: hintLevel,
      title: $("#review-hint-title")?.textContent || "",
      content: $("#review-hint")?.textContent || "",
      steps: $$("#review-steps li").map((item) => item.textContent),
      nextHidden: Boolean($("#next-hint-button")?.hidden)
    };
  }
  state.reviewDrafts.set(reviewId, draft);
}

function restoreHintPanel(hint) {
  const number = $(".hint-number");
  if (number) number.textContent = `提示 ${hint.level}`;
  const title = $("#review-hint-title");
  if (title) title.textContent = hint.title;
  const content = $("#review-hint");
  if (content) content.textContent = hint.content;
  const steps = $("#review-steps");
  if (steps) {
    steps.replaceChildren();
    for (const step of hint.steps || []) {
      steps.append(createElement("li", "", step));
    }
  }
  const nextButton = $("#next-hint-button");
  if (nextButton) nextButton.hidden = hint.nextHidden;
}

function restoreReviewDraft(review) {
  const draft = state.reviewDrafts.get(Number(review.id));
  if (!draft) return false;
  const inputs = $$("[data-review-part-id]", $("#review-parts"));
  for (const input of inputs) {
    const saved = draft.values.find(
      (item) => item.partId === Number(input.dataset.reviewPartId)
    );
    if (saved) input.value = saved.value;
  }
  state.reviewHintLevel = Number(draft.hintLevel) || 0;
  state.hintRequestKey = draft.hintRequestKey || null;
  state.followUpRequestKey = draft.followUpRequestKey || null;
  state.attemptRequestKey = draft.attemptRequestKey || null;
  const hasInput = draft.values.some((item) =>
    String(item.value || "").trim()
  );
  if (hasInput) {
    $("#review-pre-actions").hidden = true;
    $("#hint-panel").hidden = true;
    $("#answer-form").hidden = false;
  } else if (draft.hint) {
    $("#review-pre-actions").hidden = true;
    $("#answer-form").hidden = true;
    $("#hint-panel").hidden = false;
    restoreHintPanel(draft.hint);
  }
  return true;
}

async function navigateReview(direction) {
  if (!state.review || state.busy) return false;
  cancelReviewAutoAdvance();
  const target = reviewNavigationTarget(
    state.review,
    state.reviewQueue || [],
    direction
  );
  if (!target) return false;
  captureReviewDraft();
  state.busy = true;
  try {
    await openReview(target.id);
    return true;
  } finally {
    state.busy = false;
  }
}

function syncReviewFocusChrome() {
  syncReviewNavigation();
  const point = $("#review-focus-point");
  if (point) {
    const label = state.review?.knowledgePoint || "";
    point.textContent = label;
    point.hidden = !label;
  }
}

async function enterReviewFocus() {
  if (state.reviewFocusMode) return;
  state.reviewFocusMode = true;
  state.reviewFocusScrollY = window.scrollY;
  document.body.classList.add("review-focus-mode");
  document.documentElement.classList.add("review-focus-mode");
  const bar = $("#review-focus-bar");
  if (bar) bar.hidden = false;
  syncReviewFocusChrome();

  try {
    const sidebar = $(".sidebar");
    if (sidebar) {
      sidebar.classList.remove("is-open");
      if (
        typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 820px)").matches
      ) {
        sidebar.inert = true;
      }
    }
    const menuButton = $("#menu-button");
    if (menuButton) {
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.setAttribute("aria-label", "打开菜单");
    }
  } catch {
    /* 侧栏状态不能阻断专注层 */
  }

  try {
    setReviewFocusInert(true);
  } catch {
    /* 背景隔离失败时仍保留专注层 */
  }

  try {
    const view = $("#view-review");
    if (view) view.scrollTop = 0;
    window.scrollTo(0, 0);
    $("#review-question-block")?.focus({ preventScroll: true });
  } catch {
    /* 滚动或初始聚焦失败时仍保留专注层 */
  }

  try {
    if (typeof document.documentElement.requestFullscreen === "function") {
      await document.documentElement.requestFullscreen();
    }
  } catch {
    /* 浏览器不允许原生全屏时使用页面内专注模式 */
  }
  if (!state.reviewFocusMode) {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        /* 浏览器已退出全屏 */
      }
    }
    return;
  }
  try {
    $("#review-question-block")?.focus({ preventScroll: true });
  } catch {
    /* 原生全屏后聚焦失败不影响专注层 */
  }
}

async function exitReviewFocus({ restoreFocus = true, skipFullscreenExit = false } = {}) {
  if (!state.reviewFocusMode) return;
  state.reviewFocusMode = false;
  const shouldExitFullscreen =
    !skipFullscreenExit && Boolean(document.fullscreenElement);
  document.body.classList.remove("review-focus-mode");
  document.documentElement.classList.remove("review-focus-mode");
  const bar = $("#review-focus-bar");
  if (bar) bar.hidden = true;
  setReviewFocusInert(false);
  window.scrollTo({ top: state.reviewFocusScrollY, behavior: "auto" });
  if (shouldExitFullscreen) {
    try {
      await document.exitFullscreen();
    } catch {
      /* 浏览器已退出全屏 */
    }
  }
  if (restoreFocus) {
    $("#review-enter-focus-button")?.focus({ preventScroll: true });
  }
}

function splitAnswerVariants(value) {
  return String(value || "")
    .split(/[或;；\n]/)
    .map((answer) => answer.trim())
    .filter(Boolean);
}

function appendField(container, labelText, control) {
  const label = createElement("label", "field");
  label.append(createElement("span", "", labelText), control);
  container.append(label);
  return control;
}

function createPartEditor(part = {}, index = 0) {
  const editor = createElement("article", "part-editor");
  editor.dataset.hint = part.hint || "";
  editor.dataset.explanation = part.explanation || "";
  const heading = createElement("div", "part-editor-heading");
  heading.append(
    createElement("strong", "part-editor-title", `小问 ${index + 1}`)
  );
  const headingActions = createElement("div", "part-editor-actions");
  const moveUp = createElement("button", "part-move-button", "↑");
  moveUp.type = "button";
  moveUp.dataset.movePart = "-1";
  moveUp.title = "上移这个小问";
  const moveDown = createElement("button", "part-move-button", "↓");
  moveDown.type = "button";
  moveDown.dataset.movePart = "1";
  moveDown.title = "下移这个小问";
  const removeButton = createElement("button", "part-remove-button");
  removeButton.type = "button";
  removeButton.dataset.removePart = "true";
  removeButton.title = "删除这个小问";
  removeButton.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M9 7V4.5h6V7M7 7l1 12h8l1-12M10 10.5v5M14 10.5v5" /></svg>';
  headingActions.append(moveUp, moveDown, removeButton);
  heading.append(headingActions);
  editor.append(heading);

  const grid = createElement("div", "part-editor-grid");
  const labelInput = document.createElement("input");
  labelInput.dataset.partField = "label";
  labelInput.maxLength = 200;
  labelInput.placeholder = "例如：工作效率比";
  labelInput.value = part.label || "";
  appendField(grid, "小问名称", labelInput);

  const typeSelect = document.createElement("select");
  typeSelect.dataset.partField = "answerType";
  for (const [value, label] of [
    ["auto", "自动判断"],
    ["number", "数值"],
    ["fraction", "分数"],
    ["percent", "百分数"],
    ["ratio", "比"],
    ["text", "文本"]
  ]) {
    const option = createElement("option", "", label);
    option.value = value;
    typeSelect.append(option);
  }
  typeSelect.value = part.answerType || "auto";
  appendField(grid, "答案类型", typeSelect);

  const promptInput = document.createElement("input");
  promptInput.dataset.partField = "prompt";
  promptInput.maxLength = 2000;
  promptInput.placeholder = "可选：这个小问的具体问题";
  promptInput.value = part.prompt || "";
  appendField(grid, "小问题干", promptInput);

  const studentAnswerInput = document.createElement("input");
  studentAnswerInput.dataset.partField = "studentAnswer";
  studentAnswerInput.maxLength = 1000;
  studentAnswerInput.placeholder = "不会做可以留空";
  studentAnswerInput.value = part.studentAnswer || "";
  appendField(grid, "你当时的答案", studentAnswerInput);

  const answerInput = document.createElement("input");
  answerInput.dataset.partField = "acceptedAnswers";
  answerInput.maxLength = 2000;
  answerInput.required = true;
  answerInput.placeholder = "例如：1:6；2:12";
  answerInput.value = (part.acceptedAnswers || []).join("；");
  appendField(grid, "可接受答案", answerInput);

  const pointSelect = document.createElement("select");
  pointSelect.dataset.partField = "knowledgePoint";
  const autoPoint = createElement("option", "", "跟随整题知识点");
  autoPoint.value = "";
  pointSelect.append(autoPoint);
  for (const point of state.knowledgePoints) {
    const option = createElement("option", "", point.name);
    option.value = point.name;
    pointSelect.append(option);
  }
  pointSelect.value = part.knowledgePoint || "";
  appendField(grid, "小问知识点", pointSelect);

  editor.append(grid);
  return editor;
}

function renumberPartEditors() {
  const editors = $$(".part-editor", $("#parts-list"));
  editors.forEach((editor, index) => {
    $(".part-editor-title", editor).textContent = `小问 ${index + 1}`;
    $('[data-move-part="-1"]', editor).disabled = index === 0;
    $('[data-move-part="1"]', editor).disabled = index === editors.length - 1;
  });
}

function renderPartsEditor(parts = []) {
  const list = $("#parts-list");
  list.replaceChildren();
  const source = parts.length
    ? parts
    : [{ label: "", acceptedAnswers: [] }];
  source.forEach((part, index) => {
    list.append(createPartEditor(part, index));
  });
  renumberPartEditors();
}

function collectMistakeParts({ requireAnswers = true } = {}) {
  const parts = $$(".part-editor", $("#parts-list")).map((editor, index) => {
    const acceptedAnswers = splitAnswerVariants(
      $('[data-part-field="acceptedAnswers"]', editor).value
    );
    if (requireAnswers && !acceptedAnswers.length) {
      throw new Error(`请填写小问 ${index + 1} 的答案`);
    }
    const answerType = $('[data-part-field="answerType"]', editor).value;
    return {
      label: $('[data-part-field="label"]', editor).value.trim(),
      prompt: $('[data-part-field="prompt"]', editor).value.trim(),
      studentAnswer: $(
        '[data-part-field="studentAnswer"]',
        editor
      ).value.trim(),
      answerType,
      comparisonRule: answerType === "ratio" ? "ratio" : "auto",
      knowledgePoint: $(
        '[data-part-field="knowledgePoint"]',
        editor
      ).value,
      hint: editor.dataset.hint || "",
      explanation: editor.dataset.explanation || "",
      acceptedAnswers
    };
  });
  if (!parts.length) throw new Error("请至少添加一个小问");
  return parts;
}

function displayReviewPartTitle(part, partCount) {
  const label = String(part.label || "").trim();
  const name = label || String(part.prompt || "").trim();
  if (partCount > 1) {
    if (!name) return `小问 ${part.partNo}`;
    return /^小问\s*\d+/.test(name) ? name : `小问 ${part.partNo} · ${name}`;
  }
  return name || "你的答案";
}

function renderReviewPartInputs(review) {
  const container = $("#review-parts");
  container.replaceChildren();
  for (const part of review.parts || []) {
    const wrapper = createElement("div", "review-part");
    const partName = String(part.label || part.prompt || "").trim();
    const label = createElement(
      "label",
      "",
      displayReviewPartTitle(part, review.partCount)
    );
    if (part.prompt && part.prompt !== partName) {
      label.append(createElement("small", "", part.prompt));
    }
    const input = document.createElement("input");
    input.dataset.reviewPartId = String(part.id);
    input.placeholder = part.answerType === "ratio" ? "例如：1:6" : "写出答案";
    input.autocomplete = "off";
    input.maxLength = 3000;
    label.append(input);
    wrapper.append(label);
    container.append(wrapper);
  }
}

function renderReview() {
  cancelReviewAutoAdvance();
  const review = state.review;
  state.reviewSubmitted = false;
  $("#review-loading").hidden = true;
  $("#review-empty").hidden = true;
  $("#review-card").hidden = false;
  state.reviewSessionId = review.reviewSessionId || null;
  $("#review-point").textContent = review.knowledgePoint;
  $("#review-edit-button").hidden = true;
  $("#review-attempt").textContent = review.attemptCount
    ? `第 ${review.attemptCount + 1} 次独立练习`
    : "第一次独立重做";
  $("#review-question").textContent = displayQuestion(review);
  const reviewAttachments = $("#review-attachments");
  reviewAttachments.replaceChildren();
  reviewAttachments.hidden = !(review.attachments || []).length;
  for (const attachment of review.attachments || []) {
    reviewAttachments.append(createAttachmentImage(attachment));
  }
  $("#review-hint").textContent = review.hint;

  const steps = $("#review-steps");
  steps.replaceChildren();
  for (const step of review.methodSteps || []) {
    steps.append(createElement("li", "", step));
  }

  $("#review-answer-area").hidden = false;
  $("#review-pre-actions").hidden = false;
  $("#hint-panel").hidden = true;
  $("#answer-form").hidden = true;
  $("#answer-form").reset();
  renderReviewPartInputs(review);
  $("#review-result").hidden = true;
  $("#review-result").replaceChildren();
  state.reviewHintLevel = 0;
  state.hintRequestKey = null;
  state.followUpRequestKey = null;
  state.attemptRequestKey = null;
  $("#follow-up-input").value = "";
  $("#follow-up-answer").hidden = true;
  $("#follow-up-answer").replaceChildren();
  $("#return-to-answer-button").hidden = true;
  restoreReviewDraft(review);
  syncReviewFocusChrome();
  if (state.reviewFocusMode) {
    const view = $("#view-review");
    if (view) view.scrollTop = 0;
    $("#review-question-block")?.focus({ preventScroll: true });
  }
}

async function openReview(id, { updateHash = true } = {}) {
  cancelReviewAutoAdvance();
  try {
    const [review, queue] = await Promise.all([
      api(`/api/review/${id}`),
      api("/api/review/queue?limit=20").catch(() => ({ items: [] }))
    ]);
    state.reviewQueue = queue.items || [];
    state.review = review;
    showView("review", { updateHash: false });
    renderReview();
    if (updateHash && window.location.hash !== `#review/${id}`) {
      history.pushState(null, "", `#review/${id}`);
    }
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadHintLevel(level) {
  if (!state.review || state.busy) return;
  if (!state.hintRequestKey) state.hintRequestKey = createRequestKey();
  $("#review-pre-actions").hidden = true;
  $("#hint-panel").hidden = false;
  const nextButton = $("#next-hint-button");
  setBusy(nextButton, true, "正在给提示…");
  state.busy = true;
  try {
    const hint = await api(`/api/review/${state.review.id}/hints`, {
      method: "POST",
      headers: { "Idempotency-Key": state.hintRequestKey },
      body: JSON.stringify({ level })
    });
    state.reviewHintLevel = hint.level;
    $(".hint-number").textContent = `提示 ${hint.level}`;
    $("#review-hint-title").textContent = hint.title;
    $("#review-hint").textContent = hint.content;
    const steps = $("#review-steps");
    steps.replaceChildren();
    for (const question of hint.guidingQuestions || []) {
      steps.append(createElement("li", "", question));
    }
    nextButton.hidden = hint.level >= 4;
    state.hintRequestKey = null;
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.busy = false;
    setBusy(nextButton, false);
  }
}

function showHint({ fromResult = false } = {}) {
  if (fromResult) {
    $("#review-answer-area").hidden = false;
    $("#answer-form").hidden = true;
    $("#review-result").hidden = true;
  }
  loadHintLevel(Math.min(4, state.reviewHintLevel + 1));
}

function showAnswerForm() {
  $("#review-answer-area").hidden = false;
  $("#review-result").hidden = true;
  $("#review-pre-actions").hidden = true;
  $("#hint-panel").hidden = true;
  $("#answer-form").hidden = false;
  $("#review-parts input")?.focus();
}

async function submitFollowUp() {
  if (!state.review || state.busy) return;
  const question = $("#follow-up-input").value.trim();
  if (!question) {
    showToast("请先写下你的疑问", true);
    return;
  }
  if (!state.followUpRequestKey) {
    state.followUpRequestKey = createRequestKey();
  }
  const button = $("#follow-up-button");
  state.busy = true;
  setBusy(button, true, "正在回答…");
  try {
    const answer = await api(
      `/api/review/${state.review.id}/follow-up`,
      {
        method: "POST",
        headers: { "Idempotency-Key": state.followUpRequestKey },
        body: JSON.stringify({
          question,
          hintLevel: Math.max(1, state.reviewHintLevel)
        })
      }
    );
    const target = $("#follow-up-answer");
    target.replaceChildren(
      createElement("strong", "", answer.title),
      createElement("p", "", answer.content),
      createElement(
        "p",
        "",
        `下一步：${answer.suggestedNextStep}`
      )
    );
    target.hidden = false;
    $("#return-to-answer-button").hidden = false;
    $("#follow-up-input").value = "";
    state.followUpRequestKey = null;
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.busy = false;
    setBusy(button, false);
  }
}

async function submitAttempt(event) {
  event.preventDefault();
  if (!state.review || state.busy) return;
  cancelReviewAutoAdvance();
  const reviewId = Number(state.review.id);
  const answers = $$("[data-review-part-id]", $("#review-parts")).map(
    (input) => ({
      partId: Number(input.dataset.reviewPartId),
      value: input.value.trim()
    })
  );
  const button = $("#answer-form button[type='submit']");
  if (!state.attemptRequestKey) state.attemptRequestKey = createRequestKey();
  state.busy = true;
  setBusy(button, true, "正在判断…");
  let result = null;
  try {
    result = await api(`/api/mistakes/${reviewId}/attempts`, {
      method: "POST",
      headers: {
        "Idempotency-Key": state.attemptRequestKey,
        ...(state.reviewSessionId
          ? { "X-Review-Session": state.reviewSessionId }
          : {})
      },
      body: JSON.stringify({
        answer: answers.length === 1 ? answers[0].value : "",
        answers,
        independent: state.reviewHintLevel === 0,
        hintLevel: state.reviewHintLevel
      })
    });
    state.reviewAttemptsThisSession += 1;
    state.attemptRequestKey = null;
    state.reviewSubmitted = true;
    state.reviewDrafts.delete(reviewId);
    renderReviewResult(result);
    const refresh = await refreshAll();
    if (!refresh.ok) {
      showToast("作答已提交，但页面刷新失败，请刷新页面查看最新数据。", true);
    }
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.busy = false;
    setBusy(button, false);
    if (result && reviewShouldAutoAdvance(result)) {
      scheduleReviewAutoAdvance();
    }
  }
}

function renderReviewResult(result) {
  const area = $("#review-answer-area");
  const target = $("#review-result");
  area.hidden = true;
  $("#review-edit-button").hidden = false;
  target.hidden = false;
  target.className = `review-result ${
    result.outcome === "correct"
      ? "is-correct"
      : result.outcome === "partial"
        ? "is-partial"
        : "is-wrong"
  }`;
  target.replaceChildren();

  const heading = createElement("div", "result-heading");
  const mark = createElement("span", "result-mark");
  mark.innerHTML = result.correct
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 7" /></svg>'
    : result.outcome === "partial"
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" /></svg>';
  const headingText = createElement("span");
  headingText.append(
    createElement("strong", "", reviewResultTitle(result)),
    createElement("small", "", reviewResultStatus(result))
  );
  heading.append(mark, headingText);
  target.append(heading);

  if (!result.correct && result.partResults?.length) {
    const partList = createElement("div", "result-parts");
    for (const part of result.partResults) {
      const item = createElement(
        "div",
        `result-part ${part.outcome === "correct" ? "is-correct" : "is-wrong"}`
      );
      const itemHeading = createElement("div", "result-part-heading");
      itemHeading.append(
        createElement(
          "strong",
          "",
          displayReviewPartTitle(part, result.partResults.length)
        ),
        createElement(
          "span",
          "",
          part.outcome === "correct" ? "正确" : "需订正"
        )
      );
      item.append(
        itemHeading,
        createElement("p", "", `你的答案：${part.rawAnswer || "未填写"}`)
      );
      partList.append(item);
    }
    target.append(partList);
  }

  if (result.correct) {
    target.append(
      createElement(
        "p",
        "result-copy",
        "整题全部答对。系统会短暂停留后自动切换；若已是最后一题，则进入完成状态。"
      )
    );
    target.focus({ preventScroll: true });
    return;
  }

  const actions = createElement("div", "result-actions");
  const retry = createElement("button", "primary-button", "再试一次");
  retry.type = "button";
  retry.id = "review-result-retry-button";
  const hint = createElement("button", "secondary-button", "查看提示");
  hint.type = "button";
  hint.id = "review-result-hint-button";
  hint.setAttribute("aria-label", "主动查看提示");
  actions.append(retry, hint);
  target.append(
    actions,
    createElement(
      "p",
      "result-copy",
      "答案、步骤分析、诊断和订正思路不会自动展示；只有主动点击提示后才会加载分级提示。"
    )
  );
  target.focus({ preventScroll: true });
}

function isEntryChoiceOpen() {
  return $("#entry-choice-dialog").open;
}

function openEntryChoice(
  trigger = document.activeElement,
  { preserveTrigger = false } = {}
) {
  const dialog = $("#entry-choice-dialog");
  state.entryPhotoPickerActive = false;
  state.entryPhotoCancelGuard = false;
  if (trigger instanceof HTMLElement && trigger.isConnected) {
    state.entryChoiceTrigger = trigger;
  } else if (!preserveTrigger) {
    state.entryChoiceTrigger = null;
  }
  if (!dialog.open) dialog.showModal();
  $("#entry-photo-button").focus({ preventScroll: true });
}

function closeEntryChoice({
  restoreFocus = true,
  preserveTrigger = false
} = {}) {
  const dialog = $("#entry-choice-dialog");
  const trigger = state.entryChoiceTrigger;
  state.entryPhotoPickerActive = false;
  state.entryPhotoCancelGuard = false;
  if (!preserveTrigger) state.entryChoiceTrigger = null;
  if (dialog.open) dialog.close();
  if (restoreFocus && trigger?.isConnected) {
    trigger.focus({ preventScroll: true });
  }
}

function openPhotoEntry() {
  state.entryPhotoPickerActive = true;
  $("#entry-photo-file-input").click();
}

function openManualEntry() {
  closeEntryChoice({ restoreFocus: false, preserveTrigger: true });
  state.addDialogReturnToEntryChoice = true;
  openAddDialog();
}

function returnToEntryChoiceFromManual() {
  closeAddDialog();
  openEntryChoice(null, { preserveTrigger: true });
}

function openAddDialog() {
  const dialog = $("#add-dialog");
  closeCropEditor();
  $("#manual-entry-back-button").hidden =
    !state.addDialogReturnToEntryChoice;
  $("#add-form").reset();
  renderPartsEditor();
  state.dialogAttachments = [];
  state.newAttachmentIds = new Set();
  state.originalPreviewIds = new Set();
  state.ocrAttachmentId = null;
  state.imageUploads = 0;
  $("#ocr-panel").hidden = true;
  $("#ocr-candidate").hidden = true;
  renderDialogAttachments();
  $("#diagnosis-preview").hidden = true;
  state.dialogMode = "create";
  state.editingMistakeId = null;
  state.editSubmissionKey = null;
  state.lastDiagnosis = null;
  $("#dialog-eyebrow").textContent = "建立学习证据";
  $("#dialog-title").textContent = "录入一道错题";
  $("#dialog-footnote").textContent = "保存后会优先进入今日复习。";
  $("#save-mistake-button").textContent = "保存并开始复习";
  if (!dialog.open) dialog.showModal();
  window.setTimeout(() => $("#question-input").focus(), 80);
}

async function openEditDialog(
  id,
  { context = "mistake-library" } = {}
) {
  try {
    const session = await api(`/api/mistakes/${id}/edit-session`, {
      method: "POST",
      body: JSON.stringify({
        confirmed: true,
        context,
        ...(context === "review" && state.reviewSessionId
          ? { reviewSessionId: state.reviewSessionId }
          : {})
      })
    });
    const mistake = await api(`/api/mistakes/${id}/edit`, {
      headers: {
        "X-Edit-Session": session.token
      }
    });
    const form = $("#add-form");
    form.reset();
    form.elements.question.value = mistake.question;
    form.elements.knowledgePoint.value = mistake.knowledgePoint;
    form.elements.errorType.value = mistake.errorType;
    form.elements.analysis.value = mistake.analysis || "";
    renderPartsEditor(mistake.parts || []);
    closeCropEditor();
    state.dialogAttachments = [...(mistake.attachments || [])];
    state.newAttachmentIds = new Set();
    state.originalPreviewIds = new Set();
    state.ocrAttachmentId = null;
    state.imageUploads = 0;
    $("#ocr-panel").hidden = true;
    $("#ocr-candidate").hidden = true;
    renderDialogAttachments();
    state.dialogMode = "edit";
    state.addDialogReturnToEntryChoice = false;
    $("#manual-entry-back-button").hidden = true;
    state.editingMistakeId = id;
    state.editSubmissionKey = null;
    state.lastDiagnosis = null;
    $("#dialog-eyebrow").textContent = "修正录入信息";
    $("#dialog-title").textContent = "修改错题";
    $("#dialog-footnote").textContent =
      "修改题目、正确答案或知识点会重置掌握进度，历史作答仍会保留。";
    $("#save-mistake-button").textContent = "保存修改";
    $("#diagnosis-preview").hidden = true;
    const dialog = $("#add-dialog");
    if (!dialog.open) dialog.showModal();
    window.setTimeout(() => $("#question-input").focus(), 80);
  } catch (error) {
    showToast(error.message, true);
  }
}

function closeAddDialog({ discardAttachments = true } = {}) {
  closeCropEditor();
  if (discardAttachments) discardNewAttachments();
  const dialog = $("#add-dialog");
  if (dialog.open) dialog.close();
  state.dialogAttachments = [];
  state.newAttachmentIds = new Set();
  state.originalPreviewIds = new Set();
  state.ocrAttachmentId = null;
  state.imageUploads = 0;
  $("#ocr-panel").hidden = true;
  $("#ocr-candidate").hidden = true;
  state.dialogMode = "create";
  state.addDialogReturnToEntryChoice = false;
  $("#manual-entry-back-button").hidden = true;
  state.editingMistakeId = null;
  state.editSubmissionKey = null;
  state.lastDiagnosis = null;
}

let diagnosisTimer;
function invalidateDiagnosis() {
  state.lastDiagnosis = null;
  $("#diagnosis-preview").hidden = true;
  $("#diagnosis-details").replaceChildren();
}

function renderDiagnosisPreview(result) {
  const details = $("#diagnosis-details");
  details.replaceChildren();
  const facts = createElement("div", "diagnosis-facts");
  facts.append(
    createElement(
      "span",
      "diagnosis-fact",
      result.source === "llm" ? "AI 诊断" : "规则诊断"
    ),
    createElement(
      "span",
      "diagnosis-fact",
      `置信度 ${Math.round(Number(result.confidence || 0) * 100)}%`
    )
  );
  details.append(facts);

  if (result.evidence?.length) {
    const list = createElement("ul", "diagnosis-list");
    list.append(createElement("li", "", "诊断依据"));
    for (const evidence of result.evidence) {
      list.append(createElement("li", "", `• ${evidence}`));
    }
    details.append(list);
  }
  if (result.knowledgeSources?.length) {
    details.append(
      createElement(
        "p",
        "diagnosis-source",
        `知识来源：${result.knowledgeSources.join("；")}`
      )
    );
  }
  if (result.partAnalyses?.length) {
    const heading = createElement(
      "p",
      "diagnosis-source",
      "请核对分问诊断（保存即确认）："
    );
    const list = createElement("ul", "diagnosis-part-list");
    for (const part of result.partAnalyses) {
      const item = document.createElement("li");
      const title = createElement(
        "strong",
        "",
        `${part.partNo}. ${part.label}`
      );
      item.append(
        title,
        document.createTextNode(
          ` · ${part.errorType}${part.missingConcept ? ` · ${part.missingConcept}` : ""}${
            part.initialHint ? ` · 提示：${part.initialHint}` : ""
          }`
        )
      );
      list.append(item);
    }
    details.append(heading, list);
  }
}

async function updateDiagnosis() {
  const question = $("#question-input").value.trim();
  const preview = $("#diagnosis-preview");
  const copy = $("#diagnosis-copy");
  if (question.length < 4) {
    invalidateDiagnosis();
    return;
  }

  const requestNumber = ++state.diagnosisRequest;
  const form = new FormData($("#add-form"));
  const parts = collectMistakeParts({ requireAnswers: false });
  const firstAnswer = splitAnswerVariants(
    $('[data-part-field="acceptedAnswers"]', $("#parts-list"))?.value || ""
  )[0];
  try {
    const result = await api("/api/diagnose", {
      method: "POST",
      body: JSON.stringify({
        question,
        studentAnswer:
          $('[data-part-field="studentAnswer"]', $("#parts-list"))?.value || "",
        correctAnswer: firstAnswer || "",
        analysis: form.get("analysis") || "",
        knowledgePoint: form.get("knowledgePoint") || "",
        errorType: form.get("errorType") || "",
        parts
      })
    });
    if (requestNumber !== state.diagnosisRequest) return;
    state.lastDiagnosis = result;
    const sourceLabel = result.source === "llm" ? "AI 诊断" : "规则诊断";
    copy.textContent = `${sourceLabel}：${result.knowledgePoint} · ${result.errorType}。${result.hint}`;
    renderDiagnosisPreview(result);
    preview.hidden = false;
  } catch {
    if (requestNumber === state.diagnosisRequest) preview.hidden = true;
  }
}

function queueDiagnosis() {
  window.clearTimeout(diagnosisTimer);
  diagnosisTimer = window.setTimeout(updateDiagnosis, 450);
}

async function saveMistake(event) {
  event.preventDefault();
  if (state.busy) return;
  const form = $("#add-form");
  const data = Object.fromEntries(new FormData(form).entries());
  if (!String(data.question || "").trim() && !state.dialogAttachments.length) {
    showToast("请填写题目或添加题目图片", true);
    return;
  }
  if (state.imageUploads > 0) {
    showToast("图片还在上传，请稍等再保存", true);
    return;
  }
  let parts;
  try {
    parts = collectMistakeParts();
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  data.parts = parts;
  data.studentAnswer = parts.map((part) => part.studentAnswer).join("；");
  data.correctAnswer = parts
    .map((part) => part.acceptedAnswers[0])
    .join("；");
  data.question = String(data.question || "").trim();
  data.attachmentIds = state.dialogAttachments.map((attachment) => attachment.id);
  if (state.lastDiagnosis) data.diagnosis = state.lastDiagnosis;
  const button = $("#save-mistake-button");
  const isEdit = state.dialogMode === "edit" && state.editingMistakeId;
  if (isEdit && !state.editSubmissionKey) {
    state.editSubmissionKey = createRequestKey();
  }
  state.busy = true;
  setBusy(button, true, isEdit ? "正在保存修改…" : "正在诊断并保存…");
  try {
    const result = isEdit
      ? await submitMistakeUpdate(
          state.editingMistakeId,
          data,
          state.editSubmissionKey
        )
      : await api("/api/mistakes", {
          method: "POST",
          body: JSON.stringify(data)
        });
    closeAddDialog({ discardAttachments: false });
    if (isEdit) {
      showView("mistakes");
      showToast(
        result.learningReset
          ? "题目已修改，掌握进度已重置，历史作答仍保留"
          : "题目信息已更新"
      );
    } else {
      state.reviewAttemptsThisSession = 0;
      state.review = result;
      showView("review");
      renderReview();
      showToast(`已归入“${result.knowledgePoint}”，开始独立重做`);
    }
    const refresh = await refreshAll();
    if (!refresh.ok) {
      showToast("数据已保存，但页面刷新失败，请刷新页面查看最新数据。", true);
    }
  } catch (error) {
    showToast(error.message, true);
  } finally {
    state.busy = false;
    setBusy(button, false);
  }
}

async function deleteMistake(id) {
  const item = state.mistakes.find((mistake) => mistake.id === id);
  if (!item) return;
  const label = displayQuestion(item) || "图片题";
  const confirmed = window.confirm(
    `确定删除这道题目吗？\n\n${label.slice(0, 80)}${
      label.length > 80 ? "…" : ""
    }\n\n删除后无法恢复。`
  );
  if (!confirmed) return;
  try {
    await api(`/api/mistakes/${id}`, { method: "DELETE" });
    showToast("题目已删除");
    const refresh = await refreshAll();
    if (!refresh.ok) {
      showToast("题目已删除，但页面刷新失败，请刷新页面。", true);
    }
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadDemo() {
  try {
    const result = await api("/api/demo", { method: "POST" });
    if (result.added) {
      showToast(`已载入 ${result.added} 道六年级数学示例错题`);
      const refresh = await refreshAll();
      if (!refresh.ok) {
        showToast("示例数据已载入，但页面刷新失败，请刷新页面。", true);
      }
    } else {
      showToast("题库中已有内容，示例数据未载入");
    }
  } catch (error) {
    showToast(error.message, true);
  }
}

const VOCAB_SUBJECT_LABELS = { chinese: "语文", english: "英语" };
const VOCAB_SUBJECT_HINTS = {
  chinese: "生字、词语与课本拼音",
  english: "单词、短语与中文释义"
};
const VOCAB_PROMPT_HINTS = {
  pinyin_to_hanzi: "看拼音，写出对应的字或词。",
  zh_to_en: "看中文，写出英文单词。",
  en_to_zh: "看英文，写出中文意思。"
};

const VOCAB_AUDIO_MANIFEST_URL = "/vocab-audio/manifest.json";
const vocabSpeech = {
  supported:
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function",
  voices: [],
  primed: false
};
const vocabAudio = {
  supported:
    typeof window !== "undefined" && typeof window.Audio === "function",
  manifest: null,
  loading: null,
  element: null,
  current: null,
  failedUrls: new Set(),
  token: 0
};

function currentVocabVoice() {
  return matchVocabVoice(vocabSpeech.voices, vocabSpeechLang(state.vocab.subject));
}

function vocabSpeechReady() {
  return Boolean(vocabSpeech.supported && currentVocabVoice());
}

function loadVocabAudioManifest() {
  if (vocabAudio.manifest) return Promise.resolve(vocabAudio.manifest);
  if (vocabAudio.loading) return vocabAudio.loading;
  vocabAudio.loading = fetch(VOCAB_AUDIO_MANIFEST_URL)
    .then((response) => (response.ok ? response.json() : {}))
    .catch(() => ({}))
    .then((manifest) => {
      vocabAudio.manifest =
        manifest && typeof manifest === "object" ? manifest : {};
      vocabAudio.loading = null;
      refreshVocabSpeechAvailability();
      return vocabAudio.manifest;
    });
  return vocabAudio.loading;
}

function vocabAudioAvailable() {
  if (!vocabAudio.manifest) return false;
  const bucket = VOCAB_AUDIO_SUBJECTS[state.vocab.subject];
  const rows = bucket ? vocabAudio.manifest[bucket] : null;
  return Boolean(rows && Object.keys(rows).length);
}

function vocabAudioUrlFor(text) {
  const url = vocabAudioUrl(vocabAudio.manifest || {}, state.vocab.subject, text);
  return url && !vocabAudio.failedUrls.has(url) ? url : "";
}

function vocabSpeakReadyFor(text) {
  return Boolean(vocabAudioUrlFor(text)) || vocabSpeechReady();
}

function refreshVocabSpeechAvailability() {
  renderGardenSpeechState();
  if (state.vocab.dictationPhase === "run") renderVocabPrompt();
}

function syncVocabSpeakButtons() {
  $$("[data-speak-word]").forEach((button) => {
    button.disabled = !vocabSpeakReadyFor(button.dataset.speakWord);
  });
  const dictationSpeak = $("#vocab-dictation-speak");
  if (dictationSpeak) {
    const answer = state.vocab.grading[state.vocab.gradingIndex];
    dictationSpeak.disabled =
      dictationSpeak.dataset.available !== "true" ||
      !vocabSpeakReadyFor(answer?.word);
  }
}

function renderGardenSpeechState() {
  const hint = $("#garden-tts-hint");
  const ttsReady = vocabSpeechReady();
  const ready = ttsReady || vocabAudioAvailable();
  const pending = vocabAudio.manifest === null;
  if (hint) {
    hint.hidden =
      ready || pending || state.vocab.dictationPhase !== "idle";
    if (!ready && !pending) {
      const subjectLabel = VOCAB_SUBJECT_LABELS[state.vocab.subject] || "当前学科";
      hint.textContent = vocabSpeech.supported
        ? vocabSpeech.voices.length
          ? `当前浏览器没有可用的${subjectLabel}发音语音，朗读已关闭；仍可手动翻页对照答案。`
          : "当前浏览器没有可用语音，朗读已关闭；仍可手动翻页对照答案。"
        : "当前浏览器不支持语音朗读，听写仍需手动翻页对照答案。";
    }
  }
  syncVocabSpeakButtons();
}

function refreshVocabVoices() {
  if (!vocabSpeech.supported) {
    vocabSpeech.voices = [];
    renderGardenSpeechState();
    return;
  }
  try {
    vocabSpeech.voices = window.speechSynthesis.getVoices();
  } catch {
    vocabSpeech.voices = [];
  }
  renderGardenSpeechState();
}

function getVocabAudioElement() {
  if (!vocabAudio.supported) return null;
  if (vocabAudio.element) return vocabAudio.element;
  const audio = new window.Audio();
  audio.preload = "auto";
  audio.addEventListener("error", () => {
    const current = vocabAudio.current;
    if (!current) return;
    vocabAudio.failedUrls.add(current.url);
    vocabAudio.current = null;
    syncVocabSpeakButtons();
    speakVocabTts(current.text);
  });
  audio.addEventListener("ended", () => {
    vocabAudio.current = null;
  });
  vocabAudio.element = audio;
  return audio;
}

function stopVocabAudio() {
  vocabAudio.token += 1;
  vocabAudio.current = null;
  const audio = vocabAudio.element;
  if (!audio) return;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch {
    return;
  }
}

function playVocabAudio(url, text) {
  const audio = getVocabAudioElement();
  if (!audio) return false;
  if (vocabSpeech.supported) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Audio playback is still worth attempting.
    }
  }
  vocabAudio.token += 1;
  const token = vocabAudio.token;
  vocabAudio.current = { url, text, token };
  try {
    audio.pause();
    audio.src = url;
    const playback = audio.play();
    if (playback?.catch) {
      playback.catch(() => {
        if (!vocabAudio.current || vocabAudio.current.token !== token) return;
        if (audio.error) vocabAudio.failedUrls.add(url);
        vocabAudio.current = null;
        speakVocabTts(text);
      });
    }
    return true;
  } catch {
    vocabAudio.current = null;
    return false;
  }
}

function speakVocabTts(text) {
  if (!text || !vocabSpeech.supported) {
    renderGardenSpeechState();
    return false;
  }
  const lang = vocabSpeechLang(state.vocab.subject);
  const voice = currentVocabVoice();
  if (!voice) {
    renderGardenSpeechState();
    return false;
  }
  stopVocabAudio();
  try {
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.voice = voice;
    utterance.rate = 0.8;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

function speakVocabText(text) {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (vocabAudio.manifest === null) loadVocabAudioManifest();
  const url = vocabAudioUrlFor(value);
  if (url && playVocabAudio(url, value)) return true;
  return speakVocabTts(value);
}

function primeVocabSpeech() {
  if (!vocabSpeechReady() || vocabSpeech.primed) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new window.SpeechSynthesisUtterance(" ");
    utterance.lang = vocabSpeechLang(state.vocab.subject);
    utterance.voice = currentVocabVoice();
    utterance.volume = 0;
    window.speechSynthesis.speak(utterance);
    vocabSpeech.primed = true;
  } catch {
    vocabSpeech.primed = false;
  }
}

function cancelVocabSpeech() {
  stopVocabAudio();
  if (!vocabSpeech.supported) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    return;
  }
}

function vocabCatalogUnits() {
  const book = state.vocab.catalog?.textbooks?.[0] || null;
  return { book, units: book?.units || [] };
}

function vocabLessonLabel(lesson) {
  if (!lesson) return "";
  const name = lesson.name || "";
  return lesson.lessonNo != null ? `第 ${lesson.lessonNo} 课 · ${name}` : name;
}

function learnKeyFor(unitId, lessonId) {
  return `${unitId || ""}:${lessonId || ""}`;
}

function applyVocabSelection(selection) {
  const vocab = state.vocab;
  const { units } = vocabCatalogUnits();
  vocab.selection = normalizeVocabSelection(selection, units);
  writeVocabModuleSelection(window.localStorage, vocab.subject, vocab.selection);
}

function renderVocabModuleHeader() {
  const title = $("#vocab-module-title");
  const description = $("#vocab-module-description");
  const english = state.vocab.subject === "english";
  if (title) {
    title.textContent = english
      ? "单词训练营"
      : VOCAB_SUBJECT_LABELS[state.vocab.subject] || "字词学习";
  }
  if (description) {
    description.textContent = english
      ? "按计划学习每日新词"
      : "学习新字词，复习已学字词。";
  }
  $$("[data-vocab-module-tab]").forEach((button) => {
    const active = button.dataset.vocabModuleTab === state.vocab.moduleTab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    if (english) {
      button.textContent =
        button.dataset.vocabModuleTab === "learn" ? "今日新词" : "复习已学单词";
    } else {
      button.textContent =
        button.dataset.vocabModuleTab === "learn"
          ? "学习新字词"
          : "复习已学字词";
    }
  });
}

function syncVocabModulePanels() {
  const vocab = state.vocab;
  const dictating = vocab.dictationPhase !== "idle";
  const tabs = $("#vocab-module-tabs");
  if (tabs) tabs.hidden = dictating;
  const learn = $("#vocab-learn-panel");
  if (learn) learn.hidden = dictating || vocab.moduleTab !== "learn";
  const review = $("#vocab-review-panel");
  if (review) review.hidden = dictating || vocab.moduleTab !== "review";
  const dictation = $("#garden-dictation");
  if (dictation) dictation.hidden = !dictating;
}

function renderVocabModule() {
  const vocab = state.vocab;
  renderVocabModuleHeader();
  renderVocabTrainingCamp();
  syncVocabModulePanels();
  if (vocab.moduleTab === "learn") renderVocabLearn();
  else renderVocabReview();
  renderVocabDictationPanel();
  renderGardenSpeechState();
}

function renderVocabLearnSelectors(units, unit, lesson) {
  const unitSelect = $("#vocab-learn-unit");
  const lessonSelect = $("#vocab-learn-lesson");
  if (!unitSelect || !lessonSelect) return;
  unitSelect.replaceChildren();
  for (const entry of units) {
    const option = createElement("option", "", entry.name);
    option.value = String(entry.id);
    unitSelect.append(option);
  }
  unitSelect.disabled = units.length === 0;
  if (unit) unitSelect.value = String(unit.id);
  lessonSelect.replaceChildren();
  const wholeUnit = createElement("option", "", "不选课（按单元）");
  wholeUnit.value = "";
  lessonSelect.append(wholeUnit);
  for (const entry of unit?.lessons || []) {
    const option = createElement("option", "", vocabLessonLabel(entry));
    option.value = String(entry.id);
    lessonSelect.append(option);
  }
  lessonSelect.value = lesson ? String(lesson.id) : "";
  lessonSelect.disabled = !unit;
}

function vocabWordSpeakButton(word) {
  const button = createElement("button", "small-action", "朗读");
  button.type = "button";
  button.dataset.speakWord = String(word ?? "");
  button.disabled = !vocabSpeakReadyFor(word);
  return button;
}

function vocabSpeakIconButton(word) {
  const button = createElement("button", "vocab-speak-icon");
  button.type = "button";
  button.dataset.speakWord = String(word ?? "");
  button.title = "朗读";
  button.setAttribute("aria-label", `朗读 ${word ?? ""}`.trim());
  button.disabled = !vocabSpeakReadyFor(word);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute(
    "d",
    "M4 9v6h4l5 4V5L8 9H4zm12.5 3a4.5 4.5 0 0 0-2.5-4.03v8.05A4.5 4.5 0 0 0 16.5 12z"
  );
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  button.append(svg);
  return button;
}

function renderVocabLearnWord(row) {
  const subject = state.vocab.subject;
  const item = createElement("div", "vocab-learn-item");
  item.append(createElement("strong", "vocab-learn-term", row.word));
  const meta = (subject === "chinese" ? [row.pinyin] : [row.phonetic, row.meaning])
    .filter(Boolean)
    .join(" · ");
  if (meta) item.append(createElement("span", "vocab-learn-meta", meta));
  item.append(vocabSpeakIconButton(row.word));
  return item;
}

function renderVocabLearnSection(section) {
  const box = createElement("section", "vocab-learn-section");
  const head = createElement("div", "vocab-learn-section-head");
  head.append(
    createElement("h3", "vocab-learn-section-title", section.label),
    createElement("span", "vocab-learn-section-count", `${section.items.length} 个`)
  );
  const list = createElement("div", "vocab-learn-word-list");
  for (const row of section.items) list.append(renderVocabLearnWord(row));
  box.append(head, list);
  return box;
}

function renderVocabLearn() {
  const vocab = state.vocab;
  const hint = $("#vocab-learn-hint");
  const selectors = $("#vocab-learn-selectors");
  const pager = $("#vocab-learn-pager");
  if (vocab.subject === "english") {
    if (selectors) selectors.hidden = true;
    if (pager) pager.hidden = true;
    if (hint) hint.textContent = "今日新词按计划分配";
    const empty = $("#vocab-learn-empty");
    const cards = $("#vocab-learn-cards");
    if (!empty || !cards) return;
    const plan = vocab.trainingPlan;
    if (!plan) {
      empty.textContent = "请选择词书";
      empty.hidden = false;
      cards.replaceChildren();
      return;
    }
    if (!plan.totalWords) {
      empty.textContent = "词书暂无单词";
      empty.hidden = false;
      cards.replaceChildren();
      return;
    }
    if (!plan.durationDays) {
      empty.textContent = "请设置计划天数";
      empty.hidden = false;
      cards.replaceChildren();
      return;
    }
    const sections = buildVocabLearnSections(plan.todayNewWords, "english");
    if (!sections.length) {
      empty.textContent =
        plan.remainingNewWords > 0
          ? "今日新词已完成"
          : "新词已完成";
      empty.hidden = false;
      cards.replaceChildren();
      return;
    }
    empty.hidden = true;
    cards.replaceChildren(...sections.map(renderVocabLearnSection));
    return;
  }
  if (selectors) selectors.hidden = false;
  if (pager) pager.hidden = false;
  if (hint) hint.textContent = VOCAB_SUBJECT_HINTS[vocab.subject] || "";
  const { units } = vocabCatalogUnits();
  const unit = units.find((entry) => entry.id === vocab.selection.unitId) || null;
  const lesson =
    unit?.lessons?.find((entry) => entry.id === vocab.selection.lessonId) || null;
  renderVocabLearnSelectors(units, unit, lesson);

  const lessonMode = Boolean(unit && lesson);
  const prevLesson = lessonMode
    ? lessonPageTarget(units, unit.id, lesson.id, "prev")
    : null;
  const nextLesson = lessonMode
    ? lessonPageTarget(units, unit.id, lesson.id, "next")
    : null;
  const prevUnit = unit ? unitPageTarget(units, unit.id, "prev") : null;
  const nextUnit = unit ? unitPageTarget(units, unit.id, "next") : null;
  const prevButton = $("#vocab-learn-prev");
  const nextButton = $("#vocab-learn-next");
  const prevUnitButton = $("#vocab-learn-prev-unit");
  const nextUnitButton = $("#vocab-learn-next-unit");
  if (prevButton) {
    prevButton.hidden = !lessonMode;
    prevButton.disabled = !prevLesson;
  }
  if (nextButton) {
    nextButton.hidden = !lessonMode;
    nextButton.disabled = !nextLesson;
  }
  if (prevUnitButton) prevUnitButton.disabled = !prevUnit;
  if (nextUnitButton) nextUnitButton.disabled = !nextUnit;

  const empty = $("#vocab-learn-empty");
  const cards = $("#vocab-learn-cards");
  if (!empty || !cards) return;
  if (!vocab.catalog) {
    empty.textContent = "正在加载教材目录…";
    empty.hidden = false;
    cards.replaceChildren();
    return;
  }
  const label = VOCAB_SUBJECT_LABELS[vocab.subject] || "";
  if (!units.length) {
    empty.textContent = `尚未导入${label}教材或所选教材没有字词。`;
    empty.hidden = false;
    cards.replaceChildren();
    return;
  }
  if (!unit) {
    empty.textContent = "请先选择单元。";
    empty.hidden = false;
    cards.replaceChildren();
    return;
  }
  if (vocab.learnKey !== learnKeyFor(unit.id, vocab.selection.lessonId)) {
    empty.textContent = lessonMode ? "正在加载本课字词…" : "正在加载本单元字词…";
    empty.hidden = false;
    cards.replaceChildren();
    return;
  }
  const sections = buildVocabLearnSections(vocab.learnRows, vocab.subject);
  if (!sections.length) {
    empty.textContent = lessonMode ? "这一课还没有字词。" : "这个单元还没有字词。";
    empty.hidden = false;
    cards.replaceChildren();
    return;
  }
  empty.hidden = true;
  cards.replaceChildren(...sections.map(renderVocabLearnSection));
}

function renderVocabTrainingCamp() {
  const vocab = state.vocab;
  const controls = $("#vocab-training-controls");
  if (!controls) return;
  const english = vocab.subject === "english";
  controls.hidden = !english;
  if (!english) return;

  const select = $("#vocab-training-book");
  const summary = $("#vocab-training-summary");
  const edit = $("#vocab-training-plan-edit");
  const start = $("#vocab-training-start");
  const review = $("#vocab-training-review");
  const books = vocab.trainingBooks?.textbooks || [];
  const selectedId =
    vocab.settings?.textbooks?.english ??
    vocab.trainingBooks?.currentTextbookId ??
    null;
  select.replaceChildren();
  if (!books.length) {
    const option = createElement("option", "", "尚无可用英语词书");
    option.value = "";
    select.append(option);
  } else {
    for (const book of books) {
      const option = createElement(
        "option",
        "",
        `${book.kind === "wordbook" ? "词书" : "教材"} · ${book.name}`
      );
      option.value = String(book.id);
      select.append(option);
    }
    if (selectedId) select.value = String(selectedId);
  }
  select.disabled = books.length === 0;

  const plan = vocab.trainingPlan;
  if (!books.length) {
    summary.textContent = "请先创建词书";
  } else if (!plan) {
    summary.textContent = "正在计算计划…";
  } else if (plan.totalWords === 0) {
    summary.textContent = "词书暂无单词";
  } else if (!plan.durationDays) {
    summary.textContent = "请设置计划天数";
  } else if (plan.remainingNewWords === 0) {
    summary.textContent = "新词已完成";
  } else {
    summary.textContent = `今日新词 ${plan.todayNewCount}`;
  }
  edit.textContent = plan?.durationDays ? "调整计划" : "设置计划";
  edit.disabled = books.length === 0 || !plan || plan.totalWords === 0;
  start.disabled =
    !plan?.durationDays || plan.todayNewCount === 0;
  review.disabled = !plan || plan.todayReviewCount === 0;
}

function renderVocabTrainingPlanEstimate(plan) {
  const days = Number($("#vocab-training-days")?.value);
  const recommendation = $("#vocab-training-plan-recommendation");
  if (!recommendation || !plan) return;
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 3650 ||
    plan.remainingNewWords <= 0
  ) {
    recommendation.textContent = "请输入有效天数";
    return;
  }
  recommendation.textContent = `每日约 ${Math.ceil(
    plan.remainingNewWords / days
  )} 个新词`;
}

function openVocabTrainingPlanDialog(plan = state.vocab.trainingPlan) {
  if (!plan) return;
  if (!plan.totalWords) {
    showToast("词书暂无单词", true);
    return;
  }
  const dialog = $("#vocab-training-plan-dialog");
  const days = $("#vocab-training-days");
  const recommendation = $("#vocab-training-plan-recommendation");
  if (!dialog || !days || !recommendation) return;
  days.value = String(
    plan.remainingNewWords > 0 && plan.daysRemaining
      ? plan.daysRemaining
      : plan.recommendedDays
  );
  renderVocabTrainingPlanEstimate(plan);
  if (!dialog.open) dialog.showModal();
}

async function switchVocabTrainingBook(textbookId) {
  try {
    const settings = await api("/api/vocab/settings", {
      method: "PUT",
      body: JSON.stringify({ englishTextbookId: textbookId })
    });
    state.vocab.settings = settings;
    await Promise.all([loadVocabTextbookOptions(), loadVocab()]);
    openVocabTrainingPlanDialog();
  } catch (error) {
    renderVocabTrainingCamp();
    showToast(error.message, true);
  }
}

async function saveVocabTrainingPlan(event) {
  event.preventDefault();
  const textbookId = Number($("#vocab-training-book").value);
  try {
    const plan = await api("/api/vocab/training-plan", {
      method: "PUT",
      body: JSON.stringify({
        textbookId,
        durationDays: Number($("#vocab-training-days").value)
      })
    });
    state.vocab.trainingPlan = plan;
    $("#vocab-training-plan-dialog").close();
    renderVocabModule();
  } catch (error) {
    showToast(error.message, true);
  }
}

async function loadVocabLearnData() {
  const vocab = state.vocab;
  const subject = vocab.subject;
  const { unitId, lessonId } = vocab.selection;
  if (!unitId) {
    vocab.learnRows = [];
    vocab.learnKey = "";
    renderVocabLearn();
    return;
  }
  const key = learnKeyFor(unitId, lessonId);
  if (vocab.learnKey === key) {
    renderVocabLearn();
    return;
  }
  const scope = lessonId ? `lessonId=${lessonId}` : `unitId=${unitId}`;
  vocab.learnRows = [];
  vocab.learnKey = "";
  renderVocabLearn();
  try {
    const data = await api(
      `/api/vocab/occurrences?subject=${subject}&${scope}`
    );
    if (
      subject !== state.vocab.subject ||
      key !== learnKeyFor(state.vocab.selection.unitId, state.vocab.selection.lessonId)
    ) {
      return;
    }
    vocab.learnRows = data.items;
    vocab.learnKey = key;
    renderVocabLearn();
  } catch (error) {
    if (
      subject === state.vocab.subject &&
      key === learnKeyFor(state.vocab.selection.unitId, state.vocab.selection.lessonId)
    ) {
      const empty = $("#vocab-learn-empty");
      if (empty) {
        empty.textContent = "字词加载失败，请稍后重试。";
        empty.hidden = false;
      }
      showToast(error.message, true);
    }
  }
}

function showVocabLearnBanner(unit) {
  const banner = $("#vocab-learn-banner");
  if (!banner || !unit) return;
  window.clearTimeout(state.vocab.learnBannerTimer);
  banner.textContent = `已进入第 ${unit.order ?? "?"} 单元 · ${unit.name}`;
  banner.hidden = false;
  state.vocab.learnBannerTimer = window.setTimeout(() => {
    banner.hidden = true;
    state.vocab.learnBannerTimer = null;
  }, 3000);
}

function vocabSelectionChanged() {
  renderVocabModule();
  loadVocabLearnData().catch((error) => showToast(error.message, true));
}

function moveVocabLearnLesson(direction) {
  const vocab = state.vocab;
  const { units } = vocabCatalogUnits();
  const target = lessonPageTarget(
    units,
    vocab.selection.unitId,
    vocab.selection.lessonId,
    direction
  );
  if (!target) return;
  applyVocabSelection({ unitId: target.unitId, lessonId: target.lessonId });
  renderVocabModule();
  if (target.crossedUnit) showVocabLearnBanner(target.unit);
  loadVocabLearnData().catch((error) => showToast(error.message, true));
}

function moveVocabLearnUnit(direction) {
  const vocab = state.vocab;
  const { units } = vocabCatalogUnits();
  const lessonMode = Boolean(vocab.selection.lessonId);
  const target = unitPageTarget(
    units,
    vocab.selection.unitId,
    direction,
    { firstLesson: lessonMode }
  );
  if (!target) return;
  applyVocabSelection({ unitId: target.unitId, lessonId: target.lessonId });
  renderVocabModule();
  loadVocabLearnData().catch((error) => showToast(error.message, true));
}

function setVocabModuleTab(tab) {
  if (tab !== "learn" && tab !== "review") return;
  const vocab = state.vocab;
  if (vocab.dictationPhase !== "idle") return;
  vocab.moduleTab = tab;
  renderVocabModule();
  if (tab === "review") {
    loadVocabReviews().catch((error) => showToast(error.message, true));
  } else {
    loadVocabLearnData().catch((error) => showToast(error.message, true));
  }
}

function setVocabReviewStatus(status) {
  if (status !== "active" && status !== "mastered") return;
  if (state.vocab.reviewStatus === status) return;
  state.vocab.reviewStatus = status;
  renderVocabReview();
}

function renderVocabReviewWord(item) {
  const card = createElement("article", "vocab-word");
  const main = createElement("div", "vocab-word-main");
  const head = createElement("div", "vocab-word-head");
  head.append(createElement("strong", "vocab-word-term", item.term || "（未命名词条）"));
  if (item.listType) head.append(createElement("span", "tag", item.listType));
  main.append(head);
  const meta = [item.pinyin, item.phonetic, item.meaning]
    .filter(Boolean)
    .join(" · ");
  if (meta) main.append(createElement("span", "vocab-word-meta", meta));
  const actions = createElement("div", "vocab-word-actions");
  actions.append(vocabWordSpeakButton(item.term));
  card.append(main, actions);
  return card;
}

function renderVocabReviewSection(section, className) {
  const box = createElement("div", className);
  box.append(createElement("h5", "vocab-review-section-title", section.label));
  const list = createElement("div", "vocab-review-list");
  for (const item of section.items) list.append(renderVocabReviewWord(item));
  box.append(list);
  return box;
}

function renderVocabReviewGroup(group) {
  const box = createElement("section", "vocab-review-group");
  box.append(createElement("h3", "vocab-review-unit-title", group.unitName));
  for (const lesson of group.lessons) {
    const lessonBox = createElement("div", "vocab-review-lesson");
    lessonBox.append(createElement("h4", "vocab-review-lesson-title", lesson.lessonName));
    for (const section of lesson.sections) {
      lessonBox.append(renderVocabReviewSection(section, "vocab-review-section"));
    }
    if (lesson.others.length) {
      lessonBox.append(
        renderVocabReviewSection(
          { label: "其他", items: lesson.others },
          "vocab-review-section"
        )
      );
    }
    box.append(lessonBox);
  }
  return box;
}

function renderVocabReview() {
  const vocab = state.vocab;
  const status = vocab.reviewStatus;
  const items = vocab.reviewByStatus[status];
  $$("[data-vocab-review-status]").forEach((button) => {
    const active = button.dataset.vocabReviewStatus === status;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const activeCount = $("#vocab-review-active-count");
  if (activeCount) {
    activeCount.textContent = String(vocab.reviewByStatus.active?.length ?? 0);
  }
  const masteredCount = $("#vocab-review-mastered-count");
  if (masteredCount) {
    masteredCount.textContent = String(vocab.reviewByStatus.mastered?.length ?? 0);
  }
  const note = $("#vocab-review-note");
  if (note) {
    if (!vocab.catalog) {
      note.textContent = "正在加载…";
    } else if (vocab.reviewLoading || items === null) {
      note.textContent = "正在加载…";
    } else if (!items.length) {
      note.textContent =
        status === "active"
          ? "今天没有到期内容"
          : "暂无已掌握内容";
    } else {
      note.textContent = `${
        status === "active" ? "待复习" : "已掌握"
      } ${items.length} 个`;
    }
  }
  const start = $("#vocab-review-start");
  if (start) {
    start.disabled =
      vocab.reviewLoading || !items?.length || vocab.submitting;
  }
  const groups = $("#vocab-review-groups");
  if (!groups) return;
  groups.replaceChildren();
  if (!items?.length) return;
  for (const group of buildVocabReviewGroups(items, vocab.subject)) {
    groups.append(renderVocabReviewGroup(group));
  }
}

async function loadVocabReviews() {
  const vocab = state.vocab;
  const subject = vocab.subject;
  const requestId = ++vocab.reviewRequest;
  vocab.reviewLoading = true;
  renderVocabReview();
  try {
    const [active, mastered] = await Promise.all([
      api(
        `/api/vocab/items?subject=${subject}&status=active&scope=textbook&due=true`
      ),
      api(`/api/vocab/items?subject=${subject}&status=mastered&scope=textbook`)
    ]);
    if (requestId !== vocab.reviewRequest || subject !== state.vocab.subject) {
      return;
    }
    vocab.reviewByStatus = { active: active.items, mastered: mastered.items };
  } catch (error) {
    if (requestId === vocab.reviewRequest) showToast(error.message, true);
  } finally {
    if (requestId === vocab.reviewRequest) {
      vocab.reviewLoading = false;
      renderVocabReview();
    }
  }
}

function startVocabReviewDictation() {
  const vocab = state.vocab;
  if (!vocab.reviewByStatus[vocab.reviewStatus]?.length) {
    showToast("暂无可复习内容", true);
    return;
  }
  startVocabDictation("review").catch((error) => showToast(error.message, true));
}

async function loadVocabModule(subject) {
  const vocab = state.vocab;
  if (!VOCAB_SUBJECT_LABELS[subject]) return;
  if (subject !== vocab.subject) {
    const switched = await setVocabSubject(subject);
    if (!switched) return;
  } else if (subject === "english" || !vocab.catalog) {
    await loadVocab();
  }
  renderVocabModule();
  if (vocab.moduleTab === "review") await loadVocabReviews();
  else if (subject === "chinese") await loadVocabLearnData();
}

const VOCAB_LIBRARY_BOOK_KEY = "vocab-library:textbook";
const VOCAB_LIBRARY_LABELS = Object.freeze({
  chinese: {
    kicker: "语文字词",
    title: "按教材查看字词",
    subjectLabel: "语文",
    termLabel: "字词",
    pasteHint: "每行：词 拼音 释义",
    placeholder: "春风 chūn fēng 春天的风\n词语 cí yǔ 词和短语",
    empty: "尚未导入语文教材。"
  },
  english: {
    kicker: "英语单词",
    title: "选择词书",
    subjectLabel: "英语",
    termLabel: "单词",
    pasteHint: "表头：单词、音标、释义",
    placeholder:
      "| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |\n| --- | --- | --- | --- | --- | --- |\n| apple | ˈæpəl | 苹果 | I eat an apple. | 我吃一个苹果。 | n. |",
    empty: "暂无词书"
  }
});

function vocabLibraryBookKey(subject) {
  return `${VOCAB_LIBRARY_BOOK_KEY}:${subject}`;
}

function readVocabLibraryBook(subject, textbooks) {
  try {
    const stored = Number(window.localStorage.getItem(vocabLibraryBookKey(subject)));
    if (textbooks.some((book) => book.id === stored)) return stored;
    const legacy = Number(window.localStorage.getItem(VOCAB_LIBRARY_BOOK_KEY));
    if (textbooks.some((book) => book.id === legacy)) return legacy;
  } catch (error) {
    return null;
  }
  return null;
}

function writeVocabLibraryBook(subject, textbookId) {
  if (!subject) return;
  try {
    if (textbookId) {
      window.localStorage.setItem(vocabLibraryBookKey(subject), String(textbookId));
    } else {
      window.localStorage.removeItem(vocabLibraryBookKey(subject));
    }
  } catch (error) {
    // localStorage 可能被禁用，忽略即可
  }
}

function vocabLibrarySelectedBook() {
  const lib = state.vocab.library;
  return lib.textbooks.find((book) => book.id === lib.textbookId) || null;
}

function vocabLibraryIsWordbook() {
  return vocabLibrarySelectedBook()?.kind === "wordbook";
}

function renderVocabLibraryHeading(subject) {
  const config = VOCAB_LIBRARY_LABELS[subject];
  if (!config) return;
  const english = subject === "english";
  const kicker = $("#vocab-library-kicker");
  if (kicker) kicker.textContent = config.kicker;
  const title = $("#vocab-library-title");
  if (title) title.textContent = config.title;
  const hint = $("#vocab-paste-hint");
  if (hint) hint.textContent = config.pasteHint;
  const pasteLabel = $("#vocab-paste-label");
  if (pasteLabel) pasteLabel.textContent = english ? "导入单词" : "导入词条";
  const textarea = $("#vocab-paste-text");
  if (textarea) textarea.placeholder = config.placeholder;
  const empty = $("#vocab-empty");
  if (empty) empty.textContent = config.empty;
  const bookLabel = $("#vocab-library-book-label");
  if (bookLabel) bookLabel.textContent = english ? "当前词书" : "教材";
  const wordbookCreate = $("#vocab-wordbook-create");
  if (wordbookCreate) wordbookCreate.hidden = !english;
  const fileField = $("#vocab-import-file")?.closest(".vocab-import-file");
  if (fileField) fileField.hidden = !english;
  const submit = $("#vocab-paste-submit");
  if (submit) submit.textContent = english ? "导入表格" : "导入词条";
}

function renderVocabLibraryBookSelect() {
  const lib = state.vocab.library;
  const select = $("#vocab-library-textbook-select");
  if (!select) return;
  select.replaceChildren();
  const books = lib.textbooks.filter(
    (book) => !lib.subject || book.subject === lib.subject
  );
  for (const group of [
    { kind: "textbook", label: "教材" },
    { kind: "wordbook", label: "独立词书" }
  ]) {
    const groupBooks = books.filter(
      (book) => (book.kind || "textbook") === group.kind
    );
    if (!groupBooks.length) continue;
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.label;
    for (const book of groupBooks) {
      const option = createElement("option", "", book.name);
      option.value = String(book.id);
      option.title = book.name;
      optgroup.append(option);
    }
    select.append(optgroup);
  }
  select.disabled = books.length === 0;
  if (lib.textbookId) select.value = String(lib.textbookId);
}

function renderVocabLibraryPasteUnits() {
  const lib = state.vocab.library;
  const select = $("#vocab-paste-unit");
  if (!select) return;
  const isWordbook = vocabLibraryIsWordbook();
  const field = $("#vocab-paste-unit-field");
  if (field) field.hidden = isWordbook;
  const target = select.closest(".vocab-paste-target");
  if (target) target.classList.toggle("is-wordbook", isWordbook);
  if (isWordbook) {
    select.replaceChildren();
    select.disabled = true;
    lib.pasteUnitId = null;
    return;
  }
  const units = [];
  const seen = new Set();
  for (const unit of lib.units || []) {
    if (!unit.id || seen.has(unit.id)) continue;
    seen.add(unit.id);
    units.push({ id: unit.id, name: unit.name || `单元 ${unit.id}` });
  }
  if (!units.length) {
    for (const row of lib.occurrences) {
      if (!row.unitId || seen.has(row.unitId)) continue;
      seen.add(row.unitId);
      units.push({ id: row.unitId, name: row.unitName || `单元 ${row.unitId}` });
    }
  }
  select.replaceChildren(
    ...units.map((unit) => {
      const option = createElement("option", "", unit.name);
      option.value = String(unit.id);
      return option;
    })
  );
  select.disabled = units.length === 0;
  const current = units.find((unit) => unit.id === lib.pasteUnitId) || units[0];
  lib.pasteUnitId = current ? current.id : null;
  if (current) select.value = String(current.id);
}

function renderVocabLibraryPagination() {
  const lib = state.vocab.library;
  const pages = Math.max(1, Math.ceil((lib.total || 0) / lib.pageSize));
  const status = $("#vocab-page-status");
  if (status) {
    status.textContent = lib.textbookId
      ? `第 ${lib.page} / ${pages} 页 · 共 ${lib.total} 条`
      : "第 1 / 1 页";
  }
  const prev = $("#vocab-page-prev");
  if (prev) prev.disabled = !lib.textbookId || lib.page <= 1;
  const next = $("#vocab-page-next");
  if (next) next.disabled = !lib.textbookId || lib.page >= pages;
}

function renderVocabOccurrences() {
  const lib = state.vocab.library;
  const rows = lib.occurrences;
  const count = $("#vocab-library-count");
  if (count) count.textContent = `${lib.total || rows.length} 条`;
  renderVocabLibraryPagination();
  const empty = $("#vocab-empty");
  if (empty) empty.hidden = !lib.loaded || lib.textbooks.length > 0;
  const list = $("#vocab-word-list");
  list.replaceChildren();
  if (!rows.length) {
    const config = VOCAB_LIBRARY_LABELS[lib.subject] || {};
    const message = !lib.loaded
      ? "正在加载教材目录…"
      : lib.textbooks.length
        ? `还没有${config.termLabel || "词条"}，可在下方录入。`
        : config.empty || "尚未导入教材。";
    list.append(createElement("p", "vocab-note", message));
    return;
  }
  for (const occurrence of rows) {
    const item = occurrence.itemId
      ? lib.itemsById.get(occurrence.itemId)
      : null;
    const row = createElement("article", "vocab-word");
    const main = createElement("div", "vocab-word-main");
    const head = createElement("div", "vocab-word-head");
    head.append(createElement("strong", "vocab-word-term", occurrence.word));
    if (occurrence.listType) {
      head.append(createElement("span", "tag", occurrence.listType));
    }
    main.append(head);
    const meta = [
      ...(vocabLibraryIsWordbook()
        ? []
        : [occurrence.unitName, occurrence.lessonName]),
      occurrence.pinyin,
      occurrence.phonetic,
      occurrence.meaning,
      occurrence.pos
    ]
      .filter(Boolean)
      .join(" · ");
    if (meta) main.append(createElement("span", "vocab-word-meta", meta));
    if (occurrence.exampleEn) {
      main.append(
        createElement("span", "vocab-word-example", occurrence.exampleEn)
      );
    }
    if (occurrence.exampleZh) {
      main.append(
        createElement("span", "vocab-word-example", occurrence.exampleZh)
      );
    }
    const actions = createElement("div", "vocab-word-actions");
    if (item) {
      const status = createElement("select", "vocab-status-select");
      status.dataset.vocabStatus = String(item.id);
      status.dataset.currentStatus = item.status;
      status.setAttribute("aria-label", `${occurrence.word}的学习状态`);
      for (const [value, label] of [
        ["active", "未掌握"],
        ["unknown", "未知（待确认）"],
        ["mastered", "掌握"]
      ]) {
        const option = createElement("option", "", label);
        option.value = value;
        status.append(option);
      }
      status.value = item.status;
      actions.append(status);
    }
    const edit = createElement("button", "small-action", "修改");
    edit.type = "button";
    edit.dataset.vocabEdit = String(occurrence.occurrenceId);
    const remove = createElement("button", "small-action", "删除");
    remove.type = "button";
    remove.dataset.vocabOccurrenceDelete = String(occurrence.occurrenceId);
    actions.append(edit, remove);
    row.append(main, actions);
    list.append(row);
  }
}

async function loadVocabLibrary() {
  const lib = state.vocab.library;
  const subject = VOCAB_LIBRARY_LABELS[lib.subject] ? lib.subject : "chinese";
  const requestId = ++lib.request;
  const catalog = await api(`/api/vocab/textbooks?subject=${subject}`);
  if (requestId !== lib.request) return;
  lib.subject = subject;
  lib.textbooks = (catalog.textbooks || []).map((book) => ({
    ...book,
    kind: book.kind || "textbook",
    subject
  }));
  lib.page = 1;
  lib.query = "";
  const search = $("#vocab-library-search-input");
  if (search) search.value = "";
  const stored = readVocabLibraryBook(subject, lib.textbooks);
  const book =
    lib.textbooks.find((entry) => entry.id === stored) ||
    lib.textbooks.find((entry) => entry.id === catalog.currentTextbookId) ||
    lib.textbooks[0] ||
    null;
  lib.textbookId = book ? book.id : null;
  lib.pasteUnitId = null;
  lib.total = 0;
  lib.units = [];
  lib.loaded = true;
  writeVocabLibraryBook(subject, lib.textbookId);
  renderVocabLibraryHeading(subject);
  renderVocabLibraryBookSelect();
  await loadVocabLibraryData();
}

async function loadVocabLibraryData() {
  const lib = state.vocab.library;
  const requestId = ++lib.dataRequest;
  const { textbookId, subject, page, pageSize, query } = lib;
  if (!textbookId || !subject) {
    lib.occurrences = [];
    lib.itemsById = new Map();
    lib.total = 0;
    lib.units = [];
    lib.page = 1;
    renderVocabLibraryPasteUnits();
    renderVocabOccurrences();
    return;
  }
  const params = new URLSearchParams({
    textbookId: String(textbookId),
    page: String(page),
    pageSize: String(pageSize)
  });
  if (query) params.set("query", query);
  const [occurrences, items] = await Promise.all([
    api(`/api/vocab/occurrences?${params.toString()}`),
    api(`/api/vocab/items?subject=${subject}`)
  ]);
  if (requestId !== lib.dataRequest || lib.textbookId !== textbookId) return;
  lib.occurrences = occurrences.items;
  lib.total = Number(occurrences.total ?? occurrences.items.length);
  lib.page = Number(occurrences.page ?? page);
  lib.pageSize = Number(occurrences.pageSize ?? pageSize);
  lib.units = occurrences.units || [];
  lib.itemsById = new Map(items.items.map((item) => [item.id, item]));
  renderVocabLibraryPasteUnits();
  renderVocabOccurrences();
}

async function loadVocab() {
  const vocab = state.vocab;
  const requestId = ++vocab.request;
  const subject = vocab.subject;
  const [chineseToday, englishToday, items, settings, catalog, trainingBooks] = await Promise.all([
    api("/api/vocab/review/today?subject=chinese"),
    api("/api/vocab/review/today?subject=english"),
    api(`/api/vocab/items?subject=${subject}`),
    api("/api/vocab/settings"),
    api(`/api/vocab/catalog?subject=${subject}`),
    api("/api/vocab/textbooks?subject=english")
  ]);
  if (requestId !== vocab.request || subject !== vocab.subject) return;
  const trainingBookId =
    settings.textbooks.english || trainingBooks.currentTextbookId;
  const trainingPlan =
    subject === "english" && trainingBookId
      ? await api(`/api/vocab/training-plan?textbookId=${trainingBookId}`)
      : null;
  if (requestId !== vocab.request || subject !== vocab.subject) return;
  vocab.todayBySubject = { chinese: chineseToday, english: englishToday };
  vocab.today = vocab.todayBySubject[subject] || null;
  vocab.itemsById = new Map(items.items.map((item) => [item.id, item]));
  vocab.settings = settings;
  vocab.catalog = catalog;
  vocab.trainingBooks = trainingBooks;
  vocab.trainingPlan = trainingPlan;
  const units = catalog.textbooks?.[0]?.units || [];
  vocab.selection = normalizeVocabSelection(
    readVocabModuleSelection(window.localStorage, subject),
    units
  );
  writeVocabModuleSelection(window.localStorage, subject, vocab.selection);
  renderVocabModule();
  renderVocabSettings();
  renderSettings();
  if (subject === "chinese") await loadVocabLearnData();
}

function renderVocabSettings() {
  const settings = state.vocab.settings;
  const limit = $("#vocab-settings-limit");
  const mode = $("#vocab-settings-mode");
  if (limit && settings && document.activeElement !== limit) {
    limit.value = String(settings.dailyLimit);
  }
  if (mode && settings && document.activeElement !== mode) {
    mode.value = settings.englishMode;
  }
  renderVocabChineseTraining();
}

function renderVocabLibraryCards() {
  const entries = [
    ["chinese", "settings-vocab-chinese-status"],
    ["english", "settings-vocab-english-status"]
  ];
  for (const [subject, id] of entries) {
    const label = $(`#${id}`);
    if (!label) continue;
    const options = state.vocab.textbookOptions?.[subject];
    if (!options) {
      label.textContent = "加载中…";
      continue;
    }
    const current = (options.textbooks || []).find(
      (book) => book.id === options.currentTextbookId
    );
    label.textContent = current
      ? `${current.kind === "wordbook" ? "词书" : "教材"}：${current.name}${
          options.isDefault ? "（自动）" : ""
        }`
      : "暂无教材";
  }
}

async function loadVocabTextbookOptions() {
  const [chinese, english] = await Promise.all([
    api("/api/vocab/textbooks?subject=chinese"),
    api("/api/vocab/textbooks?subject=english")
  ]);
  state.vocab.textbookOptions = { chinese, english };
  renderSettings();
}

async function applyVocabTextbook(subject, textbookId) {
  try {
    const settings = await api("/api/vocab/settings", {
      method: "PUT",
      body: JSON.stringify(
        subject === "chinese"
          ? { chineseTextbookId: textbookId }
          : { englishTextbookId: textbookId }
      )
    });
    state.vocab.settings = settings;
    renderVocabSettings();
    await loadVocabTextbookOptions();
    if (subject === "chinese") {
      await loadVocabChineseTrainingPlan();
    }
    showToast(textbookId ? "已切换字词教材" : "已恢复自动教材");
    if (state.vocab.catalog) {
      state.vocab.learnKey = "";
      await loadVocab();
    }
  } catch (error) {
    showToast(error.message, true);
  }
}

async function setVocabSubject(subject) {
  if (!VOCAB_SUBJECT_LABELS[subject]) return false;
  if (subject === state.vocab.subject) return true;
  if (state.vocab.submitting) {
    showToast("正在提交听写结果，请稍候。", true);
    return false;
  }
  const vocab = state.vocab;
  cancelVocabSpeech();
  vocab.subject = subject;
  vocab.catalog = null;
  vocab.trainingBooks = null;
  vocab.trainingPlan = null;
  vocab.selection = { unitId: null, lessonId: null };
  vocab.itemsById = new Map();
  vocab.today = null;
  vocab.learnRows = [];
  vocab.learnKey = "";
  vocab.moduleTab = "learn";
  vocab.reviewStatus = "active";
  vocab.reviewByStatus = { active: null, mastered: null };
  vocab.reviewRequest += 1;
  vocab.reviewLoading = false;
  vocab.dictation = null;
  vocab.dictationPhase = "idle";
  vocab.gradingIndex = 0;
  vocab.grading = [];
  vocab.result = null;
  vocab.submitting = false;
  renderVocabModule();
  try {
    await loadVocab();
    return true;
  } catch (error) {
    showToast(error.message, true);
    return false;
  }
}

const vocabEditConfig = {
  chinese: { pinyinLabel: "拼音", listTypes: ["会认", "会写", "词语"] },
  english: { pinyinLabel: "音标", listTypes: ["单词", "短语"] }
};

function openVocabEditDialog(occurrence) {
  const subject = state.vocab.library.subject;
  const config = vocabEditConfig[subject];
  const kicker = $("#vocab-edit-kicker");
  if (kicker) {
    kicker.textContent = VOCAB_LIBRARY_LABELS[subject]?.kicker || "字词库";
  }
  const dialog = $("#vocab-edit-dialog");
  if (!config || !dialog) return;
  state.vocab.editOccurrenceId = occurrence.occurrenceId;
  $("#vocab-edit-word").value = occurrence.word || "";
  $("#vocab-edit-pinyin-label").textContent = config.pinyinLabel;
  $("#vocab-edit-pinyin").value =
    (subject === "chinese" ? occurrence.pinyin : occurrence.phonetic) || "";
  $("#vocab-edit-meaning").value = occurrence.meaning || "";
  const promoteWrap = $("#vocab-edit-promote-wrap");
  if (promoteWrap) promoteWrap.hidden = subject !== "english";
  const promote = $("#vocab-edit-promote");
  if (promote) promote.checked = false;
  const mainMeaning = $("#vocab-edit-main-meaning");
  if (mainMeaning) {
    mainMeaning.textContent = occurrence.mainMeaning || "（空）";
  }
  const select = $("#vocab-edit-list-type");
  select.replaceChildren(
    ...config.listTypes.map((type) => {
      const option = document.createElement("option");
      option.value = type;
      option.textContent = type;
      return option;
    })
  );
  select.value = config.listTypes.includes(occurrence.listType)
    ? occurrence.listType
    : config.listTypes[0];
  if (!dialog.open) dialog.showModal();
}

async function submitVocabEdit() {
  const occurrenceId = state.vocab.editOccurrenceId;
  if (!occurrenceId) return;
  if (!window.confirm("确认保存修改？")) return;
  const subject = state.vocab.library.subject;
  const body = {
    subject,
    word: $("#vocab-edit-word").value.trim(),
    meaning: $("#vocab-edit-meaning").value.trim(),
    listType: $("#vocab-edit-list-type").value
  };
  const pinyin = $("#vocab-edit-pinyin").value.trim();
  if (subject === "chinese") {
    body.pinyin = pinyin;
  } else {
    body.phonetic = pinyin;
    if ($("#vocab-edit-promote")?.checked) body.promoteMainMeaning = true;
  }
  try {
    await api(`/api/vocab/occurrences/${occurrenceId}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    });
    $("#vocab-edit-dialog").close();
    showToast("已保存修改");
    await loadVocabLibraryData();
  } catch (error) {
    showToast(error.message, true);
  }
}

function vocabAnswerFor(item) {
  const vocab = state.vocab;
  const subject = vocab.subject;
  let word = "";
  let pinyin = "";
  let phonetic = "";
  let meaning = "";
  const entry = item.itemId ? vocab.itemsById.get(item.itemId) : null;
  if (entry) {
    word = entry.term || "";
    pinyin = entry.pinyin || entry.occurrencePinyin || "";
    phonetic = entry.phonetic || "";
    meaning = entry.meaning || "";
  }
  if (!word) {
    const occurrence = state.vocab.library.occurrences.find(
      (row) => row.occurrenceId === item.occurrenceId
    );
    if (occurrence) {
      word = occurrence.word || "";
      pinyin = occurrence.pinyin || "";
      phonetic = occurrence.phonetic || "";
      meaning = occurrence.meaning || "";
    }
  }
  if (!word && typeof item.answer === "string") word = item.answer;
  if (!word) word = item.prompt || "";
  const detail = typeof item.detail === "string" ? item.detail : "";
  if (!pinyin && subject === "chinese") pinyin = detail;
  if (!phonetic && subject === "english") phonetic = detail;
  if (!meaning && typeof item.meaning === "string") meaning = item.meaning;
  return { word, pinyin, phonetic, meaning };
}

function vocabDictationModeLabel(dictation) {
  if (!dictation) return "未开始";
  if (dictation.mode === "pinyin_to_hanzi") return "语文 · 看拼音写词";
  if (dictation.mode === "zh_to_en") return "英语 · 中→英";
  if (dictation.mode === "en_to_zh") return "英语 · 英→中";
  return dictation.mode;
}

function renderVocabDictationPanel() {
  const vocab = state.vocab;
  const phase = vocab.dictationPhase;
  const run = $("#vocab-dictation-run");
  if (run) run.hidden = phase !== "run";
  const grading = $("#vocab-grading");
  if (grading) grading.hidden = phase !== "grading";
  const result = $("#vocab-dictation-result");
  if (result) result.hidden = phase !== "result";
  const mode = $("#vocab-dictation-mode");
  if (mode) {
    if (phase === "idle") mode.textContent = "未开始";
    else if (phase === "result") mode.textContent = "已完成";
    else mode.textContent = vocabDictationModeLabel(vocab.dictation);
  }
  const note = $("#vocab-grading-note");
  if (note) {
    note.textContent = "逐词勾选 ✓ 或 ✗";
  }
  if (phase === "run") renderVocabPrompt();
  if (phase === "grading") renderVocabGrading();
  if (phase === "result") renderVocabResult();
}

function renderVocabPrompt() {
  const vocab = state.vocab;
  const items = vocab.dictation?.items || [];
  const item = items[vocab.gradingIndex];
  $("#vocab-dictation-progress").textContent = items.length
    ? `第 ${vocab.gradingIndex + 1} / ${items.length} 个`
    : "";
  const run = $("#vocab-dictation-run");
  if (run) run.dataset.mode = vocab.dictation?.mode || "";
  const bar = $("#vocab-dictation-progressbar");
  if (bar) {
    bar.style.width = items.length
      ? `${((vocab.gradingIndex + 1) / items.length) * 100}%`
      : "0%";
  }
  $("#vocab-dictation-prompt").textContent = item?.prompt || "";
  const hint = VOCAB_PROMPT_HINTS[vocab.dictation?.mode] || "";
  const answer = vocab.grading[vocab.gradingIndex];
  $("#vocab-dictation-sub").textContent = vocabSpeakReadyFor(answer?.word)
    ? `${hint} 进入每个词会自动朗读，可点「重播朗读」。`
    : `${hint} 当前没有可用语音，可手动翻页对照答案。`;
  $("#vocab-dictation-prev").disabled = vocab.gradingIndex <= 0;
  $("#vocab-dictation-next").disabled =
    vocab.gradingIndex >= items.length - 1;
  $("#vocab-dictation-speak").dataset.available = String(Boolean(item));
  syncVocabSpeakButtons();
}

function speakCurrentVocabAnswer() {
  const entry = state.vocab.grading[state.vocab.gradingIndex];
  if (entry?.word) speakVocabText(entry.word);
}

function renderVocabGrading() {
  const vocab = state.vocab;
  const list = $("#vocab-grading-list");
  list.replaceChildren();
  vocab.grading.forEach((entry, index) => {
    const row = createElement("article", "vocab-grade-row");
    const main = createElement("div", "vocab-grade-main");
    const head = createElement("div", "vocab-word-head");
    head.append(
      createElement("strong", "vocab-grade-word", entry.word || "（未命名词条）")
    );
    if (entry.listType) {
      head.append(createElement("span", "tag", entry.listType));
    }
    if (!entry.itemId && vocab.dictation?.source !== "review") {
      head.append(createElement("span", "tag", "未入册"));
    }
    main.append(head);
    const meta = [entry.pinyin, entry.phonetic, entry.meaning]
      .filter(Boolean)
      .join(" · ");
    if (meta) main.append(createElement("span", "vocab-grade-meta", meta));

    const actions = createElement("div", "vocab-grade-actions");
    const correct = createElement(
      "button",
      `small-action vocab-grade-mark${entry.correct === true ? " is-correct" : ""}`,
      "✓ 对"
    );
    correct.type = "button";
    correct.dataset.gradeIndex = String(index);
    correct.dataset.gradeResult = "correct";
    correct.disabled = vocab.submitting;
    const wrong = createElement(
      "button",
      `small-action vocab-grade-mark${entry.correct === false ? " is-wrong" : ""}`,
      "✗ 错"
    );
    wrong.type = "button";
    wrong.dataset.gradeIndex = String(index);
    wrong.dataset.gradeResult = "incorrect";
    wrong.disabled = vocab.submitting;
    actions.append(correct, wrong);
    row.append(main, actions);
    list.append(row);
  });
  $("#vocab-grade-all-correct").disabled = vocab.submitting;
  const submit = $("#vocab-grade-submit");
  submit.disabled = vocab.submitting;
  submit.textContent = vocab.submitting ? "提交中…" : "提交结果";
}

function renderVocabResult() {
  const result = state.vocab.result;
  const box = $("#vocab-dictation-result");
  box.replaceChildren();
  if (!result) return;
  box.append(createElement("h3", "vocab-result-title", "本次听写结果"));
  box.append(
    createElement(
      "p",
      "vocab-note",
      result.submitted
        ? `共 ${result.total} 个词，提交 ${result.submitted} 个：✓ ${result.correctCount}，✗ ${result.incorrectCount}。`
        : `共 ${result.total} 个词，本次没有提交复习记录。`
    )
  );
  if (result.skippedCount > 0) {
    box.append(
      createElement(
        "p",
        "vocab-note",
        `未勾选的 ${result.skippedCount} 个词没有提交。`
      )
    );
  }
  if (result.unrecordedCount > 0) {
    box.append(
      createElement(
        "p",
        "vocab-note",
        `另有 ${result.unrecordedCount} 个词未入册、未记录复习。`
      )
    );
  }
  if (result.autoEnrolled > 0) {
    box.append(
      createElement(
        "p",
        "vocab-note",
        `其中 ${result.autoEnrolled} 个错词已自动入册，并按错词排到次日。`
      )
    );
  }
  if (result.mastered > 0) {
    box.append(
      createElement(
        "p",
        "vocab-note",
        `${result.mastered} 个词已掌握，退出后续排期。`
      )
    );
  }
  box.append(
    createElement(
      "p",
      "vocab-note",
      result.nextDue
        ? `下次到期：${result.nextDue}。`
        : "本次没有新的到期安排。"
    )
  );
  const done = createElement("button", "primary-button", "完成");
  done.type = "button";
  done.id = "vocab-result-done";
  box.append(done);
}

async function ensureVocabTypeIndex(subject) {
  const vocab = state.vocab;
  if (vocab.typeIndexBySubject[subject]) return vocab.typeIndexBySubject[subject];
  if (vocab.typeIndexRequests[subject]) return vocab.typeIndexRequests[subject];
  const catalog = subject === vocab.subject ? vocab.catalog : null;
  if (!catalog) return null;
  const units = (catalog.textbooks || []).flatMap((book) => book.units || []);
  const request = Promise.all(
    units.map((unit) =>
      api(`/api/vocab/occurrences?subject=${subject}&unitId=${unit.id}`)
    )
  )
    .then((responses) => {
      const byOccurrence = new Map();
      const byTerm = new Map();
      const ambiguousTerms = new Set();
      for (const response of responses) {
        for (const row of response.items || []) {
          if (!row.listType) continue;
          byOccurrence.set(row.occurrenceId, row.listType);
          const existing = byTerm.get(row.termId);
          if (existing && existing !== row.listType) ambiguousTerms.add(row.termId);
          else if (!existing) byTerm.set(row.termId, row.listType);
        }
      }
      for (const termId of ambiguousTerms) byTerm.delete(termId);
      const index = { byOccurrence, byTerm };
      vocab.typeIndexBySubject[subject] = index;
      return index;
    })
    .finally(() => {
      if (vocab.typeIndexRequests[subject] === request) {
        vocab.typeIndexRequests[subject] = null;
      }
    });
  vocab.typeIndexRequests[subject] = request;
  return request;
}

function vocabDictationListType(item, subject, typeIndex) {
  if (item?.listType) return item.listType;
  const row = item?.itemId ? state.vocab.itemsById.get(item.itemId) : null;
  const occurrenceId = item?.occurrenceId ?? row?.sourceOccurrenceId;
  if (occurrenceId && typeIndex?.byOccurrence.has(occurrenceId)) {
    return typeIndex.byOccurrence.get(occurrenceId);
  }
  const termId = item?.termId ?? row?.termId;
  if (termId && typeIndex?.byTerm.has(termId)) return typeIndex.byTerm.get(termId);
  if (subject === "chinese" && row?.kind) {
    if (row.kind === "char") return "会认";
    if (row.kind === "word") return "词语";
  }
  return "";
}

function withVocabDictationListTypes(items, subject, typeIndex) {
  return (Array.isArray(items) ? items : []).map((item) =>
    item.listType
      ? item
      : { ...item, listType: vocabDictationListType(item, subject, typeIndex) }
  );
}

function resetVocabDictation() {
  const vocab = state.vocab;
  vocab.dictation = null;
  vocab.dictationPhase = "idle";
  vocab.gradingIndex = 0;
  vocab.grading = [];
  vocab.result = null;
  vocab.submitting = false;
  cancelVocabSpeech();
  renderVocabModule();
}

async function startVocabDictation(source) {
  const vocab = state.vocab;
  if (vocab.submitting) return;
  const subject = vocab.subject;
  const params = new URLSearchParams({ subject });
  if (source === "review") {
    params.set("scope", "review");
    params.set("status", vocab.reviewStatus);
  } else if (source === "new") {
    params.set("scope", "new");
  }
  const data = await api(`/api/vocab/dictation?${params}`);
  if (subject !== state.vocab.subject) return;
  let items = data.items || [];
  if ((source === "review" || source === "new") && !items.length) {
    showToast(
      source === "new" ? "今天没有安排新词" : "暂无可复习内容",
      true
    );
    return;
  }
  if (source !== "review") {
    const typeIndex = await ensureVocabTypeIndex(subject).catch(() => null);
    if (subject !== state.vocab.subject) return;
    items = withVocabDictationListTypes(items, subject, typeIndex);
  }
  if (!items.length) {
    showToast("今天没有到期字词", true);
    return;
  }
  vocab.dictation = { ...data, items, source };
  vocab.grading = items.map((item) => {
    const answer = vocabAnswerFor(item);
    return {
      itemId: item.itemId ?? null,
      termId: item.termId,
      occurrenceId: item.occurrenceId ?? null,
      listType: item.listType || "",
      correct: null,
      word: answer.word,
      pinyin: answer.pinyin,
      phonetic: answer.phonetic,
      meaning: answer.meaning
    };
  });
  vocab.gradingIndex = 0;
  vocab.result = null;
  vocab.dictationPhase = "run";
  renderVocabModule();
  speakCurrentVocabAnswer();
}

async function startVocabTodayDictation(subject = state.vocab.subject) {
  const vocab = state.vocab;
  if (!VOCAB_SUBJECT_LABELS[subject] || vocab.submitting) return;
  if (subject !== vocab.subject) {
    const switched = await setVocabSubject(subject);
    if (!switched || state.vocab.subject !== subject) return;
  }
  primeVocabSpeech();
  navigateTo(subject);
  await startVocabDictation("today");
}

function markAllVocabCorrect() {
  if (state.vocab.submitting) return;
  for (const entry of state.vocab.grading) {
    entry.correct = true;
  }
  renderVocabGrading();
}

async function submitVocabReviews() {
  const vocab = state.vocab;
  if (vocab.submitting) return;
  const source = vocab.dictation?.source || "today";
  const plan = buildVocabGradePlan(vocab.grading);
  if (source !== "review" && source !== "new" && plan.unmarkedCount > 0) {
    showToast("请先为每个词勾选 ✓ 或 ✗。", true);
    return;
  }
  if (!vocab.grading.length) return;
  if (!plan.reviews.length && !plan.enrollments.length) {
    showToast("请先勾选至少一个词。", true);
    return;
  }

  vocab.submitting = true;
  renderVocabGrading();
  try {
    let autoEnrolled = 0;
    for (const enrollment of plan.enrollments) {
      const body = { subject: vocab.subject, termId: enrollment.termId };
      if (enrollment.occurrenceId) {
        body.sourceOccurrenceId = enrollment.occurrenceId;
      }
      const created = await api("/api/vocab/items", {
        method: "POST",
        body: JSON.stringify(body)
      });
      const item = created.items?.[0];
      if (!item) throw new Error("自动入册失败，请重试。");
      if (created.created) autoEnrolled += 1;
      const entry = vocab.grading[enrollment.index];
      if (entry) entry.itemId = item.id;
    }

    const finalPlan = buildVocabGradePlan(vocab.grading);
    const updated = [];
    for (const chunk of chunkVocabReviews(finalPlan.reviews)) {
      const data = await api("/api/vocab/reviews", {
        method: "POST",
        body: JSON.stringify({ reviews: chunk })
      });
      updated.push(...(Array.isArray(data.updated) ? data.updated : []));
    }
    const correctCount = finalPlan.reviews.filter(
      (review) => review.result === "correct"
    ).length;
    vocab.result = {
      total: vocab.grading.length,
      submitted: finalPlan.reviews.length,
      correctCount,
      incorrectCount: finalPlan.reviews.length - correctCount,
      skippedCount: finalPlan.unmarkedCount,
      unrecordedCount: finalPlan.unrecordedCount,
      autoEnrolled,
      mastered: updated.filter((row) => row.status === "mastered").length,
      nextDue:
        updated
          .filter((row) => row.status === "active" && row.dueAt)
          .map((row) => row.dueAt)
          .sort()[0] || null
    };
    vocab.dictationPhase = "result";
    renderVocabModule();
    try {
      await loadVocab();
    } catch (error) {
      showToast(error.message, true);
    }
    if (vocab.dictation?.source === "review") {
      loadVocabReviews().catch(() => {});
    }
  } finally {
    vocab.submitting = false;
    if (vocab.dictationPhase === "grading") renderVocabGrading();
  }
}

function bindVocabLibraryControls() {
  const bookSelect = $("#vocab-library-textbook-select");
  if (bookSelect) {
    bookSelect.addEventListener("change", (event) => {
      const lib = state.vocab.library;
      const id = Number(event.target.value) || null;
      const book = lib.textbooks.find((entry) => entry.id === id) || null;
      lib.textbookId = book ? book.id : null;
      lib.subject = book ? book.subject : null;
      lib.pasteUnitId = null;
      lib.page = 1;
      lib.query = "";
      const search = $("#vocab-library-search-input");
      if (search) search.value = "";
      writeVocabLibraryBook(lib.subject, lib.textbookId);
      renderVocabLibraryPasteUnits();
      loadVocabLibraryData().catch((error) => showToast(error.message, true));
    });
  }
  const unitSelect = $("#vocab-paste-unit");
  if (unitSelect) {
    unitSelect.addEventListener("change", (event) => {
      state.vocab.library.pasteUnitId = Number(event.target.value) || null;
    });
  }
  const searchForm = $("#vocab-library-search");
  if (searchForm) {
    searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const lib = state.vocab.library;
      lib.query = $("#vocab-library-search-input").value.trim();
      lib.page = 1;
      loadVocabLibraryData().catch((error) => showToast(error.message, true));
    });
  }
  const searchReset = $("#vocab-library-search-reset");
  if (searchReset) {
    searchReset.addEventListener("click", () => {
      const lib = state.vocab.library;
      const input = $("#vocab-library-search-input");
      if (input) input.value = "";
      lib.query = "";
      lib.page = 1;
      loadVocabLibraryData().catch((error) => showToast(error.message, true));
    });
  }
  const prev = $("#vocab-page-prev");
  if (prev) {
    prev.addEventListener("click", () => {
      const lib = state.vocab.library;
      if (lib.page <= 1) return;
      lib.page -= 1;
      loadVocabLibraryData().catch((error) => showToast(error.message, true));
    });
  }
  const next = $("#vocab-page-next");
  if (next) {
    next.addEventListener("click", () => {
      const lib = state.vocab.library;
      const pages = Math.max(1, Math.ceil((lib.total || 0) / lib.pageSize));
      if (lib.page >= pages) return;
      lib.page += 1;
      loadVocabLibraryData().catch((error) => showToast(error.message, true));
    });
  }
  const fileInput = $("#vocab-import-file");
  if (fileInput) {
    fileInput.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      try {
        const content = await file.text();
        const textarea = $("#vocab-paste-text");
        if (textarea) textarea.value = content;
        const status = $("#vocab-paste-status");
        if (status) status.textContent = `已读取 ${file.name}`;
      } catch (error) {
        showToast("读取文件失败，请重试", true);
      }
    });
  }
  const wordbookForm = $("#vocab-wordbook-form");
  const wordbookDialog = $("#vocab-wordbook-dialog");
  const wordbookCreate = $("#vocab-wordbook-create");
  const resetWordbookDialog = () => {
    $("#vocab-wordbook-name").value = "";
    $("#vocab-wordbook-grade").value = "";
    $("#vocab-wordbook-semester").value = "";
  };
  const closeWordbookDialog = () => {
    if (wordbookDialog?.open) wordbookDialog.close();
    resetWordbookDialog();
    wordbookCreate?.focus({ preventScroll: true });
  };
  if (wordbookCreate && wordbookDialog) {
    wordbookCreate.addEventListener("click", () => {
      resetWordbookDialog();
      if (!wordbookDialog.open) wordbookDialog.showModal();
      window.requestAnimationFrame(() => {
        $("#vocab-wordbook-dialog-title").focus();
        $("#vocab-wordbook-name").focus();
      });
    });
    $("#vocab-wordbook-close").addEventListener("click", closeWordbookDialog);
    $("#vocab-wordbook-cancel").addEventListener("click", closeWordbookDialog);
    wordbookDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeWordbookDialog();
    });
  }
  if (wordbookForm) {
    wordbookForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = $("#vocab-wordbook-name").value.trim();
      if (!name) {
        showToast("请填写词书名称", true);
        return;
      }
      const submit = wordbookForm.querySelector('button[type="submit"]');
      setBusy(submit, true, "正在创建…");
      try {
        const wordbook = await api("/api/vocab/textbooks", {
          method: "POST",
          body: JSON.stringify({
            name,
            grade: $("#vocab-wordbook-grade").value
              ? Number($("#vocab-wordbook-grade").value)
              : null,
            semester: $("#vocab-wordbook-semester").value || null
          })
        });
        writeVocabLibraryBook("english", wordbook.id);
        await loadVocabLibrary();
        await loadVocabTextbookOptions();
        closeWordbookDialog();
        showToast("已新建词书");
      } catch (error) {
        showToast(error.message, true);
      } finally {
        setBusy(submit, false);
      }
    });
  }
}

function bindVocabModuleEvents() {
  $("#vocab-module-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-vocab-module-tab]");
    if (!button) return;
    setVocabModuleTab(button.dataset.vocabModuleTab);
  });
  $("#vocab-learn-unit").addEventListener("change", (event) => {
    applyVocabSelection({
      unitId: Number(event.target.value) || null,
      lessonId: null
    });
    vocabSelectionChanged();
  });
  $("#vocab-learn-lesson").addEventListener("change", (event) => {
    applyVocabSelection({
      unitId: state.vocab.selection.unitId,
      lessonId: event.target.value ? Number(event.target.value) : null
    });
    vocabSelectionChanged();
  });
  $("#vocab-learn-prev").addEventListener("click", () =>
    moveVocabLearnLesson("prev")
  );
  $("#vocab-learn-next").addEventListener("click", () =>
    moveVocabLearnLesson("next")
  );
  $("#vocab-learn-prev-unit").addEventListener("click", () =>
    moveVocabLearnUnit("prev")
  );
  $("#vocab-learn-next-unit").addEventListener("click", () =>
    moveVocabLearnUnit("next")
  );
  $("#vocab-training-book").addEventListener("change", (event) => {
    const textbookId = Number(event.target.value);
    if (textbookId) {
      switchVocabTrainingBook(textbookId).catch((error) =>
        showToast(error.message, true)
      );
    }
  });
  $("#vocab-training-plan-edit").addEventListener("click", () => {
    openVocabTrainingPlanDialog();
  });
  $("#vocab-training-days").addEventListener("input", () => {
    renderVocabTrainingPlanEstimate(state.vocab.trainingPlan);
  });
  $("#vocab-training-start").addEventListener("click", () => {
    primeVocabSpeech();
    startVocabDictation("new").catch((error) => showToast(error.message, true));
  });
  $("#vocab-training-review").addEventListener("click", () => {
    primeVocabSpeech();
    startVocabDictation("today").catch((error) => showToast(error.message, true));
  });
  $("#vocab-training-plan-form").addEventListener("submit", (event) => {
    saveVocabTrainingPlan(event).catch((error) =>
      showToast(error.message, true)
    );
  });
  $("#vocab-training-plan-cancel").addEventListener("click", () => {
    $("#vocab-training-plan-dialog").close();
  });
  $("#vocab-learn-panel").addEventListener("click", (event) => {
    const speak = event.target.closest("[data-speak-word]");
    if (!speak) return;
    primeVocabSpeech();
    speakVocabText(speak.dataset.speakWord);
  });
  $("#vocab-review-panel").addEventListener("click", (event) => {
    const status = event.target.closest("[data-vocab-review-status]");
    if (status) {
      setVocabReviewStatus(status.dataset.vocabReviewStatus);
      return;
    }
    if (event.target.closest("#vocab-review-start")) {
      primeVocabSpeech();
      startVocabReviewDictation();
      return;
    }
    const speak = event.target.closest("[data-speak-word]");
    if (speak) {
      primeVocabSpeech();
      speakVocabText(speak.dataset.speakWord);
    }
  });
  $("#vocab-dictation-speak").addEventListener("click", () => {
    primeVocabSpeech();
    speakCurrentVocabAnswer();
  });
  $("#vocab-dictation-prev").addEventListener("click", () => {
    primeVocabSpeech();
    state.vocab.gradingIndex = Math.max(0, state.vocab.gradingIndex - 1);
    renderVocabPrompt();
    speakCurrentVocabAnswer();
  });
  $("#vocab-dictation-next").addEventListener("click", () => {
    primeVocabSpeech();
    const total = state.vocab.dictation?.items?.length || 0;
    state.vocab.gradingIndex = Math.min(
      total - 1,
      state.vocab.gradingIndex + 1
    );
    renderVocabPrompt();
    speakCurrentVocabAnswer();
  });
  $("#vocab-dictation-finish").addEventListener("click", () => {
    cancelVocabSpeech();
    state.vocab.dictationPhase = "grading";
    renderVocabModule();
  });
  $("#vocab-grading-list").addEventListener("click", (event) => {
    if (state.vocab.submitting) return;
    const mark = event.target.closest("[data-grade-index]");
    if (!mark) return;
    const entry = state.vocab.grading[Number(mark.dataset.gradeIndex)];
    if (!entry) return;
    entry.correct = mark.dataset.gradeResult === "correct";
    renderVocabGrading();
  });
  $("#vocab-grade-all-correct").addEventListener("click", () => {
    markAllVocabCorrect();
  });
  $("#vocab-grade-submit").addEventListener("click", () => {
    submitVocabReviews().catch((error) => showToast(error.message, true));
  });
  $("#vocab-dictation-result").addEventListener("click", (event) => {
    if (!event.target.closest("#vocab-result-done")) return;
    const source = state.vocab.dictation?.source;
    state.vocab.moduleTab = source === "review" ? "review" : "learn";
    resetVocabDictation();
    if (source === "review") {
      loadVocabReviews().catch((error) => showToast(error.message, true));
    }
  });
  bindVocabLibraryControls();
}

function bindEvents() {
  $$(".nav-item").forEach((button) => {
    button.addEventListener("click", () => navigateTo(button.dataset.view));
  });

  bindVocabModuleEvents();
  if (vocabSpeech.supported) {
    window.speechSynthesis.addEventListener("voiceschanged", refreshVocabVoices);
  }
  refreshVocabVoices();
  $("#vocab-paste-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const lib = state.vocab.library;
    const input = $("#vocab-paste-text");
    const text = input.value.trim();
    if (!text) {
      showToast("请先粘贴或上传表格", true);
      return;
    }
    const status = $("#vocab-paste-status");
    if (lib.subject === "english") {
      if (!lib.textbookId) {
        showToast("请先新建或选择英语词书", true);
        return;
      }
      if (status) status.textContent = "正在导入…";
      try {
        const body = { text };
        if (!vocabLibraryIsWordbook() && lib.pasteUnitId) {
          body.unitId = lib.pasteUnitId;
        }
        const result = await api(
          `/api/vocab/textbooks/${lib.textbookId}/import`,
          { method: "POST", body: JSON.stringify(body) }
        );
        input.value = "";
        if (status) {
          const failures = result.rows
            .filter((row) => row.status === "failed")
            .slice(0, 5);
          let message = `导入 ${result.imported} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条`;
          if (failures.length) {
            message += `\n${failures
              .map((row) => `第 ${row.line} 行：${row.reason}`)
              .join("\n")}`;
          }
          status.textContent = message;
        }
        lib.page = 1;
        await loadVocabLibraryData();
        await loadVocabTextbookOptions();
      } catch (error) {
        if (status) status.textContent = "";
        showToast(error.message, true);
      }
      return;
    }
    if (!lib.subject || !lib.pasteUnitId) {
      showToast("请先选择教材与单元", true);
      return;
    }
    const body = { subject: lib.subject, unitId: lib.pasteUnitId, text };
    if (status) status.textContent = "正在导入…";
    try {
      const result = await api("/api/vocab/items", {
        method: "POST",
        body: JSON.stringify(body)
      });
      input.value = "";
      if (status) {
        status.textContent = `新增 ${result.created} 条，已存在 ${result.existing} 条`;
      }
      lib.page = 1;
      await loadVocabLibraryData();
    } catch (error) {
      if (status) status.textContent = "";
      showToast(error.message, true);
    }
  });
  $("#vocab-word-list").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-vocab-edit]");
    if (edit) {
      const occurrence = state.vocab.library.occurrences.find(
        (row) => String(row.occurrenceId) === edit.dataset.vocabEdit
      );
      if (occurrence) openVocabEditDialog(occurrence);
      return;
    }
    const remove = event.target.closest("[data-vocab-occurrence-delete]");
    if (remove) {
      const lib = state.vocab.library;
      const occurrence = lib.occurrences.find(
        (row) =>
          String(row.occurrenceId) === remove.dataset.vocabOccurrenceDelete
      );
      if (!occurrence) return;
      if (!window.confirm(`删除「${occurrence.word}」？`)) return;
      api(
        `/api/vocab/occurrences/${Number(remove.dataset.vocabOccurrenceDelete)}?subject=${lib.subject}`,
        { method: "DELETE" }
      )
        .then(() => {
          showToast("已删除");
          return loadVocabLibraryData();
        })
        .catch((error) => showToast(error.message, true));
    }
  });
  $("#vocab-word-list").addEventListener("change", async (event) => {
    const select = event.target.closest("[data-vocab-status]");
    if (!select) return;
    const previous = select.dataset.currentStatus;
    select.disabled = true;
    try {
      await api(`/api/vocab/items/${Number(select.dataset.vocabStatus)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: select.value })
      });
      await Promise.all([loadVocab(), loadVocabLibraryData()]);
      showToast("状态已更新");
    } catch (error) {
      select.value = previous;
      showToast(error.message, true);
    } finally {
      select.disabled = false;
    }
  });
  $("#vocab-edit-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitVocabEdit().catch((error) => showToast(error.message, true));
  });
  for (const id of ["vocab-edit-close", "vocab-edit-cancel"]) {
    $(`#${id}`).addEventListener("click", () => {
      $("#vocab-edit-dialog").close();
    });
  }
  $("#vocab-settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const settings = await api("/api/vocab/settings", {
        method: "PUT",
        body: JSON.stringify({
          dailyLimit: Number($("#vocab-settings-limit").value),
          englishMode: $("#vocab-settings-mode").value
        })
      });
      state.vocab.settings = settings;
      await loadVocab();
      showToast("字词设置已保存");
    } catch (error) {
      showToast(error.message, true);
    }
  });
  $("#vocab-chinese-plan-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const textbookId = state.vocab.settings?.textbooks?.chinese ?? null;
    const durationDays = Number($("#vocab-chinese-training-days").value);
    const status = $("#vocab-chinese-plan-status");
    if (!textbookId) {
      showToast("请先显式选择语文教材", true);
      return;
    }
    if (
      !Number.isInteger(durationDays) ||
      durationDays < 1 ||
      durationDays > 3650
    ) {
      showToast("完成天数必须是 1～3650 的整数", true);
      return;
    }
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    setBusy(submit, true, "保存中…");
    if (status) status.textContent = "";
    try {
      state.vocab.chineseTrainingPlan = await api(
        "/api/vocab/training-plan",
        {
          method: "PUT",
          body: JSON.stringify({
            subject: "chinese",
            textbookId,
            durationDays
          })
        }
      );
      renderVocabChineseTraining();
      if (status) status.textContent = "已保存，新学生端将读取此计划。";
      showToast("语文训练计划已保存");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      setBusy(submit, false);
      renderVocabChineseTraining();
    }
  });

  document.addEventListener("click", (event) => {
    const goView = event.target.closest("[data-go-view]");
    if (goView) {
      navigateTo(goView.dataset.goView);
      return;
    }
    const openAdd = event.target.closest("[data-open-add]");
    if (openAdd) {
      openEntryChoice(openAdd);
      return;
    }
    const viewAllSearch = event.target.closest("[data-view-all-search]");
    if (viewAllSearch) {
      state.filter = "all";
      state.mistakePage = 1;
      $$("[data-filter]").forEach((chip) => {
        chip.classList.toggle("is-active", chip.dataset.filter === "all");
      });
      refreshMistakeList();
      focusFirstMistake();
      return;
    }
    const clearSearch = event.target.closest("[data-clear-search]");
    if (clearSearch) {
      clearMistakeSearch();
      return;
    }
    const reviewButton = event.target.closest("[data-review-id]");
    if (reviewButton) {
      openReview(Number(reviewButton.dataset.reviewId));
      return;
    }
    const editButton = event.target.closest("[data-edit-id]");
    if (editButton) {
      openEditDialog(Number(editButton.dataset.editId));
      return;
    }
    const deleteButton = event.target.closest("[data-delete-id]");
    if (deleteButton) {
      deleteMistake(Number(deleteButton.dataset.deleteId));
      return;
    }
    const demoButton = event.target.closest("[data-load-demo]");
    if (demoButton) {
      loadDemo();
    }
  });

  $("#top-add-button").addEventListener("click", (event) =>
    openEntryChoice(event.currentTarget)
  );
  $("#home-tasks").addEventListener("click", (event) => {
    const button = event.target.closest("[data-home-task]");
    if (!button) return;
    openHomeTask(button.dataset.homeTask).catch((error) =>
      showToast(error.message, true)
    );
  });
  $("#entry-choice-close-button").addEventListener("click", () =>
    closeEntryChoice()
  );
  $("#entry-photo-button").addEventListener("click", openPhotoEntry);
  $("#entry-manual-button").addEventListener("click", openManualEntry);
  $("#entry-photo-file-input").addEventListener("change", (event) => {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    state.entryPhotoPickerActive = false;
    state.entryPhotoCancelGuard = false;
    if (!files.length) return;
    closeEntryChoice({ restoreFocus: false, preserveTrigger: true });
    resetQuestionScan();
    showView("scan", { updateHash: false });
    runScanOcrBoxesValidation(files[0]);
  });
  $("#entry-photo-file-input").addEventListener("cancel", () => {
    state.entryPhotoPickerActive = false;
    state.entryPhotoCancelGuard = true;
    window.setTimeout(() => {
      state.entryPhotoCancelGuard = false;
    }, 300);
  });
  $("#entry-choice-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    if (
      state.entryPhotoPickerActive ||
      state.entryPhotoCancelGuard
    ) {
      state.entryPhotoPickerActive = false;
      state.entryPhotoCancelGuard = false;
      $("#entry-photo-button").focus({ preventScroll: true });
      return;
    }
    closeEntryChoice();
  });
  $("#manual-entry-back-button").addEventListener(
    "click",
    returnToEntryChoiceFromManual
  );
  $("#student-switcher-button").addEventListener("click", () => {
    const menu = $("#student-switcher-menu");
    setStudentSwitcherOpen(Boolean(menu?.hidden));
  });
  $("#student-switcher-menu").addEventListener("click", (event) => {
    if (event.target.closest("[data-family-retry]")) {
      loadFamilyContext().catch((error) => showToast(error.message, true));
      return;
    }
    const item = event.target.closest("[data-student-id]");
    if (!item) return;
    switchCurrentStudent(Number(item.dataset.studentId));
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#student-switcher")) {
      closeStudentSwitcher();
    }
  });
  $("#curriculum-close-button").addEventListener("click", closeCurriculumDialog);
  $("#curriculum-cancel-button").addEventListener("click", closeCurriculumDialog);
  $("#curriculum-preview-button").addEventListener("click", previewCurriculumSwitch);
  $("#curriculum-confirm-button").addEventListener("click", continueCurriculumConfirm);
  $("#curriculum-execute-button").addEventListener("click", executeCurriculumSwitch);
  $("#curriculum-rollback-button").addEventListener("click", rollbackCurriculumSwitch);
  $("#curriculum-stay-button").addEventListener("click", () =>
    finishCurriculumSwitch("settings")
  );
  $("#curriculum-done-button").addEventListener("click", () =>
    finishCurriculumSwitch("knowledge")
  );
  $("#curriculum-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeCurriculumDialog();
  });
  $("#cross-grade-close-button").addEventListener("click", () =>
    settleCrossGradePrompt(null)
  );
  $("#cross-grade-cancel-button").addEventListener("click", () =>
    settleCrossGradePrompt(null)
  );
  $("#cross-grade-confirm-button").addEventListener("click", submitCrossGradePrompt);
  $("#cross-grade-reason").addEventListener("input", updateCrossGradeConfirmState);
  $("#cross-grade-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    settleCrossGradePrompt(null);
  });
  $("#settings-subjects-student").addEventListener("change", (event) => {
    loadSubjectSettings(Number(event.target.value)).catch((error) =>
      showToast(error.message, true)
    );
  });
  $("#curriculum-history-filter").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = Number($("#curriculum-history-mistake").value);
    loadCurriculumHistory(Number.isInteger(value) && value > 0 ? value : null);
  });
  $("#curriculum-history-reset").addEventListener("click", () => {
    $("#curriculum-history-mistake").value = "";
    loadCurriculumHistory(null);
  });
  $("#settings-subject-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-settings-subject]");
    if (!button) return;
    setSettingsSubject(button.dataset.settingsSubject);
  });
  $("#settings-vocab-auto-button").addEventListener("click", () => {
    applyVocabTextbook(state.settingsSubject, null);
  });
  $("#mistake-search-input").addEventListener("input", (event) => {
    state.mistakeQuery = event.target.value;
    updateMistakeSearchClear();
    window.clearTimeout(state.mistakeSearchTimer);
    state.mistakeSearchTimer = window.setTimeout(() => {
      state.mistakePage = 1;
      refreshMistakeList();
    }, 120);
  });
  $("#mistake-search-input").addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !event.target.value) return;
    event.preventDefault();
    clearMistakeSearch();
  });
  $("#mistake-search-clear").addEventListener("click", () => {
    clearMistakeSearch();
  });
  $("#take-photo-button").addEventListener("click", () => {
    $("#take-photo-input").click();
  });
  $("#choose-image-button").addEventListener("click", () => {
    $("#choose-image-input").click();
  });
  for (const input of [$("#take-photo-input"), $("#choose-image-input")]) {
    input.addEventListener("change", (event) => {
      uploadImageFiles(event.target.files);
      event.target.value = "";
    });
  }
  $("#scan-ocr-boxes-button").addEventListener("click", () => {
    $("#scan-ocr-boxes-file").click();
  });
  $("#scan-ocr-boxes-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) runScanOcrBoxesValidation(file);
  });
  $("#scan-ocr-boxes-confirm").addEventListener(
    "click",
    confirmScanOcrBoxes
  );
  $$('input[name="scan-ocr-boxes-mode"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (!input.checked) return;
      setScanOcrBoxFocus(null);
      state.scanOcrBoxesMode =
        input.value === "multi" ? "multi" : "single";
      renderScanOcrBoxes();
    });
  });
  $("#scan-ocr-boxes-overlay").addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-ocr-box-id]");
    if (!checkbox) return;
    setScanOcrBoxFocus(null);
    if (checkbox.checked) {
      state.scanOcrBoxesSelection.add(checkbox.dataset.ocrBoxId);
    } else {
      state.scanOcrBoxesSelection.delete(checkbox.dataset.ocrBoxId);
    }
    renderScanOcrBoxes();
  });
  $("#scan-ocr-boxes-overlay").addEventListener("pointerdown", (event) => {
    const handle = event.target.closest("[data-ocr-resize]");
    if (handle) {
      if (state.scanOcrBoxesFocusedId !== handle.dataset.ocrBoxId) return;
      const block = state.scanOcrBoxesBlocks.find(
        (item) => String(item.id) === handle.dataset.ocrBoxId
      );
      if (!block) return;
      event.preventDefault();
      state.scanOcrBoxesDrag = {
        type: "resize",
        blockId: block.id,
        handle: handle.dataset.ocrResize,
        startX: event.clientX,
        startY: event.clientY,
        region: { ...block.region }
      };
      return;
    }
    const box = event.target.closest(".scan-ocr-box");
    if (!box) {
      setScanOcrBoxFocus(null);
      return;
    }
    if (event.target.closest(".scan-ocr-box-marker")) {
      setScanOcrBoxFocus(null);
      return;
    }
    event.preventDefault();
    setScanOcrBoxFocus(box.dataset.ocrBoxId);
    box.focus({ preventScroll: true });
    const block = state.scanOcrBoxesBlocks.find(
      (item) => String(item.id) === box.dataset.ocrBoxId
    );
    if (block) {
      state.scanOcrBoxesDrag = {
        type: "move",
        blockId: block.id,
        startX: event.clientX,
        startY: event.clientY,
        region: { ...block.region }
      };
    }
  });
  $("#scan-ocr-boxes-overlay").addEventListener("focusin", (event) => {
    const box = event.target.closest?.(".scan-ocr-box");
    if (!box || event.target !== box) return;
    setScanOcrBoxFocus(box.dataset.ocrBoxId);
  });
  $("#scan-ocr-boxes-overlay").addEventListener("focusout", (event) => {
    const box = event.target.closest?.(".scan-ocr-box");
    if (!box) return;
    const blockId = box.dataset.ocrBoxId;
    window.setTimeout(() => {
      const activeBox = document.activeElement?.matches?.(".scan-ocr-box")
        ? document.activeElement
        : null;
      if (activeBox) {
        if (state.scanOcrBoxesFocusedId !== activeBox.dataset.ocrBoxId) {
          setScanOcrBoxFocus(activeBox.dataset.ocrBoxId);
        }
        return;
      }
      if (state.scanOcrBoxesFocusedId === blockId) {
        setScanOcrBoxFocus(null);
      }
    }, 0);
  });
  document.addEventListener("pointerdown", (event) => {
    if (event.target.closest?.("#scan-ocr-boxes-overlay")) return;
    if (state.scanOcrBoxesFocusedId !== null) {
      setScanOcrBoxFocus(null);
    }
  });
  $("#scan-analyze-button").addEventListener(
    "click",
    analyzeSelectedScanCandidates
  );
  $("#scan-import-button").addEventListener("click", importSelectedScanCandidates);
  $("#scan-task-content").addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-scan-select-candidate]");
    if (!checkbox || !state.scanTask) return;
    const candidateId = Number(checkbox.dataset.scanSelectCandidate);
    const candidate = state.scanTask.candidates.find(
      (item) => item.id === candidateId
    );
    if (!candidate) return;
    if (checkbox.checked) {
      if (
        candidate.analysisStage !== "discovered" &&
        candidate.completenessStatus !== "complete"
      ) {
        const confirmed = window.confirm(
          "这道候选可能不完整，仍需选择吗？后续补全后才能进入正式题库。"
        );
        if (!confirmed) {
          checkbox.checked = false;
          return;
        }
      }
      applyScanSelection("select_candidate", candidateId);
    } else {
      applyScanSelection("unselect_candidate", candidateId);
    }
  });
  $("#scan-task-content").addEventListener("input", (event) => {
    const answer = event.target.closest(
      '[data-scan-part-field="suggestedAnswer"]'
    );
    if (!answer) return;
    const editor = answer.closest(".scan-part-editor");
    if (!editor) return;
    editor.dataset.answerSource = "user_confirmed";
    const source = $(".scan-part-source", editor);
    if (source) source.textContent = scanPartSourceLabel("user_confirmed");
    const answerLabel = answer.closest("label")?.querySelector("span");
    if (answerLabel) answerLabel.textContent = "标准答案（用户已修改）";
    const currentReasons = JSON.parse(editor.dataset.pendingReasons || "[]");
    const reasons = answer.value.trim()
      ? currentReasons.filter((reason) => reason !== "ANSWER_PENDING")
      : [...new Set([...currentReasons, "ANSWER_PENDING"])];
    editor.dataset.pendingReasons = JSON.stringify(reasons);
    let warning = editor.querySelector(".scan-candidate-warning");
    if (!reasons.length) {
      warning?.remove();
    } else {
      if (!warning) {
        warning = createElement("p", "scan-candidate-warning");
        editor.append(warning);
      }
      warning.textContent = `待确认：${reasons.map(scanPendingLabel).join("；")}`;
    }
  });
  $("#scan-task-content").addEventListener("click", (event) => {
    const addPart = event.target.closest("[data-scan-add-part]");
    if (addPart) {
      const card = addPart.closest(".scan-candidate");
      const list = $(".scan-parts-list", card);
      if (!list) return;
      if (list.children.length >= 20) {
        showToast("每道题最多 20 个小问", true);
        return;
      }
      const index = list.children.length;
      list.append(
        createScanPartEditor(
          {
            label: `小问 ${index + 1}`,
            answerSource: "user_confirmed",
            pendingReasons: []
          },
          index,
          list.children.length + 1,
          false
        )
      );
      renumberScanPartEditors(card);
      $('.scan-part-editor:last-child [data-scan-part-field="prompt"]', card)?.focus();
      return;
    }
    const removePart = event.target.closest("[data-scan-remove-part]");
    if (removePart) {
      const editor = removePart.closest(".scan-part-editor");
      const card = editor?.closest(".scan-candidate");
      if (!editor || !card || $$(".scan-part-editor", card).length === 1) return;
      editor.remove();
      renumberScanPartEditors(card);
      return;
    }
    const movePart = event.target.closest("[data-scan-move-part]");
    if (movePart) {
      const editor = movePart.closest(".scan-part-editor");
      const card = editor?.closest(".scan-candidate");
      if (!editor || !card) return;
      const direction = Number(movePart.dataset.scanMovePart);
      const sibling =
        direction < 0 ? editor.previousElementSibling : editor.nextElementSibling;
      if (sibling) {
        if (direction < 0) editor.parentElement.insertBefore(editor, sibling);
        else editor.parentElement.insertBefore(sibling, editor);
        renumberScanPartEditors(card);
        movePart.focus();
      }
      return;
    }
    const quick = event.target.closest("[data-scan-action]");
    if (quick) {
      applyScanSelection(quick.dataset.scanAction);
      return;
    }
    const save = event.target.closest("[data-scan-save]");
    if (save) {
      saveScanCandidate(Number(save.dataset.scanSave));
      return;
    }
    const exclude = event.target.closest("[data-scan-exclude]");
    if (exclude) {
      toggleScanCandidateExcluded(Number(exclude.dataset.scanExclude));
    }
  });
  $("#scan-task").addEventListener("click", (event) => {
    if (event.target.closest("[data-scan-reset]")) resetQuestionScan();
  });
  $("#add-dialog").addEventListener("paste", (event) => {
    if (!$("#add-dialog").open || state.cropEditor) return;
    const files = [...(event.clipboardData?.files || [])];
    if (!files.length) return;
    event.preventDefault();
    uploadImageFiles(files, { autoCrop: false });
  });
  $("#attachment-list").addEventListener("click", (event) => {
    const preview = event.target.closest("[data-preview-attachment]");
    if (preview) {
      openAttachmentPreview(Number(preview.dataset.previewAttachment));
      return;
    }
    const crop = event.target.closest("[data-crop-attachment]");
    if (crop) {
      openCropEditor(Number(crop.dataset.cropAttachment));
      return;
    }
    const toggleOriginal = event.target.closest("[data-toggle-original-attachment]");
    if (toggleOriginal) {
      toggleOriginalPreview(Number(toggleOriginal.dataset.toggleOriginalAttachment));
      return;
    }
    const extract = event.target.closest("[data-extract-attachment]");
    if (extract) {
      startOcrForAttachment(Number(extract.dataset.extractAttachment));
      return;
    }
    const remove = event.target.closest("[data-remove-attachment]");
    if (remove) {
      removeDialogAttachment(Number(remove.dataset.removeAttachment));
    }
  });
  $("#rotate-crop-button").addEventListener("click", rotateCropEditor);
  $("#reset-crop-button").addEventListener("click", resetCropEditor);
  $("#restore-original-button").addEventListener("click", restoreOriginalImage);
  $("#crop-editor").addEventListener("cancel", (event) => {
    event.preventDefault();
    cancelCropEditor();
  });
  $("#close-crop-editor-button").addEventListener("click", cancelCropEditor);
  $("#cancel-crop-button").addEventListener("click", cancelCropEditor);
  $("#apply-crop-button").addEventListener("click", applyCropEditor);
  $("#crop-selection").addEventListener("pointerdown", startCropDrag);
  document.addEventListener("pointermove", moveCropDrag);
  document.addEventListener("pointermove", moveScanOcrBox);
  document.addEventListener("pointerup", endCropDrag);
  document.addEventListener("pointerup", endScanOcrBoxDrag);
  document.addEventListener("pointercancel", endCropDrag);
  document.addEventListener("pointercancel", endScanOcrBoxDrag);
  window.addEventListener("blur", () => setScanOcrBoxFocus(null));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) setScanOcrBoxFocus(null);
  });
  window.addEventListener("resize", () => {
    syncSidebarForViewport();
    if (state.cropEditor?.image) renderCropEditor();
  });
  syncSidebarForViewport();
  $("#run-ocr-button").addEventListener("click", runOcr);
  $("#cancel-ocr-button").addEventListener("click", () => {
    $("#ocr-panel").hidden = true;
    $("#ocr-candidate").hidden = true;
    state.ocrAttachmentId = null;
  });
  $("#use-ocr-text-button").addEventListener("click", useOcrText);
  $("#discard-ocr-button").addEventListener("click", () => {
    $("#ocr-candidate").hidden = true;
    $("#ocr-text").value = "";
  });
  $("#menu-button").addEventListener("click", () => {
    setSidebarState(!$(".sidebar").classList.contains("is-open"), {
      restoreFocus: true
    });
  });
  $("#refresh-feedback-button").addEventListener("click", async () => {
    const button = $("#refresh-feedback-button");
    setBusy(button, true, "正在刷新…");
    try {
      await loadFeedback();
      showToast("学习反馈已刷新");
    } catch (error) {
      showToast(error.message, true);
    } finally {
      setBusy(button, false);
    }
  });

  $("#calendar-prev-month").addEventListener("click", () => {
    changeCalendarMonth(-1);
  });
  $("#calendar-next-month").addEventListener("click", () => {
    changeCalendarMonth(1);
  });
  $("#calendar-current-month").addEventListener("click", async () => {
    const month = currentFeedbackMonth();
    if (state.feedbackCalendarMonth === month) return;
    try {
      await loadCalendar(month);
    } catch (error) {
      showToast(error.message, true);
    }
  });
  $("#calendar-grid").addEventListener("click", (event) => {
    const day = event.target.closest("[data-calendar-date]");
    if (!day || day.disabled) return;
    openDayDetail(day.dataset.calendarDate, day);
  });
  $("#daily-detail-button").addEventListener("click", (event) => {
    openDayDetail(
      state.feedback?.calendar?.today || localDateValue(),
      event.currentTarget
    );
  });
  $("#day-detail-close-button").addEventListener("click", closeDayDetail);
  $("#day-detail-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDayDetail();
  });
  $("#day-detail-dialog").addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeDayDetail();
  });
  $("#day-detail-dialog").addEventListener("close", () => {
    const trigger = state.dayDetailTrigger;
    state.dayDetailTrigger = null;
    if (trigger && typeof trigger.focus === "function") trigger.focus();
  });

  $("#knowledge-search-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("#knowledge-search-input");
    const query = input.value.trim();
    if (!query) {
      showToast("请输入题目或关键词", true);
      return;
    }
    const button = event.currentTarget.querySelector("button");
    setBusy(button, true, "检索中…");
    const requestId = state.knowledgeSearchRequest + 1;
    state.knowledgeSearchRequest = requestId;
    try {
      const result = await api(
        `/api/knowledge-base/search?q=${encodeURIComponent(query)}&limit=3`
      );
      if (requestId !== state.knowledgeSearchRequest) return;
      state.knowledgeSearch = result;
      renderKnowledgeSearch(result);
    } catch (error) {
      if (requestId !== state.knowledgeSearchRequest) return;
      showToast(error.message, true);
    } finally {
      setBusy(button, false);
    }
  });

  $$("[data-question-category]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await loadQuestions({
          category: button.dataset.questionCategory
        });
      } catch (error) {
        showToast(error.message, true);
      }
    });
  });

  $$("[data-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      window.clearTimeout(state.mistakeSearchTimer);
      state.mistakeSearchTimer = null;
      state.filter = button.dataset.filter;
      state.mistakePage = 1;
      $$("[data-filter]").forEach((chip) => {
        chip.classList.toggle("is-active", chip === button);
      });
      refreshMistakeList();
    });
  });

  $("#mistake-pagination").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-page]");
    if (!button || button.disabled) return;
    const nextPage = Number(button.dataset.page);
    if (!Number.isInteger(nextPage) || nextPage === state.mistakePage) return;
    state.mistakePage = nextPage;
    renderMistakes();
    focusFirstMistake();
    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    $("#mistake-list").scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "start"
    });
  });

  ["(max-width: 560px)", "(max-width: 1100px)"].forEach((query) => {
    window.matchMedia(query).addEventListener("change", () => {
      const nextSize = getPageSize(window.innerWidth);
      if (nextSize === state.mistakePageSize) return;
      const firstIndex = (state.mistakePage - 1) * state.mistakePageSize;
      state.mistakePageSize = nextSize;
      state.mistakePage = pageForFirstItem(firstIndex, nextSize);
      renderMistakes();
    });
  });

  $("#show-hint-button").addEventListener("click", () => showHint());
  $("#next-hint-button").addEventListener("click", () => showHint());
  $("#retry-button").addEventListener("click", showAnswerForm);
  $("#retry-after-hint-button").addEventListener("click", showAnswerForm);
  $("#return-to-answer-button").addEventListener("click", showAnswerForm);
  $("#follow-up-button").addEventListener("click", submitFollowUp);
  $("#review-edit-button").addEventListener("click", () => {
    cancelReviewAutoAdvance();
    if (state.review) {
      openEditDialog(state.review.id, { context: "review" });
    }
  });
  $("#review-prev-button").addEventListener("click", () =>
    navigateReview("previous")
  );
  $("#review-next-button").addEventListener("click", () =>
    navigateReview("next")
  );
  $("#review-focus-prev-button").addEventListener("click", () =>
    navigateReview("previous")
  );
  $("#review-focus-next-button").addEventListener("click", () =>
    navigateReview("next")
  );
  $("#review-enter-focus-button").addEventListener("click", enterReviewFocus);
  $("#review-exit-focus-button").addEventListener("click", () =>
    exitReviewFocus()
  );
  $("#answer-form").addEventListener("submit", submitAttempt);
  $("#review-parts").addEventListener("input", () => {
    state.attemptRequestKey = null;
  });
  $("#follow-up-input").addEventListener("input", () => {
    state.followUpRequestKey = null;
  });
  $("#review-result").addEventListener("click", (event) => {
    if (event.target.closest("#review-result-retry-button")) {
      showAnswerForm();
      return;
    }
    if (event.target.closest("#review-result-hint-button")) {
      showHint({ fromResult: true });
    }
  });

  $("#add-form").addEventListener("submit", saveMistake);
  $("#add-part-button").addEventListener("click", () => {
    const list = $("#parts-list");
    list.append(createPartEditor({}, list.children.length));
    renumberPartEditors();
    $('[data-part-field="label"]', list.lastElementChild)?.focus();
  });
  $("#parts-list").addEventListener("click", (event) => {
    const move = event.target.closest("[data-move-part]");
    if (move) {
      const editor = move.closest(".part-editor");
      const direction = Number(move.dataset.movePart);
      const sibling =
        direction < 0 ? editor.previousElementSibling : editor.nextElementSibling;
      if (sibling) {
        if (direction < 0) {
          $("#parts-list").insertBefore(editor, sibling);
        } else {
          $("#parts-list").insertBefore(sibling, editor);
        }
        renumberPartEditors();
        move.focus();
      }
      return;
    }
    const remove = event.target.closest("[data-remove-part]");
    if (!remove) return;
    if ($("#parts-list").children.length === 1) {
      showToast("至少保留一个小问", true);
      return;
    }
    remove.closest(".part-editor").remove();
    renumberPartEditors();
  });
  $("#close-dialog-button").addEventListener("click", () => closeAddDialog());
  $("#cancel-dialog-button").addEventListener("click", () => closeAddDialog());
  $("#question-input").addEventListener("input", queueDiagnosis);
  $("#add-form").addEventListener("change", (event) => {
    state.editSubmissionKey = null;
    if (["knowledgePoint", "errorType"].includes(event.target.name)) {
      return;
    }
    invalidateDiagnosis();
    queueDiagnosis();
  });
  $("#add-form").addEventListener("input", () => {
    invalidateDiagnosis();
    state.editSubmissionKey = null;
    queueDiagnosis();
  });
  $("#add-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
  });

  window.addEventListener("hashchange", () => {
    const route = readRoute();
    if (route.view === "settings") applySettingsRoute(route);
    showView(route.view, { updateHash: false });
    if (route.view === "review") {
      if (route.mistakeId) {
        openReview(route.mistakeId, { updateHash: false });
      } else {
        loadNextReview();
      }
    } else if (route.view === "feedback") {
      loadFeedback().catch((error) => showToast(error.message, true));
    } else if (route.view === "chinese" || route.view === "english") {
      loadVocabModule(route.view).catch((error) =>
        showToast(error.message, true)
      );
    } else if (route.view === "settings") {
      loadSettings().catch((error) => showToast(error.message, true));
    } else if (route.view === "scan") {
      if (route.scanId) {
        loadQuestionScan(route.scanId).catch((error) =>
          showToast(error.message, true)
        );
      } else if (state.scanTask) {
        renderQuestionScan(state.scanTask);
      } else {
        resetQuestionScan();
      }
    }
  });

  document.addEventListener("fullscreenchange", () => {
    if (state.reviewFocusMode && !document.fullscreenElement) {
      exitReviewFocus({ skipFullscreenExit: true });
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#student-switcher-menu")?.hidden) {
      event.preventDefault();
      closeStudentSwitcher({ restoreFocus: true });
      return;
    }
    if (
      event.key === "Escape" &&
      state.reviewFocusMode &&
      !document.fullscreenElement
    ) {
      event.preventDefault();
      exitReviewFocus();
      return;
    }
    if (event.key === "Escape" && state.cropEditor) {
      event.preventDefault();
      cancelCropEditor();
      return;
    }
    if (event.key === "Escape") closeSidebar({ restoreFocus: true });
  });
}

async function init() {
  $("#today-label").textContent = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short"
  }).format(new Date());
  bindEvents();
  try {
    await loadBootstrap();
    await loadFamilyContext({ silent: true });
    const refresh = await refreshAll();
    if (!refresh.ok) {
      showToast("部分页面数据加载失败，请刷新重试。", true);
    }
    const initialRoute = readRoute();
    if (initialRoute.view === "settings") applySettingsRoute(initialRoute);
    showView(initialRoute.view, { updateHash: false });
    loadVocabAudioManifest();
    if (initialRoute.view === "review") {
      if (initialRoute.mistakeId) {
        await openReview(initialRoute.mistakeId, { updateHash: false });
      } else {
        await loadNextReview();
      }
    } else if (initialRoute.view === "settings") {
      await loadSettings();
    } else if (
      initialRoute.view === "chinese" ||
      initialRoute.view === "english"
    ) {
      await loadVocabModule(initialRoute.view);
    } else if (initialRoute.view === "scan" && initialRoute.scanId) {
      await loadQuestionScan(initialRoute.scanId);
    }
  } catch (error) {
    showToast(`页面初始化失败：${error.message}`, true);
    $("#priority-content").replaceChildren(
      createElement("div", "priority-empty", "暂时无法连接学习服务，请刷新页面重试。")
    );
  }
}

init();
