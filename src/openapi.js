/**
 * OpenAPI 3.1 contract for the learning-data HTTP API.
 *
 * The document is generated per request so the advertised server origin
 * matches the deployment that served it, including reverse proxies.
 */

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const anyOfNullable = (schema) => ({ anyOf: [schema, { type: "null" }] });

const questionSubjectSchema = {
  type: "string",
  enum: ["math", "chinese", "english"],
  description: "学科；题库读写必须显式指定，不会默认使用数学。"
};

const jsonContent = (schema, example) => ({
  content: {
    "application/json": {
      schema,
      ...(example === undefined ? {} : { example })
    }
  }
});

const jsonResponse = (description, schema, example) => ({
  description,
  ...jsonContent(schema, example)
});

const errorResponse = (description, example) =>
  jsonResponse(description, ref("Error"), example);

const binaryResponse = (description, mimeType) => ({
  description,
  content: {
    [mimeType]: {
      schema: { type: "string", format: "binary" }
    }
  }
});

const requestBody = (
  schema,
  {
    description = "请求体",
    required = true,
    example,
    contentType = "application/json"
  } = {}
) => ({
  required,
  description,
  content: {
    [contentType]: {
      schema,
      ...(example === undefined ? {} : { example })
    }
  }
});

const idParameter = (description = "资源编号") => ({
  name: "id",
  in: "path",
  required: true,
  description,
  schema: { type: "integer", minimum: 1 }
});

const questionSubjectQueryParameter = {
  name: "subject",
  in: "query",
  required: true,
  description: "学科；缺失返回 QUESTION_SUBJECT_REQUIRED。",
  schema: questionSubjectSchema
};

const mistakeIdPathParameter = {
  name: "mistakeId",
  in: "path",
  required: true,
  description: "错题编号",
  schema: { type: "integer", minimum: 1 }
};

const idempotencyKeyParameter = (
  description = "幂等键；同一键重复提交返回首次结果"
) => ({
  name: "Idempotency-Key",
  in: "header",
  required: true,
  description,
  schema: { type: "string", minLength: 1, maxLength: 200 }
});

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: { type: "string", description: "可直接展示给调用方的错误说明" },
    code: {
      type: ["string", "null"],
      description: "稳定错误码；路由不存在时为 ROUTE_NOT_FOUND"
    }
  },
  additionalProperties: true,
  example: { error: "没有找到这道错题", code: "MISTAKE_NOT_FOUND" }
};

const attachmentCropSchema = {
  type: "object",
  properties: {
    x: { type: "integer", minimum: 0 },
    y: { type: "integer", minimum: 0 },
    width: { type: "integer", minimum: 1 },
    height: { type: "integer", minimum: 1 },
    rotation: { type: "integer", enum: [0, 90, 180, 270] },
    sourceWidth: { type: "integer", minimum: 1 },
    sourceHeight: { type: "integer", minimum: 1 },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: true
};

const attachmentSchema = {
  type: "object",
  required: [
    "id",
    "kind",
    "assetRole",
    "mimeType",
    "byteSize",
    "width",
    "height",
    "url",
    "hasCrop",
    "createdAt"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    kind: {
      type: "string",
      enum: ["question", "part", "draft", "answer"],
      description: "图片用途"
    },
    assetRole: {
      type: "string",
      enum: ["content", "ocr_evidence"],
      default: "content",
      description:
        "图片内容角色。content 是上传或用户确认的正式题图/附件，可进入题面与学习快照；ocr_evidence 是 OCR 自动生成的来源追溯图，只通过单题详情的 ocrEvidence 返回，不进入普通附件、题面结构、学习任务快照或墨水屏图片。"
    },
    mimeType: {
      type: "string",
      enum: ["image/jpeg", "image/png", "image/webp"]
    },
    byteSize: { type: "integer", minimum: 1 },
    width: { type: "integer", minimum: 1 },
    height: { type: "integer", minimum: 1 },
    url: { type: "string", description: "兼容字段；默认读取展示图" },
    displayUrl: {
      type: "string",
      description: "带缓存版本号的展示地址；有裁剪时指向裁剪图"
    },
    originalUrl: { type: "string", description: "原图读取地址" },
    hasCrop: { type: "boolean" },
    crop: { anyOf: [attachmentCropSchema, { type: "null" }] },
    createdAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false,
  example: {
    id: 12,
    kind: "question",
    assetRole: "content",
    mimeType: "image/jpeg",
    byteSize: 348210,
    width: 1600,
    height: 1200,
    url: "/api/attachments/12",
    displayUrl: "/api/attachments/12?variant=original&v=2026-11-17T08%3A00%3A00.000Z",
    originalUrl: "/api/attachments/12?variant=original",
    hasCrop: false,
    crop: null,
    createdAt: "2026-11-17T08:00:00.000Z"
  }
};

const mistakePartInputSchema = {
  type: "object",
  required: ["acceptedAnswers"],
  properties: {
    label: { type: "string", maxLength: 200, description: "小问标签，如“（1）”" },
    prompt: { type: "string", maxLength: 2000, description: "小问题干" },
    studentAnswer: { type: "string", maxLength: 1000 },
    answerType: {
      type: "string",
      enum: ["auto", "text", "number", "fraction", "percent", "ratio"],
      default: "auto"
    },
    comparisonRule: {
      type: "string",
      enum: ["auto", "exact", "numeric", "ratio", "text"],
      default: "auto"
    },
    calculationLayout: {
      ...anyOfNullable({
        type: "string",
        enum: ["horizontal", "vertical", "stepwise"]
      }),
      description:
        "计算题小问的展示形式；空值沿用题目级 calculationLayout。非计算题必须为空。"
    },
    knowledgePoint: { type: "string", maxLength: 100 },
    hint: { type: "string", maxLength: 2000 },
    explanation: { type: "string", maxLength: 3000 },
    acceptedAnswers: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 1000 },
      description: "可接受的正确答案变体；保存时至少一个"
    }
  },
  additionalProperties: false
};

const mistakePartSchema = {
  type: "object",
  properties: {
    id: { type: "integer" },
    partNo: { type: "integer", minimum: 1 },
    label: { type: "string" },
    prompt: { type: "string" },
    studentAnswer: { type: "string" },
    answerType: { type: "string" },
    comparisonRule: { type: "string" },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    knowledgePoint: { type: "string" },
    hint: { type: "string", description: "仅带解答权限的读取返回" },
    explanation: { type: "string", description: "仅带解答权限的读取返回" },
    acceptedAnswers: {
      type: "array",
      items: { type: "string" },
      description: "仅带解答权限的读取返回"
    }
  },
  additionalProperties: true
};

const mistakeSchema = {
  type: "object",
  required: [
    "id",
    "subject",
    "question",
    "status",
    "revision",
    "createdAt",
    "updatedAt"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    subject: questionSubjectSchema,
    question: { type: "string", description: "题目文字；纯图片题可能为空" },
    studentAnswer: { type: "string", description: "原始作答" },
    knowledgePoint: { type: "string" },
    textbookId: { type: ["integer", "null"] },
    curriculumPointId: { type: ["integer", "null"] },
    curriculumStatus: {
      type: "string",
      enum: ["mapped", "unmapped", "legacy"],
      description: "当前教材映射状态"
    },
    errorType: { type: "string" },
    revision: {
      type: "integer",
      minimum: 1,
      description: "内容修订号，修改题目会增加"
    },
    status: {
      type: "string",
      enum: ["new", "practicing", "relearning", "mastered"]
    },
    consecutiveCorrect: { type: "integer", minimum: 0 },
    attemptCount: { type: "integer", minimum: 0 },
    dueAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    lastReviewedAt: { type: ["string", "null"], format: "date-time" },
    correctAnswer: {
      type: "string",
      description: "仅创建、修改或编辑会话读取返回"
    },
    analysis: {
      type: "string",
      description: "仅创建、修改或编辑会话读取返回"
    },
    hint: { type: "string", description: "仅创建、修改或编辑会话读取返回" },
    methodSteps: {
      type: "array",
      items: { type: "string" },
      description: "仅创建、修改或编辑会话读取返回"
    },
    commonErrors: {
      type: "array",
      items: { type: "string" },
      description: "仅创建、修改或编辑会话读取返回"
    },
    diagnosis: {
      type: "string",
      description: "仅创建、修改或编辑会话读取返回"
    },
    parts: { type: "array", items: ref("MistakePart") },
    partCount: { type: "integer", minimum: 0 },
    attachments: { type: "array", items: ref("Attachment") },
    reviewSessionId: {
      type: "string",
      description: "创建错题、复习下一题和复习详情接口返回的会话编号"
    }
  },
  additionalProperties: true,
  example: {
    id: 1,
    subject: "math",
    question: "一件商品原价 240 元，先涨价 20%，再降价 20%。现在的价格是多少元？",
    studentAnswer: "240元",
    knowledgePoint: "百分数",
    textbookId: 1,
    curriculumPointId: 7,
    curriculumStatus: "mapped",
    errorType: "单位“1”找错",
    revision: 1,
    status: "new",
    consecutiveCorrect: 0,
    attemptCount: 0,
    dueAt: "2026-11-17T07:19:04.22Z",
    createdAt: "2026-11-17T07:19:04.22Z",
    updatedAt: "2026-11-17T07:19:04.22Z",
    lastReviewedAt: null,
    parts: [
      {
        id: 1,
        partNo: 1,
        label: "",
        prompt: "",
        studentAnswer: "240元",
        answerType: "auto",
        comparisonRule: "auto",
        knowledgePoint: "百分数"
      }
    ],
    partCount: 1,
    attachments: []
  }
};

const diagnosisSchema = {
  type: "object",
  description:
    "诊断结果。source 为 rules 时表示本地可解释规则降级，不代表外部模型调用成功。",
  properties: {
    knowledgePoint: { type: "string" },
    errorType: { type: "string" },
    errorStep: { type: "string" },
    missingConcept: { type: "string" },
    initialHint: { type: "string" },
    hint: { type: "string" },
    confidence: { type: ["number", "null"], minimum: 0, maximum: 1 },
    evidence: { type: "array", items: { type: "string" } },
    knowledgeSources: { type: "array", items: { type: "string" } },
    partAnalyses: {
      type: "array",
      items: { type: "object", additionalProperties: true }
    },
    diagnosis: { type: "string" },
    methodSteps: { type: "array", items: { type: "string" } },
    commonErrors: { type: "array", items: { type: "string" } },
    source: { type: "string", enum: ["llm", "rules"] },
    fallbackReason: { type: ["string", "null"] },
    provider: { type: "string" },
    model: { type: "string" },
    promptVersion: { type: "string" },
    agentRunId: { type: ["integer", "null"] },
    contextHash: {
      type: "string",
      description:
        "POST /api/diagnose 返回；保存错题时通过 diagnosis.contextHash 绑定题目"
    }
  },
  additionalProperties: true,
  example: {
    knowledgePoint: "百分数",
    errorType: "计算或关系判断错误",
    initialHint: "先把“谁比谁多或少百分之几”改写成数量关系。",
    hint: "先把“谁比谁多或少百分之几”改写成数量关系。",
    confidence: 0.5,
    evidence: ["使用本地可解释规则进行降级诊断。"],
    knowledgeSources: [],
    diagnosis: "初步归因：计算或关系判断错误。",
    methodSteps: ["圈出单位“1”，标出对应量和比较量。"],
    commonErrors: ["单位“1”找错"],
    source: "rules",
    provider: "rules",
    model: "",
    promptVersion: "",
    agentRunId: 1,
    contextHash:
      "c451397681a0a0212026d4afc1e3b8630d6da198f57f7f075b8330279d1bc19f"
  }
};

const attemptResultSchema = {
  type: "object",
  required: ["attemptId", "correct", "outcome", "nextStatus"],
  properties: {
    attemptId: { type: "integer", minimum: 1 },
    independent: { type: ["boolean", "null"] },
    hintLevel: { type: "integer", minimum: 0, maximum: 4 },
    linkedHintCount: { type: "integer", minimum: 0 },
    correct: { type: "boolean" },
    mastered: { type: "boolean" },
    previousStatus: { type: "string" },
    nextStatus: { type: "string" },
    statusChanged: { type: "boolean" },
    evidenceType: { type: "string" },
    intervalDays: { type: "integer", minimum: 0 },
    reviewReason: { type: "string" },
    reviewScheduleId: { type: "integer" },
    feedback: { type: "string" },
    answer: { type: "string", description: "正确答案" },
    analysis: { type: "string" },
    hint: { type: "string" },
    methodSteps: { type: "array", items: { type: "string" } },
    commonErrors: { type: "array", items: { type: "string" } },
    diagnosis: { type: "string" },
    nextReviewAt: { type: "string", format: "date-time" },
    policyVersion: { type: "string" },
    independentEvidence: { type: "boolean" },
    usedHint: { type: "boolean" },
    partResults: {
      type: "array",
      items: {
        type: "object",
        properties: {
          partId: { type: "integer" },
          partNo: { type: "integer" },
          label: { type: "string" },
          prompt: { type: "string" },
          rawAnswer: { type: "string" },
          outcome: {
            type: "string",
            enum: ["correct", "partial", "incorrect"]
          },
          acceptedAnswers: { type: "array", items: { type: "string" } }
        },
        additionalProperties: true
      }
    },
    correctPartCount: { type: "integer", minimum: 0 },
    totalPartCount: { type: "integer", minimum: 0 },
    outcome: { type: "string", enum: ["correct", "partial", "incorrect"] },
    mistake: ref("Mistake"),
    finalAnswerAssessment: { type: "string" },
    stepAssessment: {
      type: "array",
      items: { type: "object", additionalProperties: true }
    },
    firstError: { type: "string" },
    masteryEvidence: { type: "array", items: { type: "string" } },
    evaluationSource: { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    agentRunId: { type: ["integer", "null"] }
  },
  additionalProperties: true
};

const hintResultSchema = {
  type: "object",
  required: ["level", "title", "content"],
  properties: {
    level: { type: "integer", minimum: 1, maximum: 4 },
    title: { type: "string" },
    content: { type: "string" },
    guidingQuestions: { type: "array", items: { type: "string" } },
    sources: { type: "array", items: { type: "string" } },
    source: { type: "string" },
    hintEventId: { type: "integer" },
    provider: { type: "string" },
    model: { type: "string" },
    promptVersion: { type: "string" },
    agentRunId: { type: ["integer", "null"] }
  },
  additionalProperties: true,
  example: {
    level: 1,
    title: "先观察题目",
    content: "先把“谁比谁多或少百分之几”改写成数量关系。",
    guidingQuestions: ["题目最终要求的是什么？", "哪两个数量之间存在关系？"],
    sources: ["local_rule_hint"],
    source: "rules",
    hintEventId: 1,
    provider: "rules",
    model: "",
    promptVersion: "",
    agentRunId: 3
  }
};

const followUpResultSchema = {
  type: "object",
  required: ["title", "content"],
  properties: {
    title: { type: "string" },
    content: { type: "string" },
    suggestedNextStep: { type: "string" },
    sources: { type: "array", items: { type: "string" } },
    source: { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    promptVersion: { type: "string" },
    agentRunId: { type: ["integer", "null"] }
  },
  additionalProperties: true
};

const textbookSchema = {
  type: "object",
  required: ["id", "textbookKey", "editionKey", "displayName", "selectable"],
  properties: {
    id: { type: "integer", minimum: 1 },
    textbookKey: { type: "string" },
    editionKey: { type: "string", examples: ["renjiao", "beishida-2024"] },
    publisher: { type: "string" },
    edition: { type: "string" },
    grade: { type: "integer" },
    semester: { type: "string", enum: ["upper", "lower", "full"] },
    subject: { type: "string", enum: ["math", "chinese", "english"] },
    displayName: { type: "string" },
    selectable: { type: "boolean" },
    reviewStatus: { type: "string" },
    sourceKey: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: true
};

const studentSchema = {
  type: "object",
  required: ["id", "name", "grade"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    grade: { type: "integer" },
    familyId: { type: "integer", minimum: 1 },
    status: { type: "string", enum: ["active", "archived"] },
    textbookId: { type: ["integer", "null"] },
    textbookSelectedAt: { type: ["string", "null"], format: "date-time" },
    textbook: { anyOf: [ref("Textbook"), { type: "null" }] }
  },
  additionalProperties: true
};

const familySchema = {
  type: "object",
  required: ["id", "name", "status"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    status: { type: "string", enum: ["active", "disabled", "archived"] },
    timezone: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const familyUserSchema = {
  type: "object",
  required: ["id", "familyId", "loginName", "role", "status"],
  properties: {
    id: { type: "integer", minimum: 1 },
    familyId: { type: "integer", minimum: 1 },
    loginName: { type: "string" },
    role: { type: "string", enum: ["owner", "member"] },
    status: { type: "string", enum: ["active", "disabled"] },
    lastLoginAt: { type: ["string", "null"], format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const familyQuotaSchema = {
  type: "object",
  required: ["familyId", "maxChildren", "maxDevices"],
  properties: {
    familyId: { type: "integer", minimum: 1 },
    maxChildren: { type: "integer", minimum: 1 },
    maxDevices: { type: "integer", minimum: 1 },
    updatedByType: { type: "string" },
    updatedById: { type: ["integer", "null"] },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const questionBankQuestionSummarySchema = {
  type: "object",
  required: ["id", "scope", "status", "subject"],
  properties: {
    id: { type: "integer", minimum: 1 },
    scope: { type: "string", enum: ["public", "family"] },
    ownerFamilyId: { type: ["integer", "null"] },
    status: { type: "string", enum: ["draft", "reviewing", "published", "retired"] },
    currentVersionId: { type: ["integer", "null"] },
    currentVersionNo: { type: ["integer", "null"] },
    subject: questionSubjectSchema,
    grade: { type: ["integer", "null"] },
    textbookAlignments: { type: "array", items: { type: "object", additionalProperties: true } },
    contentTags: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const questionBankQuestionSchema = {
  type: "object",
  required: ["id", "scope", "status", "subject"],
  properties: {
    id: { type: "integer", minimum: 1 },
    scope: { type: "string", enum: ["public", "family"] },
    ownerFamilyId: { type: ["integer", "null"] },
    status: { type: "string", enum: ["draft", "reviewing", "published", "retired"] },
    currentVersionId: { type: ["integer", "null"] },
    originQuestionId: { type: ["integer", "null"] },
    originVersionId: { type: ["integer", "null"] },
    subject: questionSubjectSchema,
    grade: { type: ["integer", "null"] },
    textbookAlignments: { type: "array", items: { type: "object", additionalProperties: true } },
    contentTags: { type: "array", items: { type: "string" } },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    currentVersion: anyOfNullable({
      type: "object",
      required: ["id", "versionNo", "content"],
      properties: {
        id: { type: "integer", minimum: 1 },
        versionNo: { type: "integer", minimum: 1 },
        content: { type: "object", additionalProperties: true },
        contentHash: { type: "string" },
        publishedAt: { type: "string", format: "date-time" },
        publishedByType: { type: "string" },
        publishedById: { type: ["integer", "null"] }
      },
      additionalProperties: false
    })
  },
  additionalProperties: false
};

const curriculumPointSchema = {
  type: "object",
  required: ["id", "textbookId", "unitId", "name", "slug"],
  properties: {
    id: { type: "integer", minimum: 1 },
    textbookId: { type: "integer", minimum: 1 },
    unitId: { type: "integer", minimum: 1 },
    unitNo: { type: "integer" },
    unitTitle: { type: "string" },
    teachingUnitNo: { type: ["integer", "null"] },
    name: { type: "string" },
    slug: { type: "string" },
    aliases: { type: "array", items: { type: "string" } },
    semanticKeys: { type: "array", items: { type: "string" } },
    sourceKnowledgeSlug: { type: "string" },
    position: { type: "integer" },
    reviewStatus: { type: "string" },
    sourceKey: { type: "string" },
    contentVersion: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: true
};

const curriculumSchema = {
  type: "object",
  properties: {
    student: ref("Student"),
    currentTextbook: anyOfNullable(ref("Textbook")),
    textbooks: { type: "array", items: ref("Textbook") },
    allTextbooks: { type: "array", items: ref("Textbook") },
    mappingVersion: { type: "string" },
    units: { type: "array", items: { type: "object", additionalProperties: true } },
    knowledgePoints: {
      type: "array",
      items: ref("CurriculumPoint")
    }
  },
  additionalProperties: true
};

const bootstrapSchema = {
  type: "object",
  properties: {
    student: ref("Student"),
    knowledgePoints: { type: "array", items: ref("CurriculumPoint") },
    currentTextbook: anyOfNullable(ref("Textbook")),
    textbooks: { type: "array", items: ref("Textbook") },
    mappingVersion: { type: "string" }
  },
  additionalProperties: true
};

const curriculumSwitchPreviewSchema = {
  type: "object",
  description:
    "教材切换预演结果。confirm 前不写入数据；previewToken 用于执行阶段校验预演是否过期。",
  required: ["previewToken", "mappingVersion", "summary", "items"],
  properties: {
    previewToken: { type: "string" },
    alreadyCurrent: { type: "boolean" },
    mappingVersion: { type: "string" },
    student: { type: "object", additionalProperties: true },
    fromTextbook: ref("Textbook"),
    targetTextbook: ref("Textbook"),
    mappingTable: { type: "array", items: { type: "object", additionalProperties: true } },
    items: {
      type: "array",
      description: "逐题映射预演，包含自动/人工/未覆盖/冲突",
      items: { type: "object", additionalProperties: true }
    },
    summary: {
      type: "object",
      properties: {
        totalMistakes: { type: "integer" },
        affectedMistakes: { type: "integer" },
        autoMapped: { type: "integer" },
        needsConfirmation: { type: "integer" },
        unmapped: { type: "integer" },
        conflicts: { type: "integer" },
        attachments: { type: "integer" },
        attempts: { type: "integer" },
        hintEvents: { type: "integer" },
        masteryEvidence: { type: "integer" },
        activeReviews: { type: "integer" },
        historicalReportDays: { type: "integer" },
        statusCounts: { type: "object", additionalProperties: { type: "integer" } }
      },
      additionalProperties: true
    },
    affectedKnowledgePoints: {
      type: "array",
      items: { type: "object", additionalProperties: true }
    },
    impacts: { type: "object", additionalProperties: { type: "string" } }
  },
  additionalProperties: true,
  example: {
    previewToken: "d4ba3f0b09ebd1149f1939beee60cdc6670a19b6bed3f1b9283febf6edbb4113",
    alreadyCurrent: false,
    mappingVersion: "2026.11.15-v2",
    fromTextbook: { id: 1, displayName: "人教版六年级（上册/下册）" },
    targetTextbook: { id: 2, displayName: "人教版六年级上册" },
    summary: {
      totalMistakes: 5,
      affectedMistakes: 5,
      autoMapped: 4,
      needsConfirmation: 1,
      unmapped: 1,
      conflicts: 0,
      attachments: 0,
      attempts: 0,
      hintEvents: 0,
      masteryEvidence: 5,
      activeReviews: 5,
      historicalReportDays: 1
    },
    impacts: {
      mistakes: "仅更新当前教材关系；题目、答案和附件保留。",
      mastery: "掌握状态、连续答对次数和掌握证据保留，不清零。",
      reports: "历史日/周报按切换前教材快照保留，并标注“按当时教材”。"
    }
  }
};

const curriculumSwitchLogSchema = {
  type: "object",
  required: ["id", "studentId", "operation", "status", "items", "createdAt"],
  properties: {
    id: { type: "integer" },
    studentId: { type: "integer" },
    operation: { type: "string", enum: ["switch", "manual_resolve"] },
    fromTextbook: anyOfNullable(ref("Textbook")),
    toTextbook: anyOfNullable(ref("Textbook")),
    fromGrade: { type: ["integer", "null"] },
    fromSemester: { type: ["string", "null"] },
    toGrade: { type: ["integer", "null"] },
    toSemester: { type: ["string", "null"] },
    mappingVersion: { type: "string" },
    previewHash: { type: "string" },
    idempotencyKey: { type: "string" },
    actor: { type: "string" },
    confirmer: { type: "string" },
    status: { type: "string" },
    affectedCount: { type: "integer" },
    autoCount: { type: "integer" },
    manualCount: { type: "integer" },
    unmappedCount: { type: "integer" },
    conflictCount: { type: "integer" },
    result: { type: "object", additionalProperties: true },
    rollback: { type: "object", additionalProperties: true },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          mistakeId: { type: "integer" },
          beforeTextbookId: { type: ["integer", "null"] },
          afterTextbookId: { type: ["integer", "null"] },
          beforeCurriculumPointId: { type: ["integer", "null"] },
          afterCurriculumPointId: { type: ["integer", "null"] },
          beforeKnowledgePoint: { type: "string" },
          afterKnowledgePoint: { type: "string" },
          mappingStatus: { type: "string" },
          resolutionMode: { type: "string" },
          conflict: { type: "boolean" },
          unmapped: { type: "boolean" },
          detail: { type: "object", additionalProperties: true },
          createdAt: { type: "string", format: "date-time" }
        },
        additionalProperties: true
      }
    },
    createdAt: { type: "string", format: "date-time" }
  },
  additionalProperties: true
};

const unmappedCurriculumSchema = {
  type: "object",
  required: ["items", "targetPoints"],
  properties: {
    items: { type: "array", items: ref("Mistake") },
    targetPoints: { type: "array", items: ref("CurriculumPoint") }
  },
  additionalProperties: true
};

const extractionResultSchema = {
  type: "object",
  required: ["available", "requiresConfirmation"],
  properties: {
    available: { type: "boolean" },
    requiresConfirmation: { type: "boolean" },
    message: { type: "string" },
    text: { type: "string", description: "候选文字，必须由学生确认后才能保存" },
    confidence: { type: ["number", "null"] },
    provider: { type: "string" },
    model: { type: "string" },
    usedCrop: { type: "boolean", description: "是否只发送了裁剪区域" }
  },
  additionalProperties: true,
  example: {
    available: false,
    requiresConfirmation: true,
    message: "当前没有配置内部 OCR，可直接填写题目文字并使用图片保存。"
  }
};

const editSessionResultSchema = {
  type: "object",
  required: ["token", "expiresAt"],
  properties: {
    token: {
      type: "string",
      description: "放入 X-Edit-Session 请求头；单次使用，默认有效期 2 分钟"
    },
    expiresAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const updateResultSchema = {
  type: "object",
  required: [
    "mistakeId",
    "revision",
    "changedFields",
    "learningReset",
    "mistake"
  ],
  properties: {
    mistakeId: { type: "integer" },
    revision: { type: "integer" },
    changedFields: { type: "array", items: { type: "string" } },
    learningReset: {
      type: "boolean",
      description: "题目、答案等关键字段变化时是否重置掌握进度"
    },
    revisionBefore: { type: "integer" },
    revisionAfter: { type: "integer" },
    mistake: ref("Mistake")
  },
  additionalProperties: true
};

const masteryEvidenceSchema = {
  type: "object",
  required: ["mistakeId", "currentStatus", "schedule", "evidence"],
  properties: {
    mistakeId: { type: "integer" },
    currentStatus: { type: "string" },
    schedule: { type: ["object", "null"], additionalProperties: true },
    evidence: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          mistakeId: { type: "integer" },
          attemptId: { type: ["integer", "null"] },
          evidenceType: { type: "string" },
          ruleVersion: { type: "string" },
          independent: { type: ["boolean", "null"] },
          previousStatus: { type: "string" },
          nextStatus: { type: "string" },
          outcome: { type: "string" },
          consecutiveIndependentCorrect: { type: "integer" },
          reviewScheduleId: { type: ["integer", "null"] },
          reason: { type: "string" },
          detail: { type: "object", additionalProperties: true },
          attempt: { type: ["object", "null"], additionalProperties: true },
          createdAt: { type: "string", format: "date-time" }
        },
        additionalProperties: true
      }
    }
  },
  additionalProperties: true
};

const knowledgePointSummarySchema = {
  type: "object",
  required: ["id", "name", "total", "mastery"],
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    unitNo: { type: ["integer", "null"] },
    teachingUnitNo: { type: ["integer", "null"] },
    unitTitle: { type: "string" },
    unit: { type: "string" },
    textbookId: { type: ["integer", "null"] },
    textbookLabel: { type: "string" },
    reviewStatus: { type: "string" },
    mapped: { type: "boolean" },
    total: { type: "integer", minimum: 0 },
    new: { type: "integer", minimum: 0 },
    practicing: { type: "integer", minimum: 0 },
    relearning: { type: "integer", minimum: 0 },
    mastered: { type: "integer", minimum: 0 },
    mastery: { type: ["integer", "null"], minimum: 0, maximum: 100 }
  },
  additionalProperties: true,
  example: {
    id: 1,
    name: "分数乘除法",
    unitNo: 1,
    teachingUnitNo: 1,
    unitTitle: "六年级全册",
    unit: "人教版六年级（上册/下册） 第1单元 六年级全册",
    textbookId: 1,
    textbookLabel: "人教版六年级（上册/下册）",
    reviewStatus: "self_reviewed",
    mapped: true,
    total: 1,
    new: 1,
    practicing: 0,
    relearning: 0,
    mastered: 0,
    mastery: 10
  }
};

const knowledgeCardSchema = {
  type: "object",
  description: "可追溯知识卡片；chunks 与 sources 提供引用和覆盖依据。",
  required: ["id", "name", "slug", "chunks"],
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    slug: { type: "string" },
    aliases: { type: "array", items: { type: "string" } },
    unit: { type: "string" },
    textbookVersion: { type: "string" },
    prerequisites: { type: "array", items: { type: "string" } },
    keywords: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
    hint: { type: "string" },
    steps: { type: "array", items: { type: "string" } },
    commonErrors: { type: "array", items: { type: "string" } },
    contentVersion: { type: "string" },
    reviewStatus: { type: "string" },
    updatedAt: { type: "string", format: "date-time" },
    chunks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          key: { type: "string" },
          kind: { type: "string" },
          title: { type: "string" },
          content: { type: "string" },
          citation: { type: "string" },
          sourceKey: { type: "string" }
        },
        additionalProperties: true
      }
    },
    sources: { type: "array", items: { type: "object", additionalProperties: true } },
    citations: { type: "array", items: { type: "string" } }
  },
  additionalProperties: true
};

const knowledgeBaseSchema = {
  type: "object",
  required: ["stats", "cards"],
  properties: {
    stats: {
      type: "object",
      properties: {
        knowledgePoints: { type: "integer" },
        units: { type: "integer" },
        chunks: { type: "integer" },
        sources: { type: "integer" },
        reviewCounts: { type: "object", additionalProperties: { type: "integer" } },
        textbookVersion: { type: "string" },
        textbookId: { type: "integer" },
        contentVersion: { type: "string" }
      },
      additionalProperties: true
    },
    cards: { type: "array", items: ref("KnowledgeCard") }
  },
  additionalProperties: true
};

const knowledgeSearchSchema = {
  type: "object",
  required: ["query", "items", "count", "coverage"],
  properties: {
    query: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "knowledgePoint", "chunks", "citations", "score"],
        properties: {
          id: { type: "integer" },
          knowledgePoint: { type: "string" },
          slug: { type: "string" },
          unit: { type: "string" },
          aliases: { type: "array", items: { type: "string" } },
          summary: { type: "string" },
          essence: { type: "string" },
          hint: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
          commonErrors: { type: "array", items: { type: "string" } },
          chunks: { type: "array", items: { type: "object", additionalProperties: true } },
          citations: { type: "array", items: { type: "string" } },
          sources: { type: "array", items: { type: "object", additionalProperties: true } },
          score: { type: "number" },
          matchedBy: { type: "array", items: { type: "string" } }
        },
        additionalProperties: true
      }
    },
    count: { type: "integer", minimum: 0 },
    coverage: {
      type: "object",
      required: ["status", "note"],
      properties: {
        status: { type: "string", enum: ["covered", "not_covered"] },
        note: { type: "string" },
        bestScore: { type: "number" },
        matchedKnowledgePoints: { type: "array", items: { type: "string" } },
        sourceCount: { type: "integer" },
        citationCount: { type: "integer" }
      },
      additionalProperties: true
    }
  },
  additionalProperties: true
};

const dailyFeedbackSchema = {
  type: "object",
  description: "日总结。字段随反馈模块版本扩展，调用方应忽略未知字段。",
  properties: {
    kind: { type: "string", enum: ["daily"] },
    date: { type: "string", format: "date" },
    hasData: { type: "boolean" },
    insufficientData: { type: "boolean" },
    totals: { type: "object", additionalProperties: true },
    rates: { type: "object", additionalProperties: true },
    dependency: { type: "object", additionalProperties: true },
    masteryChanges: { type: "object", additionalProperties: true },
    knowledgePoints: { type: "array", items: { type: "object", additionalProperties: true } },
    parentReport: { type: "object", additionalProperties: true },
    textbookScope: { type: "object", additionalProperties: true }
  },
  additionalProperties: true
};

const weeklyFeedbackSchema = {
  type: "object",
  description: "周报。历史周报按当时教材快照保留，不追溯重算。",
  properties: {
    kind: { type: "string", enum: ["weekly"] },
    from: { type: "string", format: "date-time" },
    to: { type: "string", format: "date-time" },
    hasData: { type: "boolean" },
    insufficientData: { type: "boolean" },
    totals: { type: "object", additionalProperties: true },
    rates: { type: "object", additionalProperties: true },
    dependency: { type: "object", additionalProperties: true },
    masteryChanges: { type: "object", additionalProperties: true },
    knowledgePoints: { type: "array", items: { type: "object", additionalProperties: true } },
    parentReport: { type: "object", additionalProperties: true },
    dueCount: { type: "integer" },
    textbookScope: { type: "object", additionalProperties: true }
  },
  additionalProperties: true
};

const feedbackCalendarSchema = {
  type: "object",
  description: "按 Asia/Shanghai 自然月聚合的打卡日历；不含答案或提示正文。",
  required: ["month", "today", "days", "summary"],
  additionalProperties: false,
  properties: {
    month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
    today: { type: "string", format: "date" },
    days: {
      type: "array",
      items: {
        type: "object",
        required: [
          "date",
          "completedCount",
          "correctCount",
          "attemptCount",
          "hintCount",
          "hasActivity"
        ],
        additionalProperties: false,
        properties: {
          date: { type: "string", format: "date" },
          completedCount: { type: "integer", minimum: 0 },
          correctCount: { type: "integer", minimum: 0 },
          attemptCount: { type: "integer", minimum: 0 },
          hintCount: { type: "integer", minimum: 0 },
          hasActivity: { type: "boolean" }
        }
      }
    },
    summary: {
      type: "object",
      required: ["checkInDays", "completedCount", "correctCount"],
      additionalProperties: false,
      properties: {
        checkInDays: { type: "integer", minimum: 0 },
        completedCount: { type: "integer", minimum: 0 },
        correctCount: { type: "integer", minimum: 0 }
      }
    }
  }
};

const feedbackDaySchema = {
  type: "object",
  description:
    "按 Asia/Shanghai 自然日聚合的完成明细；同题多次作答合并为一行，不返回答案或提示正文。",
  required: ["date", "summary", "items"],
  additionalProperties: false,
  properties: {
    date: { type: "string", format: "date" },
    summary: {
      type: "object",
      required: [
        "completedCount",
        "attemptCount",
        "correctCount",
        "needsCorrectionCount"
      ],
      additionalProperties: false,
      properties: {
        completedCount: { type: "integer", minimum: 0 },
        attemptCount: { type: "integer", minimum: 0 },
        correctCount: { type: "integer", minimum: 0 },
        needsCorrectionCount: { type: "integer", minimum: 0 }
      }
    },
    items: {
      type: "array",
      items: {
        type: "object",
        required: [
          "mistakeId",
          "question",
          "knowledgePoint",
          "unitTitle",
          "teachingUnitNo",
          "unitMapped",
          "attemptCount",
          "hintCount",
          "lastOutcome",
          "lastAt"
        ],
        additionalProperties: false,
        properties: {
          mistakeId: { type: "integer", minimum: 1 },
          question: { type: "string" },
          knowledgePoint: { type: "string" },
          unitTitle: { type: "string" },
          teachingUnitNo: anyOfNullable({ type: "integer", minimum: 1 }),
          unitMapped: { type: "boolean" },
          attemptCount: { type: "integer", minimum: 1 },
          hintCount: { type: "integer", minimum: 0 },
          lastOutcome: {
            type: "string",
            enum: ["correct", "partial", "incorrect", "ungraded"]
          },
          lastAt: { type: "string", format: "date-time" }
        }
      }
    }
  }
};

const dashboardSchema = {
  type: "object",
  required: ["stats", "nextReview", "recent"],
  properties: {
    stats: {
      type: "object",
      properties: {
        total: { type: "integer" },
        new: { type: "integer" },
        practicing: { type: "integer" },
        mastered: { type: "integer" },
        relearning: { type: "integer" },
        due: { type: "integer" }
      },
      additionalProperties: false
    },
    nextReview: { anyOf: [ref("Mistake"), { type: "null" }] },
    recent: { type: "array", items: ref("Mistake") }
  },
  additionalProperties: true
};

const operationsMetricsSchema = {
  type: "object",
  required: ["generatedAt", "period", "llm", "tools", "agentRuns", "diagnoses", "cost"],
  properties: {
    generatedAt: { type: "string", format: "date-time" },
    period: {
      type: "object",
      properties: {
        from: { type: "string", format: "date-time" },
        to: { type: "string", format: "date-time" }
      },
      additionalProperties: false
    },
    llm: {
      type: "object",
      additionalProperties: true,
      properties: {
        calls: { type: "integer" },
        succeeded: { type: "integer" },
        failed: { type: "integer" },
        inputTokens: { type: "integer" },
        outputTokens: { type: "integer" },
        averageLatencyMs: { type: ["number", "null"] },
        p50LatencyMs: { type: ["number", "null"] },
        p95LatencyMs: { type: ["number", "null"] }
      }
    },
    tools: { type: "object", additionalProperties: true },
    agentRuns: { type: "object", additionalProperties: true },
    diagnoses: { type: "object", additionalProperties: true },
    cost: { type: "object", additionalProperties: true }
  },
  additionalProperties: true
};

const toolSchema = {
  type: "object",
  required: ["name", "description", "permission", "requiresIdempotencyKey"],
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    permission: { type: "string", enum: ["read", "draft_write", "write", "execute"] },
    requiresIdempotencyKey: { type: "boolean" },
    timeoutMs: { type: "integer" },
    inputSchema: { type: "object", additionalProperties: true },
    outputSchema: { type: "object", additionalProperties: true }
  },
  additionalProperties: true
};

const aiStatusSchema = {
  type: "object",
  required: ["configured", "fallback"],
  properties: {
    configured: { type: "boolean" },
    provider: { type: "string" },
    model: { type: "string" },
    timeoutMs: { type: "integer" },
    maxRetries: { type: "integer" },
    maxInputChars: { type: "integer" },
    rateLimitPerMinute: { type: "integer" },
    maxOutputTokens: { type: "integer" },
    temperature: { type: "number" },
    stream: { type: "boolean" },
    configurationErrors: { type: "array", items: { type: "string" } },
    fallback: { type: "string", enum: ["local_rules"] },
    promptVersion: { type: "string" }
  },
  additionalProperties: true
};

const healthSchema = {
  type: "object",
  required: ["ok", "schemaVersion", "toolCount"],
  properties: {
    ok: { type: "boolean" },
    schemaVersion: { type: "integer" },
    toolCount: { type: "integer" }
  },
  additionalProperties: false
};

const deleteAllResultSchema = {
  type: "object",
  required: ["deleted", "total"],
  properties: {
    deleted: {
      type: "object",
      additionalProperties: { type: "integer" }
    },
    total: { type: "integer", minimum: 0 }
  },
  additionalProperties: true
};

const diagnosisPartInputSchema = {
  type: "object",
  properties: {
    label: { type: "string", maxLength: 200 },
    prompt: { type: "string", maxLength: 2000 },
    studentAnswer: { type: "string", maxLength: 1000 },
    answerType: {
      type: "string",
      enum: ["auto", "text", "number", "fraction", "percent", "ratio"]
    },
    comparisonRule: {
      type: "string",
      enum: ["auto", "exact", "numeric", "ratio", "text"]
    },
    knowledgePoint: { type: "string", maxLength: 100 },
    acceptedAnswers: { type: "array", items: { type: "string" } }
  },
  additionalProperties: false
};

const createMistakeInputSchema = {
  type: "object",
  required: ["subject"],
  description:
    "题目文字与 attachmentIds 至少提供一项；correctAnswer 与 parts 至少提供一项。",
  properties: {
    subject: questionSubjectSchema,
    questionType: {
      type: "string",
      enum: [
        "general",
        "calculation",
        "word_problem",
        "single_choice",
        "multiple_choice",
        "true_false",
        "fill_blank",
        "short_answer",
        "proof",
        "drawing",
        "composite"
      ],
      default: "general",
      description: "必须属于该学科允许的题型；语文、英语当前仅支持 general。"
    },
    calculationLayout: {
      ...anyOfNullable({
        type: "string",
        enum: ["horizontal", "vertical", "stepwise"]
      }),
      description: "仅计算题可设置。"
    },
    question: { type: "string", maxLength: 3000 },
    studentAnswer: { type: "string", maxLength: 1000 },
    correctAnswer: { type: "string", maxLength: 1000 },
    analysis: { type: "string", maxLength: 3000 },
    solutionSteps: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 2000 }
    },
    knowledgePoint: { type: "string", maxLength: 100 },
    errorType: { type: "string", maxLength: 100 },
    attachmentIds: {
      type: "array",
      maxItems: 6,
      items: { type: "integer", minimum: 1 },
      description: "先通过 POST /api/attachments 上传得到的图片编号"
    },
    parts: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: ref("MistakePartInput")
    },
    diagnosis: {
      allOf: [ref("Diagnosis")],
      description:
        "可选。将 /api/diagnose 的返回原样回传，且必须带 contextHash；题目或答案变化会导致 409。"
    }
  },
  additionalProperties: false,
  example: {
    subject: "math",
    questionType: "general",
    question: "一件商品原价 240 元，先涨价 20%，再降价 20%。现在的价格是多少元？",
    studentAnswer: "240元",
    correctAnswer: "230.4元",
    analysis: "涨价和降价对应的单位“1”不同。",
    knowledgePoint: "百分数",
    errorType: "单位“1”找错",
    attachmentIds: []
  }
};

const updateMistakeInputSchema = {
  type: "object",
  description: "只传需要修改的字段；所有字段均可选，但至少应传一个字段。",
  properties: {
    subject: {
      ...questionSubjectSchema,
      description: "若传入必须与原题一致；题目创建后不能修改学科。"
    },
    questionType: {
      type: "string",
      enum: [
        "general",
        "calculation",
        "word_problem",
        "single_choice",
        "multiple_choice",
        "true_false",
        "fill_blank",
        "short_answer",
        "proof",
        "drawing",
        "composite"
      ],
      description: "按原题学科校验；语文、英语当前仅支持 general。"
    },
    calculationLayout: {
      ...anyOfNullable({
        type: "string",
        enum: ["horizontal", "vertical", "stepwise"]
      }),
      description: "仅计算题可设置；改为其他题型时自动清空。"
    },
    question: { type: "string", maxLength: 3000 },
    studentAnswer: { type: "string", maxLength: 1000 },
    correctAnswer: { type: "string", maxLength: 1000 },
    analysis: { type: "string", maxLength: 3000 },
    solutionSteps: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 2000 }
    },
    knowledgePoint: { type: "string", maxLength: 100 },
    errorType: { type: "string", maxLength: 100 },
    attachmentIds: {
      type: "array",
      maxItems: 6,
      items: { type: "integer", minimum: 1 }
    },
    parts: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: ref("MistakePartInput")
    }
  },
  additionalProperties: false,
  example: {
    studentAnswer: "230.4元",
    analysis: "先算涨价后的价格，再算降价后的价格。"
  }
};

const diagnoseInputSchema = {
  type: "object",
  required: ["question"],
  properties: {
    question: { type: "string", maxLength: 3000 },
    studentAnswer: { type: "string" },
    correctAnswer: { type: "string" },
    analysis: { type: "string" },
    knowledgePoint: { type: "string", maxLength: 100 },
    errorType: { type: "string", maxLength: 100 },
    parts: {
      type: "array",
      maxItems: 20,
      items: ref("DiagnosisPartInput")
    }
  },
  additionalProperties: false,
  example: {
    question: "一件商品原价 240 元，先涨价 20%，再降价 20%。现在的价格是多少元？",
    studentAnswer: "240元",
    correctAnswer: "230.4元"
  }
};

const attemptInputSchema = {
  type: "object",
  properties: {
    answer: {
      type: "string",
      maxLength: 3000,
      description: "单小问作答；多小问请使用 answers"
    },
    answers: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        required: ["partId", "value"],
        properties: {
          partId: { type: "integer", minimum: 1 },
          value: { type: "string", maxLength: 3000 }
        },
        additionalProperties: false
      }
    },
    independent: {
      type: ["boolean", "null"],
      description: "是否独立完成；影响掌握度与提示依赖统计"
    },
    hintLevel: { type: "integer", minimum: 0, maximum: 4, default: 0 }
  },
  additionalProperties: false,
  example: {
    answer: "230.4元",
    independent: true,
    hintLevel: 0
  }
};

const hintInputSchema = {
  type: "object",
  required: ["level"],
  properties: {
    level: { type: "integer", minimum: 1, maximum: 4 },
    partId: { type: "integer", minimum: 1 }
  },
  additionalProperties: false,
  example: { level: 1 }
};

const followUpInputSchema = {
  type: "object",
  required: ["question"],
  properties: {
    question: { type: "string", maxLength: 2000 },
    hintLevel: { type: "integer", minimum: 0, maximum: 4, default: 1 },
    partId: { type: "integer", minimum: 1 }
  },
  additionalProperties: false,
  example: {
    question: "为什么要先算涨价后的价格？",
    hintLevel: 1
  }
};

const curriculumPreviewInputSchema = {
  type: "object",
  required: ["targetTextbookId"],
  properties: {
    targetTextbookId: { type: "integer", minimum: 1 }
  },
  additionalProperties: false,
  example: { targetTextbookId: 4 }
};

const curriculumExecuteInputSchema = {
  type: "object",
  required: ["targetTextbookId", "previewToken"],
  properties: {
    targetTextbookId: { type: "integer", minimum: 1 },
    previewToken: { type: "string", maxLength: 128 },
    mappingChoices: {
      type: "object",
      additionalProperties: {
        type: "integer",
        description: "源知识点编号到目标知识点编号的人工选择"
      }
    },
    confirmUnmapped: {
      type: "boolean",
      description: "确认接受“当前教材未覆盖/待归类”的结果"
    },
    actor: { type: "string", maxLength: 100 },
    confirmer: { type: "string", maxLength: 100 }
  },
  additionalProperties: false,
  example: {
    targetTextbookId: 4,
    previewToken: "替换为预演返回的 previewToken",
    mappingChoices: {},
    confirmUnmapped: false,
    actor: "家长",
    confirmer: "家长"
  }
};

const resolveCurriculumInputSchema = {
  type: "object",
  required: ["targetCurriculumPointId"],
  properties: {
    targetCurriculumPointId: { type: "integer", minimum: 1 },
    actor: { type: "string", maxLength: 100 },
    confirmer: { type: "string", maxLength: 100 }
  },
  additionalProperties: false,
  example: { targetCurriculumPointId: 21, actor: "家长", confirmer: "家长" }
};

const editSessionInputSchema = {
  type: "object",
  required: ["confirmed"],
  properties: {
    confirmed: { type: "boolean", enum: [true] },
    context: {
      type: "string",
      enum: ["mistake-library", "review"],
      default: "mistake-library"
    },
    reviewSessionId: {
      type: "string",
      description: "context=review 时用于确认本次作答已完成"
    }
  },
  additionalProperties: false,
  example: { confirmed: true, context: "mistake-library" }
};

const extractAttachmentInputSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
  example: {}
};

const questionScanRegionSchema = {
  type: "object",
  required: ["x", "y", "width", "height"],
  properties: {
    x: { type: "number", minimum: 0, maximum: 1 },
    y: { type: "number", minimum: 0, maximum: 1 },
    width: { type: "number", exclusiveMinimum: 0, maximum: 1 },
    height: { type: "number", exclusiveMinimum: 0, maximum: 1 }
  },
  additionalProperties: false,
  description: "候选在整张图片中的相对区域，坐标范围为 0～1。"
};

const questionSchema = {
  type: "object",
  required: [
    "id",
    "subject",
    "question",
    "knowledgePoint",
    "status",
    "questionType",
    "completenessStatus",
    "sourceStatus",
    "answerReviewStatus",
    "einkFitStatus",
    "categories",
    "tags"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    subject: questionSubjectSchema,
    question: { type: "string" },
    studentAnswer: { type: "string" },
    knowledgePoint: { type: "string" },
    textbookId: anyOfNullable({ type: "integer", minimum: 1 }),
    curriculumPointId: anyOfNullable({ type: "integer", minimum: 1 }),
    curriculumStatus: { type: "string" },
    errorType: { type: "string" },
    revision: { type: "integer", minimum: 1 },
    questionType: { type: "string" },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    groupId: anyOfNullable({ type: "integer", minimum: 1 }),
    groupPosition: anyOfNullable({ type: "integer", minimum: 1 }),
    groupTitle: { type: "string" },
    completenessStatus: {
      type: "string",
      enum: ["confirmed", "incomplete", "unknown"]
    },
    sourceStatus: { type: "string" },
    answerReviewStatus: { type: "string" },
    einkFitStatus: { type: "string" },
    status: { type: "string" },
    consecutiveCorrect: { type: "integer", minimum: 0 },
    attemptCount: { type: "integer", minimum: 0 },
    dueAt: anyOfNullable({ type: "string", format: "date-time" }),
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    lastReviewedAt: anyOfNullable({ type: "string", format: "date-time" }),
    categories: { type: "array", items: { type: "string" } },
    tags: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 20 }
    },
    contentUnits: { type: "array", items: { type: "object", additionalProperties: true } },
    options: { type: "array", items: { type: "object", additionalProperties: true } },
    sources: { type: "array", items: { type: "object", additionalProperties: true } },
    sourceRegions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          attachmentId: { type: "integer", minimum: 1 },
          pageNo: { type: "integer", minimum: 1 },
          region: ref("QuestionScanRegion"),
          candidateId: anyOfNullable({ type: "integer", minimum: 1 })
        },
        additionalProperties: true
      }
    },
    attachments: {
      type: "array",
      items: ref("Attachment"),
      description:
        "普通题面附件，只包含 assetRole=content 的正式题图；OCR 来源证据不混入此列表。"
    },
    ocrEvidence: {
      type: "array",
      items: ref("Attachment"),
      description:
        "仅单题详情接口返回的 OCR 自动切图，assetRole 恒为 ocr_evidence。只用于来源追溯，不按正式题图展示，也不进入学习任务、快照或墨水屏。"
    },
    imageDerivations: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "attachmentId", "type", "region", "createdAt"],
        properties: {
          id: { type: "integer", minimum: 1 },
          attachmentId: { type: "integer", minimum: 1 },
          type: { type: "string" },
          region: { type: "object", additionalProperties: true },
          createdAt: { type: "string", format: "date-time" }
        },
        additionalProperties: false
      },
      description:
        "正式内容图的派生记录，只返回对外的附件编号与区域元数据，不返回内部存储键。"
    }
  },
  additionalProperties: true,
  description:
    "题库兼容视图。attachments 只表示正式题图或题目附件；OCR 自动切图仅在单题详情通过 ocrEvidence 提供来源追溯。"
};

const candidateFailureSchema = {
  type: "object",
  required: [
    "code",
    "severity",
    "retryable",
    "target",
    "resolution",
    "message",
    "resolvedBy",
    "resolvedAt"
  ],
  properties: {
    code: { type: "string" },
    severity: { type: "string", enum: ["blocker", "warning"] },
    retryable: { type: "boolean" },
    target: { type: "object", additionalProperties: true },
    resolution: { type: "string" },
    message: { type: "string" },
    resolvedBy: anyOfNullable({ type: "string" }),
    resolvedAt: anyOfNullable({ type: "string", format: "date-time" })
  },
  additionalProperties: true
};

const questionScanPartSchema = {
  type: "object",
  required: [
    "partNo",
    "label",
    "prompt",
    "studentAnswer",
    "suggestedAnswer",
    "answerType",
    "confidence",
    "pendingReasons",
    "answerSource"
  ],
  properties: {
    partNo: { type: "integer", minimum: 1, maximum: 20 },
    label: { type: "string", maxLength: 50 },
    prompt: { type: "string", maxLength: 2000 },
    studentAnswer: { type: "string", maxLength: 2000 },
    suggestedAnswer: {
      type: "string",
      maxLength: 2000,
      description: "标准答案建议；等价答案用中文分号分隔"
    },
    answerType: {
      type: "string",
      enum: ["auto", "text", "number", "fraction", "percent", "ratio"]
    },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    confidence: anyOfNullable({ type: "number", minimum: 0, maximum: 1 }),
    pendingReasons: { type: "array", items: { type: "string" } },
    answerSource: {
      type: "string",
      enum: ["system_suggested", "user_confirmed"],
      description: "OCR 模型生成时标记为 system_suggested；用户修改后标记为 user_confirmed"
    },
    origin: {
      type: "string",
      enum: ["printed", "handwritten", "model", "user"]
    },
    suggestedAnswerOrigin: {
      type: "string",
      enum: ["model", "user"]
    },
    answerReviewStatus: {
      type: "string",
      enum: ["pending", "confirmed"]
    }
  },
  additionalProperties: false
};

const questionScanPartInputSchema = {
  type: "object",
  required: ["prompt", "studentAnswer", "suggestedAnswer", "answerType"],
  properties: {
    partNo: { type: "integer", minimum: 1, maximum: 20 },
    label: { type: "string", maxLength: 50 },
    prompt: { type: "string", maxLength: 2000 },
    studentAnswer: { type: "string", maxLength: 2000 },
    suggestedAnswer: { type: "string", maxLength: 2000 },
    answerType: {
      type: "string",
      enum: ["auto", "text", "number", "fraction", "percent", "ratio"]
    },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    confidence: anyOfNullable({ type: "number", minimum: 0, maximum: 1 }),
    pendingReasons: { type: "array", maxItems: 20, items: { type: "string" } },
    answerSource: {
      type: "string",
      enum: ["system_suggested", "user_confirmed"]
    }
  },
  additionalProperties: false
};

const questionScanCandidateSchema = {
  type: "object",
  required: [
    "id",
    "candidateNo",
    "status",
    "completenessStatus",
    "suspectedWrong",
    "answerPending",
    "selected",
    "manuallySelected",
    "text",
    "questionNo",
    "analysisStage",
    "questionType",
    "options",
    "studentAnswer",
    "solutionThought",
    "solutionSteps",
    "solutionPending",
    "answer",
    "suggestedAnswer",
    "parts",
    "pendingReasons",
    "sourceBlocks",
    "confidence",
    "region",
    "imageUrl",
    "importedQuestionId",
    "analysisStatus",
    "reviewStatus",
    "version",
    "pageNo",
    "failures",
    "unresolvedBlockerCount",
    "warningCount",
    "canConfirm",
    "canImport"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    candidateNo: { type: "integer", minimum: 1 },
    status: { type: "string", enum: ["ready", "failed", "excluded"] },
    completenessStatus: {
      type: "string",
      enum: ["complete", "incomplete", "unknown"]
    },
    suspectedWrong: { type: "boolean" },
    answerPending: { type: "boolean" },
    selected: {
      type: "boolean",
      description: "候选是否被选中；默认不选，残缺候选不会自动选中。"
    },
    manuallySelected: {
      type: "boolean",
      description: "是否由学生手动选择；快捷选择会保留手动项。"
    },
    text: { type: "string" },
    questionNo: {
      type: "integer",
      minimum: 1,
      description: "页面上可见的题号；看不清时使用阅读顺序编号。"
    },
    analysisStage: {
      type: "string",
      enum: ["discovered", "analyzed"],
      description:
        "多题扫描先返回 discovered 边界；用户勾选并逐题分析后变为 analyzed。"
    },
    questionType: {
      type: "string",
      enum: [
        "general",
        "calculation",
        "word_problem",
        "single_choice",
        "multiple_choice",
        "true_false",
        "fill_blank",
        "short_answer",
        "proof",
        "drawing",
        "composite"
      ]
    },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    options: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        properties: {
          position: { type: "integer", minimum: 1 },
          label: { type: "string" },
          text: { type: "string" },
          sourceBlockIds: {
            type: "array",
            items: { type: "string" }
          },
          pendingReasons: {
            type: "array",
            items: { type: "string" }
          }
        },
        additionalProperties: false
      }
    },
    studentAnswer: {
      type: "string",
      description: "各小问学生答案的兼容汇总"
    },
    solutionThought: {
      type: "string",
      description: "LLM 生成的整题解题思路。"
    },
    solutionSteps: {
      type: "array",
      maxItems: 20,
      items: { type: "string", maxLength: 2000 },
      description: "LLM 生成的有序解题步骤。"
    },
    solutionPending: {
      type: "boolean",
      description: "LLM 未返回完整思路或步骤时为 true。"
    },
    answer: {
      type: "string",
      description: "最终答案汇总，与各小问 suggestedAnswer 汇总一致。"
    },
    suggestedAnswer: {
      type: "string",
      description: "各小问标准答案建议的兼容汇总"
    },
    parts: {
      type: "array",
      minItems: 0,
      maxItems: 20,
      items: ref("QuestionScanPart"),
      description:
        "discovered 阶段为空，不提前分析小问；analyzed 阶段至少 1 个。"
    },
    pendingReasons: { type: "array", items: { type: "string" } },
    sourceBlocks: {
      type: "array",
      items: { type: "object", additionalProperties: true },
      description: "OCR 字块文字、原图坐标和置信度。"
    },
    confidence: anyOfNullable({ type: "number", minimum: 0, maximum: 1 }),
    region: ref("QuestionScanRegion"),
    recognitionError: { type: "string" },
    imageUrl: {
      type: "string",
      description: "候选区域裁剪图地址，返回 PNG 二进制。"
    },
    importedQuestionId: anyOfNullable({ type: "integer", minimum: 1 }),
    analysisStatus: {
      type: "string",
      enum: ["pending", "running", "succeeded", "failed"]
    },
    reviewStatus: {
      type: "string",
      enum: ["pending", "confirmed", "excluded"]
    },
    version: { type: "integer", minimum: 1 },
    pageNo: { type: "integer", minimum: 1 },
    reviewedBy: anyOfNullable({ type: "string" }),
    reviewedAt: anyOfNullable({ type: "string", format: "date-time" }),
    importedAt: anyOfNullable({ type: "string", format: "date-time" }),
    importBatchId: anyOfNullable({ type: "integer", minimum: 1 }),
    hasAnalysisRaw: { type: "boolean" },
    analysisVersion: { type: "string" },
    promptVersion: { type: "string" },
    ocrRunId: { type: "string" },
    failures: { type: "array", items: ref("CandidateFailure") },
    unresolvedBlockerCount: { type: "integer", minimum: 0 },
    warningCount: { type: "integer", minimum: 0 },
    canConfirm: { type: "boolean" },
    canImport: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const questionScanSchema = {
  type: "object",
  required: [
    "id",
    "subject",
    "status",
    "stage",
    "scanMode",
    "analysisStage",
    "candidateCount",
    "selectedCount",
    "analyzedCount",
    "selectedDiscoveredCount",
    "incompleteSelectedCount",
    "confirmedCount",
    "importableCount",
    "blockedCount",
    "progress",
    "error",
    "images",
    "candidates",
    "canAnalyze",
    "canImport",
    "importStage",
    "createdAt",
    "updatedAt",
    "expiresAt"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    subject: questionSubjectSchema,
    status: {
      type: "string",
      enum: [
        "queued",
        "processing",
        "ready",
        "partial",
        "failed",
        "cancelled",
        "expired"
      ],
      description:
        "queued/processing 为处理中；ready/partial/failed/cancelled/expired 为终态。"
    },
    storedStatus: { type: "string" },
    expired: { type: "boolean" },
    stage: {
      type: "string",
      enum: [
        "queued",
        "ocr",
        "grouping",
        "question_analysis",
        "evidence_validation",
        "content_validation",
        "complete"
      ]
    },
    error: anyOfNullable({
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { type: "string" },
        message: { type: "string" }
      },
      additionalProperties: false
    }),
    scanMode: {
      type: "string",
      enum: ["single", "multi"]
    },
    analysisStage: {
      type: "string",
      enum: ["empty", "discovered", "partially_analyzed", "analyzed"]
    },
    errorMessage: { type: "string" },
    candidateCount: { type: "integer", minimum: 0 },
    selectedCount: { type: "integer", minimum: 0 },
    analyzedCount: { type: "integer", minimum: 0 },
    selectedDiscoveredCount: { type: "integer", minimum: 0 },
    incompleteSelectedCount: { type: "integer", minimum: 0 },
    confirmedCount: { type: "integer", minimum: 0 },
    importableCount: { type: "integer", minimum: 0 },
    blockedCount: { type: "integer", minimum: 0 },
    progress: {
      type: "object",
      required: ["current", "total", "percent"],
      properties: {
        current: { type: "integer", minimum: 0 },
        total: { type: "integer", minimum: 1 },
        percent: { type: "integer", minimum: 0, maximum: 100 }
      },
      additionalProperties: true
    },
    scanner: {
      type: "object",
      properties: {
        provider: { type: "string" },
        model: { type: "string" },
        promptVersion: { type: "string" }
      },
      additionalProperties: false
    },
    ocr: {
      type: "object",
      properties: {
        provider: { type: "string" },
        model: { type: "string" },
        version: { type: "string" },
        runId: { type: "string" },
        blocks: {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }
      },
      additionalProperties: false
    },
    images: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          attachmentId: { type: "integer" },
          role: { type: "string" },
          position: { type: "integer" },
          mimeType: { type: "string" },
          byteSize: { type: "integer" },
          width: { type: "integer" },
          height: { type: "integer" },
          url: { type: "string" }
        },
        additionalProperties: false
      }
    },
    candidates: {
      type: "array",
      maxItems: 20,
      items: ref("QuestionScanCandidate")
    },
    canAnalyze: {
      type: "boolean",
      description: "是否至少有一道已勾选且尚未分析的边界候选。"
    },
    canImport: {
      type: "boolean",
      description:
        "是否至少有一道已选择、已完成分析且尚未导入的候选；多题扫描不能跳过分析直接导入。"
    },
    importStage: { type: "string", enum: ["ready"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
    expiresAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const questionListSchema = {
  type: "object",
  required: ["total", "questions"],
  properties: {
    total: { type: "integer", minimum: 0 },
    questions: { type: "array", items: ref("Question") }
  },
  additionalProperties: false
};

const questionGroupSchema = {
  type: "object",
  required: [
    "id",
    "subject",
    "title",
    "groupType",
    "questionCount",
    "questions",
    "createdAt",
    "updatedAt"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    subject: questionSubjectSchema,
    title: { type: "string" },
    groupType: {
      type: "string",
      enum: ["calculation_set", "reading_set", "general"]
    },
    sourceAttachmentId: anyOfNullable({ type: "integer", minimum: 1 }),
    questionCount: { type: "integer", minimum: 0 },
    questions: { type: "array", items: ref("Question") },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const createQuestionGroupInputSchema = {
  type: "object",
  required: ["subject"],
  properties: {
    subject: questionSubjectSchema,
    title: { type: "string", maxLength: 200 },
    groupType: {
      type: "string",
      enum: ["calculation_set", "reading_set", "general"],
      default: "general"
    },
    sourceAttachmentId: anyOfNullable({ type: "integer", minimum: 1 })
  },
  additionalProperties: false
};

const updateQuestionGroupInputSchema = {
  type: "object",
  properties: {
    title: { type: "string", maxLength: 200 },
    groupType: {
      type: "string",
      enum: ["calculation_set", "reading_set", "general"]
    }
  },
  additionalProperties: false
};

const addQuestionGroupItemsInputSchema = {
  type: "object",
  required: ["questionIds"],
  properties: {
    questionIds: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: { type: "integer", minimum: 1 }
    }
  },
  additionalProperties: false
};

const tagSummarySchema = {
  type: "object",
  required: ["name", "questionCount", "lastUsedAt"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 20 },
    questionCount: { type: "integer", minimum: 1 },
    lastUsedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const tagListSchema = {
  type: "object",
  required: ["total", "tags"],
  properties: {
    total: { type: "integer", minimum: 0 },
    tags: { type: "array", items: ref("TagSummary") }
  },
  additionalProperties: false
};

const setQuestionTagsInputSchema = {
  type: "object",
  required: ["tags"],
  properties: {
    tags: {
      type: "array",
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 20 }
    }
  },
  additionalProperties: false,
  example: { tags: ["期末复习", "易错题"] }
};

const createQuestionScanInputSchema = {
  type: "object",
  required: ["subject", "attachmentIds"],
  properties: {
    subject: {
      ...questionSubjectSchema,
      description: "本阶段 OCR 扫描只开放 math。"
    },
    attachmentIds: {
      type: "array",
      minItems: 1,
      maxItems: 1,
      items: { type: "integer", minimum: 1 },
      description: "首期只支持一张已上传的页面图片。"
    },
    scanMode: {
      type: "string",
      enum: ["single", "multi"],
      default: "single",
      description:
        "single 在后台完成单题 OCR+LLM；multi 在后台先识别题目边界，勾选后再逐题分析。"
    }
  },
  additionalProperties: false
};

const questionSubjectInputSchema = {
  type: "object",
  required: ["subject"],
  properties: {
    subject: {
      ...questionSubjectSchema,
      description: "本阶段 OCR 题框只开放 math。"
    }
  },
  additionalProperties: false,
  example: { subject: "math" }
};

const questionScanSelectionInputSchema = {
  type: "object",
  required: ["action"],
  properties: {
    action: {
      type: "string",
      enum: [
        "select_all",
        "select_wrong",
        "clear_all",
        "select_candidate",
        "unselect_candidate"
      ],
      description:
        "全选只选内容完整候选并保留手动项；全部错题只叠加完整且疑似错误项；取消全选会清空手动选择。"
    },
    candidateId: {
      type: "integer",
      minimum: 1,
      description: "单题选择/取消时必填。"
    }
  },
  additionalProperties: false
};

const updateQuestionScanCandidateInputSchema = {
  type: "object",
  required: ["expectedVersion"],
  properties: {
    expectedVersion: { type: "integer", minimum: 1 },
    text: { type: "string", maxLength: 5000 },
    questionType: {
      type: "string",
      enum: [
        "general",
        "calculation",
        "word_problem",
        "single_choice",
        "multiple_choice",
        "true_false",
        "fill_blank",
        "short_answer",
        "proof",
        "drawing",
        "composite"
      ]
    },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    solutionThought: { type: "string", maxLength: 4000 },
    solutionSteps: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 2000 }
    },
    studentAnswer: { type: "string", maxLength: 2000 },
    suggestedAnswer: { type: "string", maxLength: 2000 },
    parts: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: ref("QuestionScanPartInput")
    },
    options: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        required: ["label", "text"],
        properties: {
          label: { type: "string", maxLength: 20 },
          text: { type: "string", maxLength: 2000 }
        },
        additionalProperties: false
      }
    },
    region: ref("QuestionScanRegion"),
  },
  additionalProperties: false
};

const importQuestionScanInputSchema = {
  type: "object",
  required: ["candidateIds", "expectedVersions"],
  properties: {
    candidateIds: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "integer", minimum: 1 }
    },
    expectedVersions: {
      type: "object",
      additionalProperties: { type: "integer", minimum: 1 },
      description: "候选编号到当前 version 的映射。"
    },
    tags: {
      type: "array",
      maxItems: 5,
      items: { type: "string", minLength: 1, maxLength: 20 },
      description: "导入后合并到每道成功题目的自定义标签。"
    },
    questionGroupId: {
      type: "integer",
      minimum: 1,
      description: "可选。将成功导入的题目加入现有题组。"
    },
    createGroup: {
      type: "boolean",
      description:
        "可选。未指定 questionGroupId 时，多道计算题默认自动创建 calculation_set。"
    },
    groupTitle: { type: "string", maxLength: 200 },
    groupType: {
      type: "string",
      enum: ["calculation_set", "reading_set", "general"]
    }
  },
  additionalProperties: false
};

const analyzeQuestionScanInputSchema = {
  type: "object",
  required: ["candidateIds"],
  properties: {
    candidateIds: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "integer", minimum: 1 },
      description: "必须是当前扫描中已勾选的边界候选。"
    }
  },
  additionalProperties: false
};

const candidateExpectedVersionInputSchema = {
  type: "object",
  required: ["expectedVersion"],
  properties: {
    expectedVersion: { type: "integer", minimum: 1 }
  },
  additionalProperties: false
};

const splitQuestionScanCandidateInputSchema = {
  type: "object",
  required: ["expectedVersion", "regions"],
  properties: {
    expectedVersion: { type: "integer", minimum: 1 },
    regions: {
      type: "array",
      minItems: 2,
      maxItems: 20,
      items: {
        type: "object",
        required: ["region"],
        properties: {
          region: ref("QuestionScanRegion"),
          questionNo: { type: "integer", minimum: 1 },
          sourceBlockIds: {
            type: "array",
            items: { type: "string" }
          }
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const mergeQuestionScanCandidateInputSchema = {
  type: "object",
  required: ["expectedVersion", "candidateIds"],
  properties: {
    expectedVersion: { type: "integer", minimum: 1 },
    candidateIds: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "integer", minimum: 1 }
    }
  },
  additionalProperties: false
};

const createManualQuestionScanCandidateInputSchema = {
  type: "object",
  required: ["text"],
  properties: {
    text: { type: "string", minLength: 1, maxLength: 5000 },
    questionType: {
      type: "string",
      enum: [
        "general",
        "calculation",
        "word_problem",
        "single_choice",
        "multiple_choice",
        "true_false",
        "fill_blank",
        "short_answer",
        "proof",
        "drawing",
        "composite"
      ]
    },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    }),
    questionNo: { type: "integer", minimum: 1 },
    studentAnswer: { type: "string", maxLength: 2000 },
    suggestedAnswer: { type: "string", maxLength: 2000 },
    parts: {
      type: "array",
      maxItems: 20,
      items: ref("QuestionScanPartInput")
    },
    region: ref("QuestionScanRegion")
  },
  additionalProperties: false
};

const questionScanOcrBlockSchema = {
  type: "object",
  required: [
    "id",
    "text",
    "bbox",
    "confidence",
    "writingType",
    "writingTypeConfidence",
    "segments",
    "pageNo",
    "region"
  ],
  properties: {
    id: { type: "string" },
    order: { type: "integer", minimum: 1 },
    text: { type: "string" },
    bbox: {
      type: "array",
      minItems: 4,
      maxItems: 4,
      items: { type: "number" }
    },
    confidence: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    }),
    writingType: {
      type: "string",
      enum: ["printed", "handwritten", "mixed", "unknown"]
    },
    writingTypeConfidence: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    }),
    segments: {
      type: "array",
      items: {
        type: "object",
        required: [
          "text",
          "bbox",
          "writingType",
          "writingTypeConfidence",
          "region"
        ],
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          bbox: {
            type: "array",
            minItems: 4,
            maxItems: 4,
            items: { type: "number" }
          },
          confidence: anyOfNullable({
            type: "number",
            minimum: 0,
            maximum: 1
          }),
          writingType: {
            type: "string",
            enum: ["printed", "handwritten", "mixed", "unknown"]
          },
          writingTypeConfidence: anyOfNullable({
            type: "number",
            minimum: 0,
            maximum: 1
          }),
          region: ref("QuestionScanRegion")
        },
        additionalProperties: false
      }
    },
    pageNo: { type: "integer", minimum: 1 },
    region: ref("QuestionScanRegion")
  },
  additionalProperties: false
};

const questionScanOcrQuestionSchema = {
  type: "object",
  required: [
    "id",
    "questionNo",
    "text",
    "confidence",
    "region",
    "pendingReasons",
    "sourceBlockIds"
  ],
  properties: {
    id: { type: "string" },
    questionNo: { type: "integer", minimum: 1 },
    text: { type: "string" },
    confidence: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    }),
    region: ref("QuestionScanRegion"),
    pendingReasons: { type: "array", items: { type: "string" } },
    sourceBlockIds: {
      type: "array",
      minItems: 1,
      items: { type: "string" }
    }
  },
  additionalProperties: false
};

const questionScanOcrSchema = {
  type: "object",
  required: [
    "subject",
    "provider",
    "engine",
    "model",
    "version",
    "width",
    "height",
    "blocks"
  ],
  properties: {
    subject: questionSubjectSchema,
    provider: { type: "string" },
    engine: { type: "string" },
    model: { type: "string" },
    version: { type: "string" },
    width: { type: "integer", minimum: 1 },
    height: { type: "integer", minimum: 1 },
    processingTimeMs: anyOfNullable({ type: "integer", minimum: 0 }),
    blocks: {
      type: "array",
      maxItems: 120,
      items: ref("QuestionScanOcrBlock")
    },
    questions: {
      type: "array",
      maxItems: 20,
      items: ref("QuestionScanOcrQuestion"),
      description: "按题目边界分组后的整题区域，前端只展示这些题框。"
    }
  },
  additionalProperties: false
};

const confirmQuestionScanBoxesInputSchema = {
  type: "object",
  required: ["subject", "scanMode", "selections", "ocr"],
  properties: {
    subject: {
      ...questionSubjectSchema,
      description: "本阶段 OCR 题框只开放 math。"
    },
    scanMode: { type: "string", enum: ["single", "multi"] },
    selections: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        required: ["groupId", "sourceBlockIds", "region"],
        properties: {
          groupId: { type: "string" },
          questionNo: { type: "integer", minimum: 1 },
          sourceBlockIds: {
            type: "array",
            minItems: 1,
            maxItems: 80,
            items: { type: "string" }
          },
          region: ref("QuestionScanRegion")
        },
        additionalProperties: false
      }
    },
    ocr: ref("QuestionScanOcr")
  },
  additionalProperties: false
};

const confirmQuestionScanBoxesResultSchema = {
  type: "object",
  required: [
    "scan",
    "analyzedCount",
    "failedCount",
    "cachedCount",
    "reOcrCount",
    "results"
  ],
  properties: {
    scan: ref("QuestionScan"),
    analyzedCount: { type: "integer", minimum: 0 },
    failedCount: { type: "integer", minimum: 0 },
    cachedCount: { type: "integer", minimum: 0 },
    reOcrCount: { type: "integer", minimum: 0 },
    results: {
      type: "array",
      items: {
        type: "object",
        required: ["groupId", "status", "source"],
        properties: {
          groupId: { type: "string" },
          status: { type: "string", enum: ["analyzed", "failed"] },
          source: { type: "string", enum: ["cache", "re_ocr", "cache_or_retry"] },
          error: { type: "string" }
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const vocabItemSchema = {
  type: "object",
  required: [
    "id",
    "subject",
    "termId",
    "term",
    "meaning",
    "intervalIndex",
    "dueAt",
    "status",
    "consecutiveCorrect",
    "lapses",
    "createdAt",
    "updatedAt"
  ],
  properties: {
    id: anyOfNullable({ type: "integer", minimum: 1 }),
    itemId: anyOfNullable({ type: "integer", minimum: 1 }),
    studentId: anyOfNullable({ type: "integer", minimum: 1 }),
    subject: { type: "string", enum: ["chinese", "english"] },
    termId: { type: "integer", minimum: 1 },
    term: { type: "string" },
    kind: anyOfNullable({ type: "string", enum: ["char", "word"] }),
    pinyin: anyOfNullable({ type: "string" }),
    phonetic: anyOfNullable({ type: "string" }),
    pos: anyOfNullable({ type: "string" }),
    meaning: { type: "string" },
    intervalIndex: { type: "integer", minimum: 0, maximum: 4 },
    dueAt: anyOfNullable({ type: "string", format: "date" }),
    status: { type: "string", enum: ["active", "mastered", "unknown"] },
    consecutiveCorrect: { type: "integer", minimum: 0 },
    lapses: { type: "integer", minimum: 0 },
    sourceOccurrenceId: anyOfNullable({ type: "integer", minimum: 1 }),
    occurrencePinyin: anyOfNullable({ type: "string" }),
    occurrenceDictationWord: anyOfNullable({ type: "string" }),
    occurrenceDictationPinyin: anyOfNullable({ type: "string" }),
    word: {
      type: "string",
      description: "展示用词条；语文固定组词听写时为“字（组词）”格式。"
    },
    targetTerm: {
      type: "string",
      description: "被听写的原始生字或词条；固定组词听写时仍指向原字。"
    },
    dictationTarget: anyOfNullable({ type: "string" }),
    dictationWord: anyOfNullable({
      type: "string",
      description: "语文单字固定组词；其他词条为 null。"
    }),
    dictationPinyin: anyOfNullable({
      type: "string",
      description: "固定组词拼音；其他词条为 null。"
    }),
    dictationDisplay: anyOfNullable({
      type: "string",
      description: "展示标签；固定组词形式为“力（力量）”。"
    }),
    dictationGrouped: {
      type: "boolean",
      description: "是否使用固定组词代替原生字听写。"
    },
    unitId: anyOfNullable({ type: "integer", minimum: 1 }),
    unitName: anyOfNullable({ type: "string" }),
    lessonId: anyOfNullable({ type: "integer", minimum: 1 }),
    lessonName: anyOfNullable({ type: "string" }),
    listType: anyOfNullable({ type: "string" }),
    lastReviewedAt: anyOfNullable({ type: "string", format: "date-time" }),
    createdAt: anyOfNullable({ type: "string", format: "date-time" }),
    updatedAt: anyOfNullable({ type: "string", format: "date-time" })
  },
  additionalProperties: false
};

const vocabItemsResponseSchema = {
  type: "object",
  required: ["items", "count"],
  properties: {
    items: { type: "array", items: ref("VocabItem") },
    count: { type: "integer", minimum: 0 },
    total: { type: "integer", minimum: 0 },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    hasNext: { type: "boolean" }
  },
  additionalProperties: false
};

const vocabEntryInputSchema = {
  type: "object",
  required: ["term"],
  properties: {
    term: { type: "string", minLength: 1, maxLength: 50 },
    pinyin: { type: "string", maxLength: 100 },
    pinyinInBook: { type: "string", maxLength: 100 },
    dictationWord: {
      type: "string",
      maxLength: 20,
      description:
        "语文单字未在本单元词语中覆盖时使用的固定组词，必须包含该生字。"
    },
    dictationPinyin: {
      type: "string",
      maxLength: 100,
      description: "固定组词的拼音，用于听写提示。"
    },
    meaning: { type: "string", maxLength: 200 },
    phonetic: { type: "string", maxLength: 100 },
    pos: { type: "string", maxLength: 20 },
    kind: { type: "string", enum: ["char", "word"] },
    unitId: { type: "integer", minimum: 1 },
    lessonId: { type: "integer", minimum: 1 },
    listType: { type: "string", enum: ["会认", "会写", "词语", "单词", "短语"] },
    position: { type: "integer", minimum: 0 },
    dueAt: { type: "string", format: "date" }
  },
  additionalProperties: false
};

const vocabItemsInputSchema = {
  type: "object",
  required: ["subject"],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"] },
    termId: {
      type: "integer",
      minimum: 1,
      description:
        "直接引用已入库词条建条目（如在听写批改中补录生词），不能与 term/word/entries/text 同时提供，且必须与 subject 同学科。"
    },
    sourceOccurrenceId: {
      type: "integer",
      minimum: 1,
      description:
        "配合 termId 使用，指定该词条在教材中的出现位置；必须与 termId 同科且同词。"
    },
    term: { type: "string", maxLength: 50 },
    pinyin: { type: "string", maxLength: 100 },
    dictationWord: { type: "string", maxLength: 20 },
    dictationPinyin: { type: "string", maxLength: 100 },
    meaning: { type: "string", maxLength: 200 },
    phonetic: { type: "string", maxLength: 100 },
    pos: { type: "string", maxLength: 20 },
    kind: { type: "string", enum: ["char", "word"] },
    entries: {
      type: "array",
      maxItems: 200,
      items: ref("VocabEntryInput")
    },
    text: {
      type: "string",
      maxLength: 20000,
      description:
        "批量粘贴文本，每行一条；语文格式「词 拼音 释义（可选）」，英语格式「word 中文释义」。空行和 # 开头的行忽略。"
    },
    unitId: { type: "integer", minimum: 1 },
    lessonId: { type: "integer", minimum: 1 },
    listType: { type: "string", enum: ["会认", "会写", "词语", "单词", "短语"] },
    dueAt: {
      type: "string",
      format: "date",
      description: "可选到期日期；默认按排期引擎设为次日。"
    }
  },
  additionalProperties: false
};

const vocabItemsCreatedSchema = {
  type: "object",
  required: ["created", "existing", "items"],
  properties: {
    created: { type: "integer", minimum: 0 },
    existing: { type: "integer", minimum: 0 },
    items: { type: "array", items: ref("VocabItem") }
  },
  additionalProperties: false
};

const vocabItemPatchSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["active", "mastered", "unknown"] },
    dueAt: anyOfNullable({ type: "string", format: "date" })
  },
  additionalProperties: false
};

const vocabOccurrencePatchSchema = {
  type: "object",
  required: ["subject"],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"] },
    word: { type: "string", minLength: 1, maxLength: 50 },
    pinyin: {
      type: "string",
      description: "语文为拼音；英语可传音标（与 phonetic 等价）。"
    },
    dictationWord: {
      type: "string",
      maxLength: 20,
      description: "语文单字的固定组词，必须包含该生字。"
    },
    dictationPinyin: {
      type: "string",
      maxLength: 100,
      description: "固定组词拼音。"
    },
    phonetic: { type: "string", description: "英语本册音标。" },
    meaning: {
      type: "string",
      description:
        "语文更新主释义；英语更新本册 occurrence 释义，不覆盖主释义。"
    },
    pos: { type: "string", maxLength: 20, description: "英语本册词性原文。" },
    exampleEn: {
      type: "string",
      maxLength: 500,
      description: "英语本册英文例句。"
    },
    exampleZh: {
      type: "string",
      maxLength: 500,
      description: "英语本册例句中文。"
    },
    promoteMainMeaning: {
      type: "boolean",
      description:
        "英语专用；为 true 时把本册释义写回主词条释义，需显式传 true。"
    },
    listType: {
      type: "string",
      enum: ["会认", "会写", "词语", "单词", "短语"]
    }
  },
  additionalProperties: false
};

const vocabReviewTodayItemSchema = {
  type: "object",
  required: ["itemId", "subject", "prompt", "intervalIndex", "dueAt"],
  properties: {
    itemId: { type: "integer", minimum: 1 },
    subject: { type: "string", enum: ["chinese", "english"] },
    prompt: {
      type: "string",
      description:
        "听写提示：语文为课本拼音，英语按模式返回中文释义或英文单词；不下发答案。"
    },
    intervalIndex: { type: "integer", minimum: 0, maximum: 4 },
    dueAt: anyOfNullable({ type: "string", format: "date" })
  },
  additionalProperties: false
};

const vocabReviewTodaySchema = {
  type: "object",
  required: [
    "date",
    "dailyLimit",
    "dueCount",
    "deferredCount",
    "reviewedToday",
    "items"
  ],
  properties: {
    date: { type: "string", format: "date" },
    dailyLimit: { type: "integer", minimum: 5, maximum: 100 },
    dueCount: { type: "integer", minimum: 0 },
    deferredCount: { type: "integer", minimum: 0 },
    reviewedToday: { type: "integer", minimum: 0 },
    items: { type: "array", items: ref("VocabReviewTodayItem") }
  },
  additionalProperties: false
};

const vocabReviewEntrySchema = {
  type: "object",
  required: ["itemId", "result"],
  properties: {
    itemId: { type: "integer", minimum: 1 },
    result: { type: "string", enum: ["correct", "incorrect"] },
    surface: { type: "string", enum: ["web", "eink"] }
  },
  additionalProperties: false
};

const vocabReviewsInputSchema = {
  type: "object",
  required: ["reviews"],
  properties: {
    reviews: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: ref("VocabReviewEntry")
    }
  },
  additionalProperties: false
};

const vocabReviewsResultSchema = {
  type: "object",
  required: ["updated"],
  properties: {
    updated: {
      type: "array",
      items: {
        type: "object",
        required: ["itemId", "status", "intervalIndex", "dueAt"],
        properties: {
          itemId: { type: "integer", minimum: 1 },
          status: { type: "string", enum: ["active", "mastered"] },
          intervalIndex: { type: "integer", minimum: 0, maximum: 4 },
          dueAt: anyOfNullable({ type: "string", format: "date" })
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const vocabSettingsSchema = {
  type: "object",
  required: [
    "dailyLimit",
    "englishMode",
    "englishAutoWaitSeconds",
    "chineseAutoWaitSeconds",
    "textbooks"
  ],
  properties: {
    dailyLimit: { type: "integer", minimum: 5, maximum: 100 },
    englishMode: { type: "string", enum: ["zh_to_en", "en_to_zh"] },
    englishAutoWaitSeconds: {
      type: "integer",
      minimum: 3,
      maximum: 60,
      description:
        "当前孩子英语自动听写时，当前单词最后一轮朗读结束后到播放下一词（或进入核对）前的等待秒数；缺省 10 秒。"
    },
    chineseAutoWaitSeconds: {
      type: "integer",
      minimum: 3,
      maximum: 60,
      description:
        "当前孩子语文自动听写时，当前字词最后一轮朗读结束后到播放下一词（或进入核对）前的等待秒数；缺省 10 秒。"
    },
    textbooks: {
      type: "object",
      required: ["chinese", "english"],
      properties: {
        chinese: anyOfNullable({ type: "integer", minimum: 1 }),
        english: anyOfNullable({ type: "integer", minimum: 1 })
      },
      additionalProperties: false,
      description: "显式设置的教材编号；null 表示未设置（读取时回退第一本有词教材）。"
    },
    updatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const vocabSettingsInputSchema = {
  type: "object",
  properties: {
    dailyLimit: { type: "integer", minimum: 5, maximum: 100 },
    englishMode: { type: "string", enum: ["zh_to_en", "en_to_zh"] },
    englishAutoWaitSeconds: { type: "integer", minimum: 3, maximum: 60 },
    chineseAutoWaitSeconds: { type: "integer", minimum: 3, maximum: 60 },
    chineseTextbookId: anyOfNullable({ type: "integer", minimum: 1 }),
    englishTextbookId: anyOfNullable({ type: "integer", minimum: 1 })
  },
  minProperties: 1,
  additionalProperties: false
};

const vocabTrainingPlanInputSchema = {
  type: "object",
  required: ["textbookId"],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"], default: "english" },
    textbookId: { type: "integer", minimum: 1 },
    durationDays: { type: "integer", minimum: 1, maximum: 3650 },
    dailyNewCount: { type: "integer", minimum: 1, maximum: 100 }
  },
  oneOf: [
    {
      required: ["durationDays"],
      not: { required: ["dailyNewCount"] }
    },
    {
      required: ["dailyNewCount"],
      not: { required: ["durationDays"] }
    }
  ],
  additionalProperties: false
};

const vocabTrainingPlanSchema = {
  type: "object",
  required: [
    "subject",
    "textbookId",
    "textbookName",
    "totalWords",
    "remainingNewWords",
    "planMode",
    "durationDays",
    "startedOn",
    "targetDate",
    "daysRemaining",
    "recommendedDays",
    "dailyLimit",
    "dailyNewCount",
    "todayNewCount",
    "todayNewWords",
    "dueReviewCount",
    "todayReviewCount",
    "deferredReviewCount",
    "activeReviewCount",
    "masteredReviewCount"
  ],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"] },
    textbookId: { type: "integer", minimum: 1 },
    textbookName: { type: "string" },
    totalWords: { type: "integer", minimum: 0 },
    remainingNewWords: { type: "integer", minimum: 0 },
    planMode: anyOfNullable({
      type: "string",
      enum: ["duration", "daily"]
    }),
    durationDays: anyOfNullable({ type: "integer", minimum: 1, maximum: 3650 }),
    startedOn: anyOfNullable({ type: "string", format: "date" }),
    targetDate: anyOfNullable({ type: "string", format: "date" }),
    daysRemaining: anyOfNullable({ type: "integer", minimum: 1 }),
    recommendedDays: { type: "integer", minimum: 1 },
    dailyLimit: { type: "integer", minimum: 5, maximum: 100 },
    dailyNewCount: anyOfNullable({
      type: "integer",
      minimum: 0,
      maximum: 100
    }),
    todayNewCount: { type: "integer", minimum: 0 },
    todayNewWords: {
      type: "array",
      items: {
        type: "object",
        required: [
          "itemId",
          "termId",
          "word",
          "pinyin",
          "phonetic",
          "meaning",
          "kind",
          "listType"
        ],
        properties: {
          itemId: anyOfNullable({ type: "integer", minimum: 1 }),
          termId: { type: "integer", minimum: 1 },
          occurrenceId: anyOfNullable({ type: "integer", minimum: 1 }),
          word: { type: "string" },
          pinyin: { type: "string" },
          phonetic: { type: "string" },
          meaning: { type: "string" },
          kind: anyOfNullable({ type: "string", enum: ["char", "word"] }),
          listType: anyOfNullable({ type: "string" }),
          unitId: anyOfNullable({ type: "integer", minimum: 1 }),
          unitName: anyOfNullable({ type: "string" }),
          lessonId: anyOfNullable({ type: "integer", minimum: 1 }),
          lessonName: anyOfNullable({ type: "string" })
        },
        additionalProperties: false
      }
    },
    dueReviewCount: { type: "integer", minimum: 0 },
    todayReviewCount: { type: "integer", minimum: 0 },
    deferredReviewCount: { type: "integer", minimum: 0 },
    activeReviewCount: { type: "integer", minimum: 0 },
    masteredReviewCount: { type: "integer", minimum: 0 }
  },
  additionalProperties: false
};

const vocabDictationItemSchema = {
  type: "object",
  required: ["prompt"],
  properties: {
    itemId: anyOfNullable({ type: "integer", minimum: 1 }),
    occurrenceId: anyOfNullable({ type: "integer", minimum: 1 }),
    termId: { type: "integer", minimum: 1 },
    unitId: anyOfNullable({ type: "integer", minimum: 1 }),
    lessonId: anyOfNullable({ type: "integer", minimum: 1 }),
    listType: anyOfNullable({ type: "string" }),
    position: anyOfNullable({ type: "integer", minimum: 0 }),
    intervalIndex: anyOfNullable({ type: "integer", minimum: 0, maximum: 4 }),
    dueAt: anyOfNullable({ type: "string", format: "date" }),
    prompt: {
      type: "string",
      description: "听写提示；今日听写不下发答案，scope=review 或 new 时由 answer 字段返回。"
    },
    answer: { type: "string", description: "训练或复习模式用于前端核对的标准答案。" },
    targetTerm: {
      type: "string",
      description: "被听写的原始生字或词条；固定组词听写时仍指向原字。"
    },
    display: {
      type: "string",
      description: "展示标签；固定组词形式为“力（力量）”。"
    },
    grouped: {
      type: "boolean",
      description: "是否使用固定组词代替原生字听写。"
    },
    detail: { type: "string", description: "拼音或音标等细节。" },
    meaning: { type: "string", description: "释义。" }
  },
  additionalProperties: false
};

const vocabDictationSchema = {
  type: "object",
  required: ["subject", "mode", "items"],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"] },
    mode: {
      type: "string",
      enum: ["pinyin_to_hanzi", "zh_to_en", "en_to_zh"]
    },
    status: {
      type: "string",
      enum: ["active", "mastered"],
      description: "scope=review 时返回的复习分类。"
    },
    items: { type: "array", items: ref("VocabDictationItem") }
  },
  additionalProperties: false
};

const vocabTextbookSummarySchema = {
  type: "object",
  required: ["id", "name", "kind", "subject", "grade", "semester"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    kind: {
      type: "string",
      enum: ["textbook", "wordbook"],
      description: "textbook 为教材；wordbook 为不绑定教材的独立词书。"
    },
    subject: { type: "string", enum: ["chinese", "english"] },
    grade: anyOfNullable({ type: "integer", minimum: 1, maximum: 12 }),
    semester: anyOfNullable({
      type: "string",
      enum: ["full", "upper", "lower"]
    })
  },
  additionalProperties: false
};

const vocabTextbooksSchema = {
  type: "object",
  required: ["currentTextbookId", "isDefault", "textbooks"],
  properties: {
    currentTextbookId: anyOfNullable({ type: "integer", minimum: 1 }),
    isDefault: {
      type: "boolean",
      description: "是否因未设置或设置失效而回退第一本有词教材。"
    },
    textbooks: {
      type: "array",
      items: ref("VocabTextbookSummary")
    }
  },
  additionalProperties: false
};

const vocabCatalogLessonSchema = {
  type: "object",
  required: ["id", "name", "lessonNo"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    lessonNo: { type: "integer" }
  },
  additionalProperties: false
};

const vocabCatalogUnitSchema = {
  type: "object",
  required: ["id", "name", "order", "lessons"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    order: { type: "integer" },
    lessons: { type: "array", items: ref("VocabCatalogLesson") }
  },
  additionalProperties: false
};

const vocabCatalogTextbookSchema = {
  type: "object",
  required: ["id", "name", "grade", "semester", "units"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    grade: { type: "integer" },
    semester: { type: "string", enum: ["full", "upper", "lower"] },
    units: { type: "array", items: ref("VocabCatalogUnit") }
  },
  additionalProperties: false
};

const vocabCatalogSchema = {
  type: "object",
  required: ["textbooks"],
  properties: {
    textbooks: {
      type: "array",
      items: ref("VocabCatalogTextbook")
    }
  },
  additionalProperties: false
};

const vocabOccurrenceSchema = {
  type: "object",
  required: [
    "occurrenceId",
    "termId",
    "word",
    "pinyin",
    "meaning",
    "listType",
    "position",
    "unitId",
    "unitName",
    "lessonId",
    "lessonName",
    "itemId"
  ],
  properties: {
    occurrenceId: { type: "integer", minimum: 1 },
    termId: { type: "integer", minimum: 1 },
    word: { type: "string" },
    pinyin: {
      type: "string",
      description: "语文为课本拼音（缺省回退主拼音）；英语为空串。"
    },
    phonetic: {
      type: "string",
      description: "英语本册音标（缺省回退主音标）；语文为空串。"
    },
    pos: anyOfNullable({
      type: "string",
      description: "英语本册词性原文（不拆分）；语文为 null。"
    }),
    meaning: {
      type: "string",
      description:
        "语文为释义；英语优先本册 occurrence 释义，缺省回退主释义。"
    },
    mainMeaning: {
      type: "string",
      description: "词条主释义；语文与 meaning 相同，英语可用于设为主释义。"
    },
    exampleEn: { type: "string", description: "英语英文例句。" },
    exampleZh: { type: "string", description: "英语例句中文。" },
    usesOccurrenceMeaning: {
      type: "boolean",
      description: "英语当前展示是否使用了本册 occurrence 释义。"
    },
    listType: { type: "string", enum: ["会认", "会写", "词语", "单词", "短语"] },
    dictationWord: anyOfNullable({
      type: "string",
      description: "语文单字固定组词；其他词条为 null。"
    }),
    dictationPinyin: anyOfNullable({
      type: "string",
      description: "固定组词拼音；其他词条为 null。"
    }),
    position: { type: "integer", minimum: 0 },
    unitId: { type: "integer", minimum: 1 },
    unitName: anyOfNullable({ type: "string" }),
    lessonId: anyOfNullable({ type: "integer", minimum: 1 }),
    lessonName: anyOfNullable({ type: "string" }),
    itemId: anyOfNullable({ type: "integer", minimum: 1 })
  },
  additionalProperties: false
};

const vocabOccurrenceUnitSchema = {
  type: "object",
  required: ["id", "name"],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" }
  },
  additionalProperties: false
};

const vocabOccurrencesSchema = {
  type: "object",
  required: ["items"],
  properties: {
    subject: { type: "string", enum: ["chinese", "english"] },
    textbookId: { type: "integer", minimum: 1 },
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
    total: { type: "integer", minimum: 0 },
    units: {
      type: "array",
      items: ref("VocabOccurrenceUnit")
    },
    items: { type: "array", items: ref("VocabOccurrence") }
  },
  additionalProperties: false
};

const vocabWordbookInputSchema = {
  type: "object",
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80 },
    grade: anyOfNullable({ type: "integer", minimum: 1, maximum: 12 }),
    semester: anyOfNullable({
      type: "string",
      enum: ["full", "upper", "lower"]
    }),
    subject: {
      type: "string",
      enum: ["english"],
      description: "本期只支持英语词书，缺省为 english。"
    }
  },
  additionalProperties: false
};

const vocabWordbookCreatedSchema = {
  type: "object",
  required: [
    "id",
    "name",
    "kind",
    "subject",
    "grade",
    "semester",
    "unitId",
    "unitName"
  ],
  properties: {
    id: { type: "integer", minimum: 1 },
    name: { type: "string" },
    kind: { type: "string", enum: ["wordbook"] },
    subject: { type: "string", enum: ["english"] },
    grade: anyOfNullable({ type: "integer", minimum: 1, maximum: 12 }),
    semester: anyOfNullable({
      type: "string",
      enum: ["full", "upper", "lower"]
    }),
    unitId: { type: "integer", minimum: 1 },
    unitName: { type: "string" }
  },
  additionalProperties: false
};

const vocabWordbookPatchSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      minLength: 1,
      maxLength: 80,
      description: "去除首尾空格后的词书名称。"
    },
    grade: anyOfNullable({ type: "integer", minimum: 1, maximum: 12 }),
    semester: anyOfNullable({
      type: "string",
      enum: ["full", "upper", "lower"]
    })
  },
  anyOf: [
    { required: ["name"] },
    { required: ["grade"] },
    { required: ["semester"] }
  ],
  additionalProperties: false
};

const vocabWordbookDeletedSchema = {
  type: "object",
  required: ["deleted", "textbookId"],
  properties: {
    deleted: { type: "boolean", const: true },
    textbookId: { type: "integer", minimum: 1 }
  },
  additionalProperties: false
};

const vocabAudioJobFields = {
  jobId: { type: "string" },
  textbookId: { type: "integer", minimum: 1 },
  mode: { type: "string", enum: ["missing", "all"] },
  status: {
    type: "string",
    enum: ["queued", "running", "completed", "partial_failed", "failed"]
  },
  total: { type: "integer", minimum: 1 },
  processed: { type: "integer", minimum: 0 },
  succeeded: { type: "integer", minimum: 0 },
  failed: { type: "integer", minimum: 0 },
  errorCode: anyOfNullable({ type: "string" }),
  createdAt: { type: "string", format: "date-time" },
  startedAt: anyOfNullable({ type: "string", format: "date-time" }),
  finishedAt: anyOfNullable({ type: "string", format: "date-time" })
};

const vocabAudioJobRequired = [
  "jobId",
  "textbookId",
  "mode",
  "status",
  "total",
  "processed",
  "succeeded",
  "failed",
  "errorCode",
  "createdAt",
  "startedAt",
  "finishedAt"
];

const vocabAudioJobSchema = {
  type: "object",
  required: vocabAudioJobRequired,
  properties: vocabAudioJobFields,
  additionalProperties: false
};

const vocabAudioJobStartedSchema = {
  type: "object",
  required: [...vocabAudioJobRequired, "reused"],
  properties: {
    ...vocabAudioJobFields,
    reused: { type: "boolean" }
  },
  additionalProperties: false
};

const vocabAudioSummarySchema = {
  type: "object",
  required: [
    "textbookId",
    "generationAvailable",
    "total",
    "ready",
    "missing",
    "job"
  ],
  properties: {
    textbookId: { type: "integer", minimum: 1 },
    generationAvailable: { type: "boolean" },
    total: { type: "integer", minimum: 0 },
    ready: { type: "integer", minimum: 0 },
    missing: { type: "integer", minimum: 0 },
    job: anyOfNullable(ref("VocabAudioJob"))
  },
  additionalProperties: false
};

const vocabAudioJobInputSchema = {
  type: "object",
  required: ["mode"],
  properties: {
    mode: { type: "string", enum: ["missing", "all"] }
  },
  additionalProperties: false
};

const vocabWordbookImportInputSchema = {
  type: "object",
  required: ["text"],
  properties: {
    text: {
      type: "string",
      maxLength: 8000000,
      description:
        "Markdown/TSV/CSV 表格；表头：单词、音标、中文含义、英文例句、例句中文、词性。"
    },
    unitId: {
      type: "integer",
      minimum: 1,
      description: "放入教材单元；独立词书无需选择，缺省使用内部「全书」容器。"
    },
    listType: {
      type: "string",
      enum: ["单词", "短语"],
      description: "强制类别；缺省含空格自动判为短语，否则单词。"
    }
  },
  additionalProperties: false
};

const vocabWordbookImportRowSchema = {
  type: "object",
  required: ["line", "status", "word"],
  properties: {
    line: { type: "integer", minimum: 1 },
    status: {
      type: "string",
      enum: ["imported", "skipped", "failed"]
    },
    word: { type: "string" },
    reason: { type: "string" }
  },
  additionalProperties: false
};

const vocabWordbookImportSchema = {
  type: "object",
  required: [
    "textbookId",
    "textbookName",
    "unitId",
    "unitName",
    "imported",
    "skipped",
    "failed",
    "total",
    "rows"
  ],
  properties: {
    textbookId: { type: "integer", minimum: 1 },
    textbookName: { type: "string" },
    unitId: { type: "integer", minimum: 1 },
    unitName: { type: "string" },
    imported: { type: "integer", minimum: 0 },
    skipped: { type: "integer", minimum: 0 },
    failed: { type: "integer", minimum: 0 },
    total: { type: "integer", minimum: 0 },
    rows: {
      type: "array",
      items: ref("VocabWordbookImportRow")
    }
  },
  additionalProperties: false
};

const TAGS = [
  { name: "系统", description: "健康检查、运行状态与启动引导数据。" },
  { name: "教材", description: "教材目录、切换预演/执行和不可篡改的切换审计日志。" },
  { name: "附件", description: "图片上传、读取、裁剪与可选文字识别。" },
  { name: "错题", description: "错题录入、修改、诊断、作答和掌握证据。" },
  { name: "题库", description: "兼容题库读取、扫描候选和用户确认后的批量导入。" },
  { name: "复习", description: "复习队列、分级提示与追问。" },
  { name: "知识库", description: "知识点统计、可追溯知识卡片与全文检索。" },
  { name: "反馈", description: "日总结、周报和家长可读报告。" },
  { name: "墨水屏", description: "匿名只读的到期队列、1bpp 整页帧和 PNG 预览。" },
  { name: "运维", description: "仪表盘、运营指标、演示数据与学习数据删除。" },
  {
    name: "字词",
    description: "语文生字词与英语单词的录入、到期复习清单、批量勾选和听写出题。"
  },
  {
    name: "学习",
    description: "M1 服务端驱动的学习会话、幂等事件与不透明音频授权。"
  },
  {
    name: "家庭",
    description: "家庭注册、家长会话、孩子档案与家庭级审计。"
  },
  {
    name: "后台",
    description: "平台管理员登录、邀请码和家庭配额管理。"
  }
];

const familySessionHeader = {
  name: "x-family-session",
  in: "header",
  required: true,
  schema: { type: "string" }
};

const learningMathPartSchema = {
  type: "object",
  required: ["partNo", "label", "prompt"],
  properties: {
    partNo: { type: "integer", minimum: 1 },
    label: { type: "string" },
    prompt: { type: "string" },
    calculationLayout: anyOfNullable({
      type: "string",
      enum: ["horizontal", "vertical", "stepwise"]
    })
  },
  additionalProperties: false
};

const learningMathPresentationSchema = {
  type: "object",
  properties: {
    question: { type: "string" },
    parts: {
      type: "array",
      description:
        "任务创建时冻结的有序数学小问；只包含展示用题号、标签和题干，不包含参考答案、学生作答、提示或解析。",
      items: learningMathPartSchema
    }
  },
  additionalProperties: true
};

const learningSessionSchema = {
  type: "object",
  required: ["session", "progress", "task", "allowedActions", "completed"],
  properties: {
    session: {
      type: "object",
      required: ["id", "kind", "subject", "status", "policyVersion"],
      additionalProperties: true
    },
    progress: {
      type: "object",
      required: ["total", "completed"],
      additionalProperties: true
    },
    task: {
      anyOf: [
        {
          type: "object",
          properties: {
            presentation: learningMathPresentationSchema
          },
          additionalProperties: true
        },
        { type: "null" }
      ]
    },
    dictationPlan: {
      anyOf: [
        {
          type: "object",
          required: [
            "date",
            "limits",
            "available",
            "planned",
            "deferred"
          ],
          properties: {
            date: { type: "string", format: "date" },
            textbookId: anyOfNullable({ type: "integer", minimum: 1 }),
            textbookName: anyOfNullable({ type: "string" }),
            limits: {
              type: "object",
              required: [
                "count",
                "dailyLimit",
                "dailyUsedBefore",
                "dailyRemainingBefore",
                "dailyRemainingAfter",
                "timeBudgetSeconds"
              ],
              properties: {
                count: {
                  type: "integer",
                  minimum: 5,
                  maximum: 24,
                  description: "单场听写实际会话上限"
                },
                dailyLimit: { type: "integer", minimum: 5, maximum: 100 },
                dailyUsedBefore: { type: "integer", minimum: 0 },
                dailyRemainingBefore: { type: "integer", minimum: 0 },
                dailyRemainingAfter: { type: "integer", minimum: 0 },
                timeBudgetSeconds: {
                  type: "integer",
                  minimum: 300,
                  maximum: 1800
                }
              },
              additionalProperties: true
            },
            available: {
              type: "object",
              required: ["dueReview", "recentErrors", "newWords"],
              additionalProperties: true
            },
            planned: {
              type: "object",
              required: [
                "dueReview",
                "recentErrors",
                "newWords",
                "total"
              ],
              additionalProperties: true
            },
            deferred: {
              type: "object",
              required: ["dueReview", "recentErrors", "newWords"],
              additionalProperties: true
            },
            timing: {
              type: "object",
              required: [
                "elapsedActiveSeconds",
                "remainingSeconds"
              ],
              additionalProperties: true
            }
          },
          additionalProperties: true
        },
        { type: "null" }
      ]
    },
    allowedActions: { type: "array", items: { type: "string" } },
    completed: { type: "boolean" },
    result: { type: "object", additionalProperties: true }
  },
  additionalProperties: true
};

const dailyLearningSnapshotAssetSchema = {
  type: "object",
  required: ["assetRef", "mimeType", "altText"],
  properties: {
    assetRef: { type: "string", minLength: 4, maxLength: 160 },
    mimeType: {
      type: "string",
      enum: ["image/jpeg", "image/png", "image/webp"]
    },
    altText: { type: "string" }
  },
  additionalProperties: false
};

const dailyLearningItemSchema = {
  anyOf: [
    {
      type: "object",
      required: ["type", "blocks", "knowledgePoint", "assets"],
      properties: {
        type: { const: "math" },
        blocks: {
          type: "array",
          items: {
            type: "object",
            required: ["type"],
            properties: {
              type: {
                type: "string",
                enum: ["text", "formula", "choice"]
              },
              text: { type: "string" },
              formula: { type: "string" },
              label: { type: "string" }
            },
            additionalProperties: false
          }
        },
        knowledgePoint: { type: "string" },
        assets: {
          type: "array",
          items: dailyLearningSnapshotAssetSchema
        }
      },
      additionalProperties: false
    },
    {
      type: "object",
      required: [
        "type",
        "display",
        "clue",
        "phonetic",
        "meaning",
        "term"
      ],
      properties: {
        type: { const: "dictation" },
        display: { type: "string" },
        clue: { type: "string" },
        phonetic: { type: "string" },
        meaning: { type: "string" },
        term: { type: "string" },
        sourceLabel: { type: "string" }
      },
      additionalProperties: false
    },
    { type: "null" }
  ]
};

const dailyLearningCorrectionSchema = {
  type: "object",
  required: [
    "correctionId",
    "correctedResult",
    "reason",
    "actorType",
    "actorId",
    "createdAt"
  ],
  properties: {
    correctionId: { type: "string" },
    correctedResult: {
      type: "string",
      enum: ["correct", "incorrect"]
    },
    reason: { type: "string" },
    actorType: { type: "string" },
    actorId: anyOfNullable({ type: "integer", minimum: 1 }),
    createdAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const dailyLearningRecordSchema = {
  type: "object",
  required: [
    "recordId",
    "item",
    "snapshotStatus",
    "subject",
    "learningDate",
    "taskStage",
    "taskSource",
    "taskKind",
    "learningPhase",
    "knowledgePoint",
    "result",
    "verification",
    "answerMode",
    "capturedAnswer",
    "errorCategory",
    "hintUsed",
    "hintLevel",
    "answerRevealed",
    "assistance",
    "operatorRole",
    "submittedAt",
    "timeZone",
    "correctionCount"
  ],
  properties: {
    recordId: { type: "string" },
    item: dailyLearningItemSchema,
    snapshotStatus: {
      type: "string",
      enum: ["available", "unavailable"],
      description:
        "unavailable 表示旧记录缺少可靠展示快照，不得从当前题库回填。"
    },
    subject: {
      type: "string",
      enum: ["english", "chinese", "math"]
    },
    learningDate: {
      type: "string",
      format: "date",
      description: "提交事务按家庭时区冻结的学习日期。"
    },
    taskStage: { type: "string" },
    taskSource: anyOfNullable({ type: "string" }),
    taskKind: anyOfNullable({ type: "string" }),
    learningPhase: anyOfNullable({ type: "string" }),
    knowledgePoint: anyOfNullable({ type: "string" }),
    result: {
      type: "string",
      enum: ["correct", "incorrect", "unchecked"]
    },
    verification: anyOfNullable({ type: "string" }),
    answerMode: { type: "string" },
    capturedAnswer: anyOfNullable({ type: "string" }),
    errorCategory: anyOfNullable({ type: "string" }),
    hintUsed: { type: "boolean" },
    hintLevel: { type: "integer", minimum: 0 },
    answerRevealed: { type: "boolean" },
    assistance: { type: "string" },
    operatorRole: anyOfNullable({ type: "string" }),
    submittedAt: { type: "string", format: "date-time" },
    timeZone: { type: "string" },
    correctionCount: { type: "integer", minimum: 0 },
    corrections: {
      type: "array",
      items: dailyLearningCorrectionSchema
    }
  },
  additionalProperties: false
};

const dailyLearningSummarySchema = {
  type: "object",
  required: ["sessionCount", "recordCount", "subjects"],
  properties: {
    sessionCount: { type: "integer", minimum: 0 },
    recordCount: { type: "integer", minimum: 0 },
    subjects: {
      type: "array",
      items: {
        type: "object",
        required: ["subject", "correct", "incorrect", "unchecked"],
        properties: {
          subject: {
            type: "string",
            enum: ["english", "chinese", "math"]
          },
          correct: { type: "integer", minimum: 0 },
          incorrect: { type: "integer", minimum: 0 },
          unchecked: { type: "integer", minimum: 0 }
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const dailyLearningSessionSchema = {
  type: "object",
  required: [
    "sessionId",
    "kind",
    "source",
    "title",
    "completedAt",
    "firstSubmittedAt",
    "lastSubmittedAt",
    "records"
  ],
  properties: {
    sessionId: { type: "string" },
    kind: { type: "string" },
    source: { type: "string" },
    title: { type: "string" },
    completedAt: anyOfNullable({ type: "string", format: "date-time" }),
    firstSubmittedAt: { type: "string", format: "date-time" },
    lastSubmittedAt: { type: "string", format: "date-time" },
    records: {
      type: "array",
      items: dailyLearningRecordSchema
    }
  },
  additionalProperties: false
};

const dailyLearningListSchema = {
  type: "object",
  required: [
    "schemaVersion",
    "childId",
    "date",
    "timeZone",
    "generatedAt",
    "summary",
    "sections",
    "page"
  ],
  properties: {
    schemaVersion: { const: 1 },
    childId: { type: "string" },
    date: { type: "string", format: "date" },
    timeZone: { type: "string" },
    generatedAt: { type: "string", format: "date-time" },
    summary: dailyLearningSummarySchema,
    sections: {
      type: "array",
      items: {
        type: "object",
        required: ["subject", "sessions"],
        properties: {
          subject: {
            type: "string",
            enum: ["english", "chinese", "math"]
          },
          sessions: {
            type: "array",
            items: dailyLearningSessionSchema
          }
        },
        additionalProperties: false
      }
    },
    page: {
      type: "object",
      required: ["limit", "nextCursor", "hasMore"],
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
        nextCursor: anyOfNullable({ type: "string" }),
        hasMore: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

const dailyLearningRecordDetailSchema = {
  type: "object",
  required: ["schemaVersion", "childId", "generatedAt", "record"],
  properties: {
    schemaVersion: { const: 1 },
    childId: { type: "string" },
    generatedAt: { type: "string", format: "date-time" },
    record: dailyLearningRecordSchema
  },
  additionalProperties: false
};

const learningRecordSummarySchema = {
  type: "object",
  required: [
    "total",
    "judged",
    "correct",
    "incorrect",
    "unchecked",
    "pending"
  ],
  properties: {
    total: { type: "integer", minimum: 0 },
    judged: { type: "integer", minimum: 0 },
    correct: { type: "integer", minimum: 0 },
    incorrect: { type: "integer", minimum: 0 },
    unchecked: { type: "integer", minimum: 0 },
    pending: { type: "integer", minimum: 0 }
  },
  additionalProperties: false
};

const learningRecordSessionItemSchema = {
  type: "object",
  required: [
    "taskId",
    "position",
    "itemType",
    "taskStage",
    "taskKind",
    "snapshotStatus",
    "item",
    "result",
    "verification",
    "answerMode",
    "errorCategory",
    "assistance",
    "operatorRole",
    "hintUsed",
    "hintLevel",
    "answerRevealed",
    "submittedAt"
  ],
  properties: {
    taskId: { type: "string" },
    position: { type: "integer", minimum: 1 },
    itemType: { type: "string", enum: ["new", "review"] },
    taskStage: { type: "string" },
    taskKind: { type: "string" },
    snapshotStatus: {
      type: "string",
      enum: ["available", "unavailable"]
    },
    item: dailyLearningItemSchema,
    result: anyOfNullable({
      type: "string",
      enum: ["correct", "incorrect", "unchecked"]
    }),
    verification: anyOfNullable({ type: "string" }),
    answerMode: anyOfNullable({ type: "string" }),
    errorCategory: anyOfNullable({ type: "string" }),
    assistance: { type: "string" },
    operatorRole: anyOfNullable({
      type: "string",
      enum: ["parent", "student", "legacy_unknown"]
    }),
    hintUsed: { type: "boolean" },
    hintLevel: { type: "integer", minimum: 0, maximum: 5 },
    answerRevealed: { type: "boolean" },
    submittedAt: anyOfNullable({ type: "string", format: "date-time" })
  },
  additionalProperties: false
};

const learningRecordSessionSchema = {
  type: "object",
  required: [
    "sessionId",
    "source",
    "status",
    "subject",
    "kind",
    "title",
    "learningDate",
    "timeZone",
    "startedAt",
    "terminalCompletedAt",
    "completedAt",
    "policyVersion",
    "summary"
  ],
  properties: {
    sessionId: { type: "string" },
    source: { type: "string", enum: ["web", "esp32_terminal"] },
    status: {
      type: "string",
      enum: ["pending_verification", "completed"]
    },
    subject: { type: "string", enum: ["chinese", "english"] },
    kind: { const: "dictation" },
    title: { type: "string" },
    learningDate: { type: "string", format: "date" },
    timeZone: { type: "string" },
    startedAt: { type: "string", format: "date-time" },
    terminalCompletedAt: anyOfNullable({
      type: "string",
      format: "date-time"
    }),
    completedAt: anyOfNullable({ type: "string", format: "date-time" }),
    policyVersion: { type: "string" },
    summary: learningRecordSummarySchema,
    items: {
      type: "array",
      items: learningRecordSessionItemSchema
    }
  },
  additionalProperties: false
};

const learningRecordListSchema = {
  type: "object",
  required: [
    "schemaVersion",
    "generatedAt",
    "childId",
    "pendingVerificationCount",
    "records"
  ],
  properties: {
    schemaVersion: { const: 1 },
    generatedAt: { type: "string", format: "date-time" },
    childId: { type: "string" },
    pendingVerificationCount: { type: "integer", minimum: 0 },
    records: {
      type: "array",
      items: learningRecordSessionSchema
    }
  },
  additionalProperties: false
};

const learningRecordDetailSchema = {
  type: "object",
  required: ["schemaVersion", "generatedAt", "childId", "record"],
  properties: {
    schemaVersion: { const: 1 },
    generatedAt: { type: "string", format: "date-time" },
    childId: { type: "string" },
    record: learningRecordSessionSchema
  },
  additionalProperties: false
};

const learningRecordVerificationResultSchema = {
  type: "object",
  required: ["schemaVersion", "childId", "record"],
  properties: {
    schemaVersion: { const: 1 },
    childId: { type: "string" },
    record: learningRecordSessionSchema
  },
  additionalProperties: false
};

const learningRecordVerificationInputSchema = {
  type: "object",
  required: ["eventId", "items"],
  properties: {
    eventId: {
      type: "string",
      minLength: 8,
      maxLength: 128,
      pattern: "^[A-Za-z0-9_.:-]{8,128}$"
    },
    items: {
      type: "array",
      minItems: 1,
      items: {
        oneOf: [
          {
            type: "object",
            required: ["taskId", "result"],
            properties: {
              taskId: {
                type: "string",
                pattern: "^[A-Za-z0-9_.:-]{1,160}$"
              },
              result: {
                type: "string",
                enum: ["correct", "unchecked"]
              }
            },
            additionalProperties: false
          },
          {
            type: "object",
            required: ["taskId", "result"],
            properties: {
              taskId: {
                type: "string",
                pattern: "^[A-Za-z0-9_.:-]{1,160}$"
              },
              result: { const: "incorrect" },
              errorCategory: anyOfNullable({ type: "string" })
            },
            additionalProperties: false
          }
        ]
      }
    }
  },
  additionalProperties: false
};

const legacyReportTextbookScopeSchema = {
  type: "object",
  required: ["label", "grade", "semester", "note"],
  properties: {
    label: anyOfNullable({ type: "string" }),
    grade: anyOfNullable({ type: "integer" }),
    semester: anyOfNullable({ type: "string" }),
    note: { type: "string" }
  },
  additionalProperties: false
};

const legacyReportSummarySchema = {
  type: "object",
  required: ["headline", "sentences", "nextStep"],
  properties: {
    headline: { type: "string" },
    sentences: {
      type: "array",
      items: { type: "string" }
    },
    nextStep: anyOfNullable({ type: "string" })
  },
  additionalProperties: false
};

const legacyReportTotalsSchema = {
  type: "object",
  required: [
    "mistakes",
    "activeMistakes",
    "masteredMistakes",
    "relearningMistakes",
    "attempts",
    "correctAttempts",
    "partialAttempts",
    "incorrectAttempts",
    "independentCorrectAttempts",
    "hintDependentCorrectAttempts",
    "hints"
  ],
  properties: {
    mistakes: { type: "integer", minimum: 0 },
    activeMistakes: { type: "integer", minimum: 0 },
    masteredMistakes: { type: "integer", minimum: 0 },
    relearningMistakes: { type: "integer", minimum: 0 },
    attempts: { type: "integer", minimum: 0 },
    correctAttempts: { type: "integer", minimum: 0 },
    partialAttempts: { type: "integer", minimum: 0 },
    incorrectAttempts: { type: "integer", minimum: 0 },
    independentCorrectAttempts: { type: "integer", minimum: 0 },
    hintDependentCorrectAttempts: { type: "integer", minimum: 0 },
    hints: { type: "integer", minimum: 0 }
  },
  additionalProperties: false
};

const legacyReportRatesSchema = {
  type: "object",
  required: [
    "accuracy",
    "independentCorrectRate",
    "hintDependencyRate",
    "independentAnswerRate"
  ],
  properties: {
    accuracy: anyOfNullable({ type: "number", minimum: 0, maximum: 1 }),
    independentCorrectRate: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    }),
    hintDependencyRate: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    }),
    independentAnswerRate: anyOfNullable({
      type: "number",
      minimum: 0,
      maximum: 1
    })
  },
  additionalProperties: false
};

const legacyReportKnowledgePointSchema = {
  type: "object",
  required: [
    "knowledgePoint",
    "unit",
    "unitTitle",
    "teachingUnitNo",
    "unitMatched",
    "mistakes",
    "activeMistakes",
    "masteredMistakes",
    "relearningMistakes",
    "attempts",
    "correctAttempts",
    "independentCorrectAttempts",
    "hintDependentAttempts",
    "hints",
    "mastery"
  ],
  properties: {
    knowledgePoint: { type: "string" },
    unit: anyOfNullable({ type: "string" }),
    unitTitle: anyOfNullable({ type: "string" }),
    teachingUnitNo: anyOfNullable({ type: "integer" }),
    unitMatched: { type: "boolean" },
    mistakes: { type: "integer", minimum: 0 },
    activeMistakes: { type: "integer", minimum: 0 },
    masteredMistakes: { type: "integer", minimum: 0 },
    relearningMistakes: { type: "integer", minimum: 0 },
    attempts: { type: "integer", minimum: 0 },
    correctAttempts: { type: "integer", minimum: 0 },
    independentCorrectAttempts: { type: "integer", minimum: 0 },
    hintDependentAttempts: { type: "integer", minimum: 0 },
    hints: { type: "integer", minimum: 0 },
    mastery: anyOfNullable({ type: "integer", minimum: 0, maximum: 100 })
  },
  additionalProperties: false
};

const legacyReportMasteryChangeSchema = {
  type: "object",
  required: [
    "knowledgePoint",
    "previousStatus",
    "nextStatus",
    "outcome",
    "independent",
    "createdAt"
  ],
  properties: {
    knowledgePoint: { type: "string" },
    previousStatus: anyOfNullable({ type: "string" }),
    nextStatus: anyOfNullable({ type: "string" }),
    outcome: anyOfNullable({ type: "string" }),
    independent: anyOfNullable({ type: "boolean" }),
    createdAt: anyOfNullable({ type: "string", format: "date-time" })
  },
  additionalProperties: false
};

const legacyReportMasteryChangesSchema = {
  type: "object",
  required: ["toMastered", "toRelearning", "items"],
  properties: {
    toMastered: { type: "integer", minimum: 0 },
    toRelearning: { type: "integer", minimum: 0 },
    items: {
      type: "array",
      items: legacyReportMasteryChangeSchema
    }
  },
  additionalProperties: false
};

const legacyReportSchema = {
  type: "object",
  required: [
    "reportType",
    "periodKey",
    "createdAt",
    "snapshotStatus",
    "textbookScope"
  ],
  properties: {
    reportType: { type: "string", enum: ["daily", "weekly"] },
    periodKey: { type: "string", format: "date" },
    createdAt: { type: "string", format: "date-time" },
    snapshotStatus: {
      type: "string",
      enum: ["available", "unavailable"]
    },
    textbookScope: legacyReportTextbookScopeSchema,
    unavailableReason: {
      type: "string",
      enum: ["snapshot_payload_unavailable"]
    },
    period: {
      type: "object",
      required: ["from", "to"],
      properties: {
        from: anyOfNullable({ type: "string", format: "date-time" }),
        to: anyOfNullable({ type: "string", format: "date-time" })
      },
      additionalProperties: false
    },
    hasData: { type: "boolean" },
    insufficientData: { type: "boolean" },
    dueCount: anyOfNullable({ type: "integer", minimum: 0 }),
    summary: legacyReportSummarySchema,
    totals: legacyReportTotalsSchema,
    rates: legacyReportRatesSchema,
    knowledgePoints: {
      type: "array",
      items: legacyReportKnowledgePointSchema
    },
    masteryChanges: legacyReportMasteryChangesSchema,
    limitations: {
      type: "array",
      items: { type: "string" }
    }
  },
  additionalProperties: false
};

const legacyReportListSchema = {
  type: "object",
  required: [
    "schemaVersion",
    "childId",
    "generatedAt",
    "count",
    "reports"
  ],
  properties: {
    schemaVersion: { const: 1 },
    childId: { type: "string" },
    generatedAt: { type: "string", format: "date-time" },
    count: { type: "integer", minimum: 0 },
    reports: {
      type: "array",
      items: {
        type: "object",
        required: [
          "reportType",
          "periodKey",
          "createdAt",
          "textbookLabel",
          "snapshotStatus"
        ],
        properties: {
          reportType: {
            type: "string",
            enum: ["daily", "weekly"]
          },
          periodKey: { type: "string", format: "date" },
          createdAt: { type: "string", format: "date-time" },
          textbookLabel: anyOfNullable({ type: "string" }),
          snapshotStatus: {
            type: "string",
            enum: ["available", "unavailable"]
          }
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const legacyReportDetailSchema = {
  type: "object",
  required: ["schemaVersion", "childId", "generatedAt", "report"],
  properties: {
    schemaVersion: { const: 1 },
    childId: { type: "string" },
    generatedAt: { type: "string", format: "date-time" },
    report: legacyReportSchema
  },
  additionalProperties: false
};

const learningRecordSessionPathParameter = {
  name: "sessionId",
  in: "path",
  required: true,
  description: "学习场次的不透明编号。",
  schema: {
    type: "string",
    pattern: "^[A-Za-z0-9_.:-]{4,160}$"
  }
};

const dailyChildPathParameter = {
  name: "child_id",
  in: "path",
  required: true,
  description: "当前家庭中的孩子编号；跨家庭与不存在返回同一 404。",
  schema: { type: "string", pattern: "^[A-Za-z0-9_-]+$" }
};

const dailyRecordPathParameter = {
  name: "record_id",
  in: "path",
  required: true,
  description: "已提交学习记录的不透明编号。",
  schema: {
    type: "string",
    pattern: "^[A-Za-z0-9_.:-]{4,160}$"
  }
};

const dailyAssetPathParameter = {
  name: "asset_ref",
  in: "path",
  required: true,
  description: "已提交快照引用的不透明附件编号。",
  schema: {
    type: "string",
    pattern: "^[A-Za-z0-9_.:-]{4,160}$"
  }
};

const privateDailyLearningHeaders = {
  "Cache-Control": {
    description: "禁止浏览器共享缓存、CDN 和 Service Worker 持久缓存。",
    schema: { type: "string", enum: ["private, no-store"] }
  }
};

const privateDailyAssetHeaders = {
  "Cache-Control": {
    description: "私有附件响应不得进入共享缓存或转换代理。",
    schema: {
      type: "string",
      enum: ["private, no-store, no-transform"]
    }
  },
  "Content-Disposition": {
    schema: { type: "string", enum: ["inline"] }
  },
  "Cross-Origin-Resource-Policy": {
    schema: { type: "string", enum: ["same-origin"] }
  },
  "X-Content-Type-Options": {
    schema: { type: "string", enum: ["nosniff"] }
  }
};

const components = {
  schemas: {
    Error: errorSchema,
    Attachment: attachmentSchema,
    AttachmentCrop: attachmentCropSchema,
    Question: questionSchema,
    QuestionScanRegion: questionScanRegionSchema,
    CandidateFailure: candidateFailureSchema,
    QuestionScanPart: questionScanPartSchema,
    QuestionScanPartInput: questionScanPartInputSchema,
    QuestionScanCandidate: questionScanCandidateSchema,
    QuestionScan: questionScanSchema,
    QuestionScanOcrBlock: questionScanOcrBlockSchema,
    QuestionScanOcrQuestion: questionScanOcrQuestionSchema,
    QuestionScanOcr: questionScanOcrSchema,
    QuestionList: questionListSchema,
    QuestionGroup: questionGroupSchema,
    CreateQuestionGroupInput: createQuestionGroupInputSchema,
    UpdateQuestionGroupInput: updateQuestionGroupInputSchema,
    AddQuestionGroupItemsInput: addQuestionGroupItemsInputSchema,
    TagSummary: tagSummarySchema,
    TagList: tagListSchema,
    SetQuestionTagsInput: setQuestionTagsInputSchema,
    QuestionSubjectInput: questionSubjectInputSchema,
    Mistake: mistakeSchema,
    MistakePart: mistakePartSchema,
    MistakePartInput: mistakePartInputSchema,
    DiagnosisPartInput: diagnosisPartInputSchema,
    Diagnosis: diagnosisSchema,
    AttemptResult: attemptResultSchema,
    HintResult: hintResultSchema,
    FollowUpResult: followUpResultSchema,
    Textbook: textbookSchema,
    Student: studentSchema,
    Family: familySchema,
    FamilyUser: familyUserSchema,
    FamilyQuota: familyQuotaSchema,
    QuestionBankQuestionSummary: questionBankQuestionSummarySchema,
    QuestionBankQuestion: questionBankQuestionSchema,
    CurriculumPoint: curriculumPointSchema,
    Curriculum: curriculumSchema,
    Bootstrap: bootstrapSchema,
    CurriculumSwitchPreview: curriculumSwitchPreviewSchema,
    CurriculumSwitchLog: curriculumSwitchLogSchema,
    UnmappedCurriculum: unmappedCurriculumSchema,
    ExtractionResult: extractionResultSchema,
    EditSessionResult: editSessionResultSchema,
    UpdateResult: updateResultSchema,
    ImportQuestionScanInput: importQuestionScanInputSchema,
    AnalyzeQuestionScanInput: analyzeQuestionScanInputSchema,
    CandidateExpectedVersionInput: candidateExpectedVersionInputSchema,
    SplitQuestionScanCandidateInput: splitQuestionScanCandidateInputSchema,
    MergeQuestionScanCandidateInput: mergeQuestionScanCandidateInputSchema,
    CreateManualQuestionScanCandidateInput:
      createManualQuestionScanCandidateInputSchema,
    ConfirmQuestionScanBoxesInput: confirmQuestionScanBoxesInputSchema,
    ConfirmQuestionScanBoxesResult: confirmQuestionScanBoxesResultSchema,
    MasteryEvidence: masteryEvidenceSchema,
    KnowledgePointSummary: knowledgePointSummarySchema,
    KnowledgeCard: knowledgeCardSchema,
    KnowledgeBase: knowledgeBaseSchema,
    KnowledgeSearchResult: knowledgeSearchSchema,
    DailyFeedback: dailyFeedbackSchema,
    WeeklyFeedback: weeklyFeedbackSchema,
    FeedbackCalendar: feedbackCalendarSchema,
    FeedbackDay: feedbackDaySchema,
    Dashboard: dashboardSchema,
    OperationsMetrics: operationsMetricsSchema,
    Tool: toolSchema,
    AiStatus: aiStatusSchema,
    Health: healthSchema,
    DeleteAllResult: deleteAllResultSchema,
    CreateMistakeInput: createMistakeInputSchema,
    UpdateMistakeInput: updateMistakeInputSchema,
    DiagnoseInput: diagnoseInputSchema,
    AttemptInput: attemptInputSchema,
    HintInput: hintInputSchema,
    FollowUpInput: followUpInputSchema,
    CurriculumPreviewInput: curriculumPreviewInputSchema,
    CurriculumExecuteInput: curriculumExecuteInputSchema,
    ResolveCurriculumInput: resolveCurriculumInputSchema,
    EditSessionInput: editSessionInputSchema,
    ExtractAttachmentInput: extractAttachmentInputSchema,
    CreateQuestionScanInput: createQuestionScanInputSchema,
    QuestionScanSelectionInput: questionScanSelectionInputSchema,
    UpdateQuestionScanCandidateInput: updateQuestionScanCandidateInputSchema,
    VocabItem: vocabItemSchema,
    VocabItemsResponse: vocabItemsResponseSchema,
    VocabEntryInput: vocabEntryInputSchema,
    VocabItemsInput: vocabItemsInputSchema,
    VocabItemsCreated: vocabItemsCreatedSchema,
    VocabItemPatch: vocabItemPatchSchema,
    VocabReviewTodayItem: vocabReviewTodayItemSchema,
    VocabReviewToday: vocabReviewTodaySchema,
    VocabReviewEntry: vocabReviewEntrySchema,
    VocabReviewsInput: vocabReviewsInputSchema,
    VocabReviewsResult: vocabReviewsResultSchema,
    VocabSettings: vocabSettingsSchema,
    VocabSettingsInput: vocabSettingsInputSchema,
    VocabTrainingPlan: vocabTrainingPlanSchema,
    VocabTrainingPlanInput: vocabTrainingPlanInputSchema,
    VocabTextbookSummary: vocabTextbookSummarySchema,
    VocabTextbooks: vocabTextbooksSchema,
    VocabDictationItem: vocabDictationItemSchema,
    VocabDictation: vocabDictationSchema,
    VocabCatalogLesson: vocabCatalogLessonSchema,
    VocabCatalogUnit: vocabCatalogUnitSchema,
    VocabCatalogTextbook: vocabCatalogTextbookSchema,
    VocabCatalog: vocabCatalogSchema,
    VocabOccurrence: vocabOccurrenceSchema,
    VocabOccurrenceUnit: vocabOccurrenceUnitSchema,
    VocabOccurrences: vocabOccurrencesSchema,
    VocabOccurrencePatch: vocabOccurrencePatchSchema,
    VocabWordbookInput: vocabWordbookInputSchema,
    VocabWordbookCreated: vocabWordbookCreatedSchema,
    VocabWordbookPatch: vocabWordbookPatchSchema,
    VocabWordbookDeleted: vocabWordbookDeletedSchema,
    VocabAudioJob: vocabAudioJobSchema,
    VocabAudioJobStarted: vocabAudioJobStartedSchema,
    VocabAudioSummary: vocabAudioSummarySchema,
    VocabAudioJobInput: vocabAudioJobInputSchema,
    VocabWordbookImportInput: vocabWordbookImportInputSchema,
    VocabWordbookImportRow: vocabWordbookImportRowSchema,
    VocabWordbookImport: vocabWordbookImportSchema,
    DailyLearningRecord: dailyLearningRecordSchema,
    DailyLearningList: dailyLearningListSchema,
    DailyLearningRecordDetail: dailyLearningRecordDetailSchema,
    LearningRecordSummary: learningRecordSummarySchema,
    LearningRecordSessionItem: learningRecordSessionItemSchema,
    LearningRecordSession: learningRecordSessionSchema,
    LearningRecordList: learningRecordListSchema,
    LearningRecordDetail: learningRecordDetailSchema,
    LearningRecordVerificationResult:
      learningRecordVerificationResultSchema,
    LearningRecordVerificationInput:
      learningRecordVerificationInputSchema,
    LegacyReportList: legacyReportListSchema,
    LegacyReportDetail: legacyReportDetailSchema
  }
};

const paths = {
  "/api/health": {
    get: {
      tags: ["系统"],
      summary: "健康检查",
      description: "返回服务可用性、数据库 schema 版本和可调用工具数量。可用于容器健康检查。",
      operationId: "getHealth",
      responses: {
        200: jsonResponse(
          "服务正常",
          ref("Health"),
          { ok: true, schemaVersion: 17, toolCount: 9 }
        )
      }
    }
  },
  "/api/learning/v2/sessions": {
    post: {
      tags: ["学习"],
      summary: "创建学习会话",
      description:
        "由后端根据登录家庭、当前孩子、到期内容、近期错词、家长训练计划和教材选择会话；听写按每日数量与活跃时间双限额生成计划快照，请求体不能指定租户或孩子。",
      operationId: "createLearningSession",
      parameters: [familySessionHeader],
      requestBody: requestBody({
        type: "object",
        required: ["kind", "subject"],
        properties: {
          kind: { type: "string", enum: ["math", "dictation"] },
          subject: { type: "string", enum: ["math", "chinese", "english"] },
          timeBudgetSeconds: {
            type: "integer",
            minimum: 300,
            maximum: 1800,
            default: 900
          },
          requestId: { type: "string", minLength: 1, maxLength: 200 }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("学习会话与当前任务", learningSessionSchema),
        401: errorResponse("需要有效的家庭会话"),
        422: errorResponse("会话类型、学科或当前孩子内容不可用")
      }
    }
  },
  "/api/learning/v2/sessions/{sessionId}": {
    get: {
      tags: ["学习"],
      summary: "读取并恢复学习会话",
      description: "会话、任务、当前页面和允许动作均由学习后端生成。跨家庭或跨孩子返回不可见错误。",
      operationId: "getLearningSession",
      parameters: [
        familySessionHeader,
        { name: "sessionId", in: "path", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("当前学习会话", learningSessionSchema),
        404: errorResponse("学习会话不存在或无权访问")
      }
    }
  },
  "/api/learning/v2/sessions/{sessionId}/tasks/{taskId}/assets/{assetRef}": {
    get: {
      tags: ["学习"],
      summary: "读取数学任务原题图片",
      description:
        "仅返回当前家庭、当前孩子、指定学习会话与任务快照中签发的原题图片，可能来自 OCR 保存的原题区域或题目中的示意图；不包含学生作答或录题草稿图片。assetRef 为不透明引用，不暴露附件编号、存储键、内部路径或当前题库图片。调用方必须携带家庭会话；图片请求与学习接口使用同一权限边界。",
      operationId: "getLearningTaskAsset",
      parameters: [
        familySessionHeader,
        { name: "sessionId", in: "path", required: true, schema: { type: "string" } },
        { name: "taskId", in: "path", required: true, schema: { type: "string" } },
        { name: "assetRef", in: "path", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: binaryResponse("授权的数学题面图片", "image/*"),
        401: errorResponse("需要有效的家庭会话"),
        404: errorResponse("任务图片不存在、文件缺失或无权访问")
      }
    }
  },
  "/api/learning/v2/sessions/{sessionId}/events": {
    post: {
      tags: ["学习"],
      summary: "提交学习动作",
      description:
        "只提交原始动作和作答，不能提交独立完成或掌握结论。听写人工核对统一使用 submit_manual_check，学生与家长使用同一学生端提交路径，实际操作者只用于审计；eventId 在同一孩子作用域内幂等，重复提交返回原结果。",
      operationId: "submitLearningEvent",
      parameters: [
        familySessionHeader,
        { name: "sessionId", in: "path", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["eventId", "kind"],
        properties: {
          eventId: { type: "string", minLength: 1, maxLength: 200 },
          kind: {
            type: "string",
            enum: [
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
          },
          payload: { type: "object", additionalProperties: true }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的学习会话与可选反馈", learningSessionSchema),
        404: errorResponse("学习会话不存在或无权访问"),
        409: errorResponse("事件与当前会话状态冲突")
      }
    }
  },
  "/api/learning/v2/record-sessions": {
    get: {
      tags: ["学习"],
      summary: "列出孩子的听写场次记录",
      description:
        "按真实学习场次返回当前家庭、当前孩子的英语或语文听写记录。ESP32 终端上报先进入 pending_verification，不进入已完成统计；status 可筛选待核对或已完成。响应使用 Cache-Control: private, no-store。",
      operationId: "listLearningRecordSessions",
      parameters: [
        familySessionHeader,
        {
          name: "status",
          in: "query",
          required: false,
          description: "只返回指定状态的场次记录。",
          schema: {
            type: "string",
            enum: ["pending_verification", "completed"]
          }
        }
      ],
      responses: {
        200: {
          ...jsonResponse("学习场次记录列表", ref("LearningRecordList")),
          headers: privateDailyLearningHeaders
        },
        400: errorResponse("状态筛选参数非法"),
        401: errorResponse("需要有效的家庭会话"),
        403: errorResponse("当前身份不能访问学习场次记录"),
        404: errorResponse("当前孩子不存在或不属于当前家庭")
      }
    }
  },
  "/api/learning/v2/record-sessions/{sessionId}": {
    get: {
      tags: ["学习"],
      summary: "读取单场学习记录详情",
      description:
        "只返回当前家庭、当前孩子的不可变目标快照、逐项 final 结果、核对方式与人工操作者审计信息。缺失快照显式返回 snapshotStatus=unavailable，不从当前词书回填。响应使用 Cache-Control: private, no-store。",
      operationId: "getLearningRecordSession",
      parameters: [
        familySessionHeader,
        learningRecordSessionPathParameter
      ],
      responses: {
        200: {
          ...jsonResponse("学习场次记录详情", ref("LearningRecordDetail")),
          headers: privateDailyLearningHeaders
        },
        401: errorResponse("需要有效的家庭会话"),
        403: errorResponse("当前身份不能访问学习场次记录"),
        404: errorResponse("学习场次不存在或无权访问")
      }
    }
  },
  "/api/learning/v2/record-sessions/{sessionId}/verification": {
    post: {
      tags: ["学习"],
      summary: "确认 ESP32 听写场次核对结果",
      description:
        "学生与家长共用此学端写接口；items 必须完整且唯一覆盖场次全部目标，逐项提交 correct、incorrect 或 unchecked。前两者使用统一 manual_check，操作者仅用于审计；unchecked 不写证据、掌握或调度，也不消费复习实例。相同 eventId 重放返回原结果，不同载荷复用 eventId 或已完成场次再次判题返回 409。整个提交在同一事务中完成。",
      operationId: "verifyLearningRecordSession",
      parameters: [
        familySessionHeader,
        learningRecordSessionPathParameter
      ],
      requestBody: requestBody(ref("LearningRecordVerificationInput")),
      responses: {
        200: {
          ...jsonResponse(
            "完成后的学习场次记录",
            ref("LearningRecordVerificationResult")
          ),
          headers: privateDailyLearningHeaders
        },
        400: errorResponse("核对项缺项、重复、字段或结果非法"),
        401: errorResponse("需要有效的家庭会话"),
        403: errorResponse("当前身份不能核对学习场次"),
        404: errorResponse("学习场次不存在或无权访问"),
        409: errorResponse("场次状态、策略、快照或幂等标识冲突"),
        413: errorResponse("请求体过大")
      }
    }
  },
  "/api/learning/v2/audio/{audioId}": {
    get: {
      tags: ["学习"],
      summary: "读取听写音频",
      description: "audioId 必须由当前孩子、会话与任务签发；浏览器家庭会话不能访问其他家庭音频。",
      operationId: "getLearningAudio",
      parameters: [
        familySessionHeader,
        { name: "audioId", in: "path", required: true, schema: { type: "string" } },
        { name: "format", in: "query", required: false, schema: { type: "string", enum: ["mp3", "ogg"], default: "mp3" } }
      ],
      responses: {
        200: binaryResponse("授权的听写音频", "audio/*"),
        401: errorResponse("需要有效的家庭会话"),
        404: errorResponse("音频不存在、已过期或无权访问")
      }
    }
  },
  "/api/learning/v2/progress": {
    get: {
      tags: ["学习"],
      summary: "读取当前孩子的掌握进度与复习安排",
      description:
        "只返回当前家庭和当前孩子的 learning v2 掌握证据汇总，包含知识阶段、稳定知识点、到期复习和系统建议的最小知识缺口。",
      operationId: "getLearningProgress",
      parameters: [familySessionHeader],
      responses: {
        200: jsonResponse("学习进度与复习计划", {
          type: "object",
          required: ["student", "summary", "knowledgePoints", "reviewPlan"],
          additionalProperties: true
        }),
        401: errorResponse("需要有效的家庭会话")
      }
    }
  },
  "/api/learning/v2/reports/weekly": {
    get: {
      tags: ["学习", "反馈"],
      summary: "生成基于 learning v2 证据的学习周报",
      description:
        "按指定结束时间向前汇总 7 天的真实作答、独立正确、提示使用、稳定知识点和优先缺口，并给出可执行家长行动。",
      operationId: "getLearningWeeklyReport",
      parameters: [
        familySessionHeader,
        { name: "to", in: "query", required: false, schema: { type: "string", format: "date-time" } }
      ],
      responses: {
        200: jsonResponse("learning v2 周报", {
          type: "object",
          required: ["period", "totals", "knowledgePoints", "parentAction"],
          additionalProperties: true
        }),
        400: errorResponse("时间范围无效"),
        401: errorResponse("需要有效的家庭会话")
      }
    }
  },
  "/api/learning/v2/reports/history": {
    get: {
      tags: ["学习", "反馈"],
      summary: "只读列出当前孩子的历史报告快照",
      description:
        "只读返回当前家庭、当前孩子的旧版日报/周报快照元数据，按报告日期倒序排列。历史报告只来自 report_snapshots 保存事实，不读取当前题库或重新生成；损坏快照明确标记 snapshotStatus=unavailable。响应和错误均使用 Cache-Control: private, no-store。",
      operationId: "listLegacyLearningReports",
      parameters: [familySessionHeader],
      responses: {
        200: {
          ...jsonResponse("历史报告快照列表", ref("LegacyReportList")),
          headers: privateDailyLearningHeaders
        },
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前身份不能查看历史报告"),
        404: errorResponse("当前家庭中没有选中的孩子"),
        503: errorResponse("历史报告暂不可用")
      }
    }
  },
  "/api/learning/v2/reports/history/{reportType}/{periodKey}": {
    get: {
      tags: ["学习", "反馈"],
      summary: "只读读取单份历史报告快照详情",
      description:
        "只读返回当前家庭、当前孩子已保存的一份旧版日报或周报。内容按保存时的教材与统计口径展示，不从当前题库存量补算；快照缺失或损坏时显式返回 snapshotStatus=unavailable。响应和错误均使用 Cache-Control: private, no-store。",
      operationId: "getLegacyLearningReport",
      parameters: [
        familySessionHeader,
        {
          name: "reportType",
          in: "path",
          required: true,
          description: "历史报告类型。",
          schema: { type: "string", enum: ["daily", "weekly"] }
        },
        {
          name: "periodKey",
          in: "path",
          required: true,
          description: "历史报告归属日期 YYYY-MM-DD。",
          schema: { type: "string", format: "date" }
        }
      ],
      responses: {
        200: {
          ...jsonResponse("历史报告快照详情", ref("LegacyReportDetail")),
          headers: privateDailyLearningHeaders
        },
        400: errorResponse("报告类型或日期格式非法"),
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前身份不能查看历史报告"),
        404: errorResponse("当前孩子或历史报告不存在"),
        405: errorResponse("历史报告接口只支持只读查询"),
        503: errorResponse("历史报告暂不可用")
      }
    }
  },
  "/api/parent/children/{child_id}/daily-learning": {
    get: {
      tags: ["学习", "家庭"],
      summary: "读取孩子的每日学习明细",
      description:
        "家长只读接口。只返回服务端已提交的学习事实，不读取当前题库或待复习队列；历史题面、词条和日期来自不可变快照。应按家庭时区当日查询，允许查看历史日期，不能查询未来。summary 始终统计整个日期且不随 subject 过滤；游标冻结当日概览和排序集合，不静默截断。响应和错误均使用 Cache-Control: private, no-store。",
      operationId: "getChildDailyLearning",
      parameters: [
        familySessionHeader,
        dailyChildPathParameter,
        {
          name: "date",
          in: "query",
          required: false,
          description:
            "YYYY-MM-DD；省略时取服务端按家庭时区计算的当天。",
          schema: { type: "string", format: "date" }
        },
        {
          name: "subject",
          in: "query",
          required: false,
          description: "只过滤记录集合，不改变整日 summary。",
          schema: {
            type: "string",
            enum: ["english", "chinese", "math"]
          }
        },
        {
          name: "cursor",
          in: "query",
          required: false,
          description: "上一页返回的不透明 HMAC 游标。",
          schema: { type: "string", maxLength: 4096 }
        },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 30
          }
        }
      ],
      responses: {
        200: {
          ...jsonResponse("当日学习明细页", ref("DailyLearningList")),
          headers: privateDailyLearningHeaders
        },
        400: errorResponse("日期、学科、游标或分页参数非法"),
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前账号没有家长明细访问能力"),
        404: errorResponse("孩子不存在、已归档或不属于当前家庭"),
        409: errorResponse(
          "游标属于其他家庭、孩子、日期或学科",
          { error: "分页游标不能用于其他家庭、孩子、日期或学科" }
        ),
        410: errorResponse(
          "游标已过期或记录修订代次已变化",
          { error: "分页游标已过期，请重新加载该日期" }
        ),
        503: errorResponse("每日学习明细暂不可用")
      }
    }
  },
  "/api/parent/children/{child_id}/daily-learning/records/{record_id}": {
    get: {
      tags: ["学习", "家庭"],
      summary: "读取单条学习明细",
      description:
        "仅返回当前家庭和指定孩子的一条不可变已提交记录及系统更正历史。缺失快照显式返回 snapshotStatus=unavailable，不得从当前题库回填。",
      operationId: "getChildDailyLearningRecord",
      parameters: [
        familySessionHeader,
        dailyChildPathParameter,
        dailyRecordPathParameter
      ],
      responses: {
        200: {
          ...jsonResponse(
            "单条学习记录与更正历史",
            ref("DailyLearningRecordDetail")
          ),
          headers: privateDailyLearningHeaders
        },
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前账号没有家长明细访问能力"),
        404: errorResponse("孩子、记录不存在或不属于当前家庭"),
        503: errorResponse("每日学习明细暂不可用")
      }
    }
  },
  "/api/parent/children/{child_id}/daily-learning/assets/{asset_ref}": {
    get: {
      tags: ["学习", "家庭"],
      summary: "读取已提交快照的受权附件",
      description:
        "只在附件被当前家庭、当前孩子的已提交记录快照引用时可读；不暴露内部路径。响应禁止共享缓存、MIME 嗅探和跨源嵌入。",
      operationId: "getChildDailyLearningAsset",
      parameters: [
        familySessionHeader,
        dailyChildPathParameter,
        dailyAssetPathParameter
      ],
      responses: {
        200: {
          description: "受权图片附件",
          headers: privateDailyAssetHeaders,
          content: {
            "image/jpeg": { schema: { type: "string", format: "binary" } },
            "image/png": { schema: { type: "string", format: "binary" } },
            "image/webp": { schema: { type: "string", format: "binary" } }
          }
        },
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前账号没有家长明细访问能力"),
        404: errorResponse("孩子、附件不存在或不属于当前家庭"),
        503: errorResponse("每日学习明细暂不可用")
      }
    }
  },
  "/api/parent/learning-records": {
    get: {
      tags: ["学习", "家庭"],
      summary: "只读列出孩子的学习场次记录",
      description:
        "家长管理端只读接口。必须指定当前家庭中的 childId，可按状态查看 ESP32 待核对和已完成听写场次；不提供家长专属判题、重评或远程核对能力。响应和错误均使用 Cache-Control: private, no-store。",
      operationId: "listParentLearningRecords",
      parameters: [
        familySessionHeader,
        {
          name: "childId",
          in: "query",
          required: true,
          description: "当前家庭中的孩子编号。",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]+$" }
        },
        {
          name: "status",
          in: "query",
          required: false,
          description: "只返回指定状态的场次记录。",
          schema: {
            type: "string",
            enum: ["pending_verification", "completed"]
          }
        }
      ],
      responses: {
        200: {
          ...jsonResponse("孩子的学习场次记录列表", ref("LearningRecordList")),
          headers: privateDailyLearningHeaders
        },
        400: errorResponse("状态筛选参数非法"),
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前身份不能访问学习记录"),
        404: errorResponse("孩子不存在或不属于当前家庭")
      }
    }
  },
  "/api/parent/learning-records/{sessionId}": {
    get: {
      tags: ["学习", "家庭"],
      summary: "只读查看单场学习记录",
      description:
        "家长管理端只读详情。仅返回当前家庭中的场次快照与逐项结果，不提供判断控件或写入接口；跨家庭、跨孩子和不存在的场次统一不可见。响应和错误均使用 Cache-Control: private, no-store。",
      operationId: "getParentLearningRecord",
      parameters: [
        familySessionHeader,
        learningRecordSessionPathParameter,
        {
          name: "childId",
          in: "query",
          required: false,
          description: "可选的孩子编号；提供时必须属于当前家庭。",
          schema: { type: "string", pattern: "^[A-Za-z0-9_-]+$" }
        }
      ],
      responses: {
        200: {
          ...jsonResponse("学习场次记录详情", ref("LearningRecordDetail")),
          headers: privateDailyLearningHeaders
        },
        401: errorResponse("需要有效的家长会话"),
        403: errorResponse("当前身份不能访问学习记录"),
        404: errorResponse("孩子、学习场次不存在或不属于当前家庭")
      }
    }
  },
  "/api/tools": {
    get: {
      tags: ["系统"],
      summary: "列出受控学习工具",
      description:
        "返回 Agent/UI 可用的工具定义，包括权限、是否需要幂等键、超时和输入/输出 Schema。",
      operationId: "listTools",
      responses: {
        200: jsonResponse(
          "工具定义列表",
          {
            type: "object",
            required: ["tools"],
            properties: {
              tools: { type: "array", items: ref("Tool") }
            },
            additionalProperties: false
          }
        )
      }
    }
  },
  "/api/ai/status": {
    get: {
      tags: ["系统"],
      summary: "读取模型配置状态",
      description:
        "只返回模型网关的配置摘要和降级策略，不返回 API Key。未配置时系统使用本地规则。",
      operationId: "getAiStatus",
      responses: {
        200: jsonResponse(
          "模型网关配置状态",
          ref("AiStatus"),
          {
            configured: true,
            provider: "deepseek",
            model: "deepseek-chat",
            timeoutMs: 30000,
            maxRetries: 2,
            maxInputChars: 24000,
            rateLimitPerMinute: 0,
            maxOutputTokens: 1200,
            temperature: 0.2,
            stream: false,
            configurationErrors: [],
            fallback: "local_rules",
            promptVersion: "diagnosis-v1"
          }
        )
      }
    }
  },
  "/api/ai/test": {
    post: {
      tags: ["系统"],
      summary: "测试模型连通性",
      description:
        "主动调用一次已配置的模型网关进行连通性测试。未配置或网络失败时返回失败摘要，不写入学习数据。",
      operationId: "testAiConnection",
      responses: {
        200: jsonResponse(
          "测试结果",
          {
            type: "object",
            required: ["ok"],
            properties: {
              ok: { type: "boolean" },
              provider: { type: "string" },
              model: { type: "string" },
              latencyMs: { type: ["number", "null"] },
              message: { type: "string" }
            },
            additionalProperties: true
          }
        )
      }
    }
  },
  "/api/bootstrap": {
    get: {
      tags: ["系统"],
      summary: "读取界面启动数据",
      description:
        "一次返回当前学生、当前教材、可选教材、当前教材知识点和映射版本，供前端首屏加载。",
      operationId: "getBootstrap",
      responses: {
        200: jsonResponse("启动数据", ref("Bootstrap"))
      }
    }
  },
  "/api/openapi.json": {
    get: {
      tags: ["系统"],
      summary: "获取 OpenAPI 3.1 契约",
      description:
        "机器可读契约，可直接导入 Swagger Editor、Postman、Insomnia 或代码生成器。servers[0].url 会按当前请求的 Host / 反向代理头动态生成。",
      operationId: "getOpenApiDocument",
      responses: {
        200: jsonResponse(
          "OpenAPI 文档",
          { type: "object", additionalProperties: true }
        )
      }
    }
  },
  "/api/docs": {
    get: {
      tags: ["系统"],
      summary: "交互式 API 文档页",
      description:
        "零外部依赖的 Swagger 风格阅读器，支持搜索、请求示例、Try it out 和 cURL 复制。",
      operationId: "getApiDocsPage",
      responses: {
        200: {
          description: "API 文档 HTML",
          content: {
            "text/html": { schema: { type: "string" } }
          }
        }
      }
    }
  },

  "/api/curriculum": {
    get: {
      tags: ["教材"],
      summary: "读取教材目录与编排",
      description:
        "返回当前学生、当前教材、可选教材、教材单元和知识点编排。人教版与北师大版同时存在，互不删除。",
      operationId: "getCurriculum",
      responses: {
        200: jsonResponse("教材目录与编排", ref("Curriculum"))
      }
    }
  },
  "/api/curriculum/unmapped": {
    get: {
      tags: ["教材"],
      summary: "读取未映射错题",
      description:
        "返回当前教材下状态为“当前教材未覆盖/待归类”的错题，以及可用于人工处理的目标知识点。",
      operationId: "getUnmappedCurriculumMistakes",
      responses: {
        200: jsonResponse("未映射错题与目标知识点", ref("UnmappedCurriculum"))
      }
    }
  },
  "/api/curriculum/switch/preview": {
    post: {
      tags: ["教材"],
      summary: "预演教材切换",
      description:
        "只读预演：计算逐题映射、需人工确认项、未覆盖项，以及掌握度、复习队列和历史报告的影响。取消预演不会修改任何数据。",
      operationId: "previewCurriculumSwitch",
      requestBody: requestBody(
        ref("CurriculumPreviewInput"),
        { example: { targetTextbookId: 4 } }
      ),
      responses: {
        200: jsonResponse(
          "预演结果",
          ref("CurriculumSwitchPreview")
        ),
        400: errorResponse("目标教材无效", { error: "目标教材无效" }),
        404: errorResponse("没有找到当前学生或目标教材")
      }
    }
  },
  "/api/curriculum/switch/execute": {
    post: {
      tags: ["教材"],
      summary: "执行教材切换",
      description:
        "确认预演后在一个事务中切换当前学生教材并重映射错题；失败完整回滚。previewToken、映射选择和未覆盖确认必须与预演一致。重复请求需使用同一个 Idempotency-Key。",
      operationId: "executeCurriculumSwitch",
      parameters: [idempotencyKeyParameter()],
      requestBody: requestBody(ref("CurriculumExecuteInput")),
      responses: {
        200: jsonResponse(
          "切换结果",
          {
            allOf: [ref("CurriculumSwitchLog")],
            description:
              "返回审计日志；幂等重放时附带 idempotentReplay=true，已切换时附带 alreadyCurrent=true。"
          }
        ),
        400: errorResponse("缺少幂等键或参数无效"),
        409: errorResponse("预演已过期、映射冲突或存在未确认项"),
        500: errorResponse("事务失败，已完整回滚")
      }
    }
  },
  "/api/curriculum/switches": {
    get: {
      tags: ["教材"],
      summary: "查询教材切换审计日志",
      description:
        "按学生读取不可篡改的切换记录。可按错题编号追溯该题每次切换前后的教材、知识点和映射结果，支持 A→B→A。",
      operationId: "listCurriculumSwitches",
      parameters: [
        {
          name: "mistakeId",
          in: "query",
          required: false,
          description: "只返回涉及该错题的切换记录",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "limit",
          in: "query",
          required: false,
          description: "返回条数，默认 20，最大 100",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 20 }
        }
      ],
      responses: {
        200: {
          description: "审计日志列表",
          content: {
            "application/json": {
              schema: {
                type: "array",
                items: ref("CurriculumSwitchLog")
              }
            }
          }
        }
      }
    }
  },
  "/api/curriculum/mistakes/{mistakeId}/resolve": {
    post: {
      tags: ["教材"],
      summary: "人工处理未映射错题",
      description:
        "为一道“当前教材未覆盖/待归类”的错题指定当前教材中的知识点。会写入审计日志，不删除错题。重复请求需使用同一个 Idempotency-Key。",
      operationId: "resolveUnmappedMistake",
      parameters: [mistakeIdPathParameter, idempotencyKeyParameter()],
      requestBody: requestBody(ref("ResolveCurriculumInput")),
      responses: {
        200: jsonResponse(
          "处理结果",
          {
            type: "object",
            description:
              "返回审计日志；已处理时可能返回 alreadyResolved=true 和当前错题。",
            additionalProperties: true
          }
        ),
        400: errorResponse("目标知识点不属于当前教材"),
        404: errorResponse("没有找到这道错题"),
        409: errorResponse("幂等键冲突")
      }
    }
  },

  "/api/attachments": {
    post: {
      tags: ["附件"],
      summary: "上传正式题目图片",
      description:
        "直接以图片二进制作为请求体。支持 JPG/PNG/WebP，单张不超过 8 MB；每道错题最多 6 张、合计 30 MB。原图只保存在本机，SQLite 仅存元数据。通过本接口保存的图片固定为 assetRole=content，可作为正式题图或题目附件；OCR 自动切图只能由扫描流程以 ocr_evidence 保存，不能通过本接口上传或作为普通附件绑定。",
      operationId: "uploadAttachment",
      parameters: [
        {
          name: "kind",
          in: "query",
          required: false,
          description: "图片用途",
          schema: {
            type: "string",
            enum: ["question", "part", "draft", "answer"],
            default: "question"
          }
        },
        {
          name: "Content-Type",
          in: "header",
          required: true,
          description: "实际图片 MIME，必须与文件内容一致",
          schema: {
            type: "string",
            enum: ["image/jpeg", "image/png", "image/webp"]
          }
        },
        {
          name: "X-Original-Name",
          in: "header",
          required: false,
          description: "URL 编码后的原始文件名，仅用于展示，不落盘为路径",
          schema: { type: "string", maxLength: 500 }
        }
      ],
      requestBody: requestBody(
        { type: "string", format: "binary" },
        {
          description: "图片二进制。",
          contentType: "application/octet-stream",
          example: "<binary image>"
        }
      ),
      responses: {
        201: jsonResponse("上传成功", ref("Attachment")),
        400: errorResponse(
          "图片格式、尺寸或用途无效",
          { error: "仅支持 JPG、PNG 或 WebP 图片", code: "INVALID_IMAGE" }
        ),
        413: errorResponse("图片超过 8 MB")
      }
    }
  },
  "/api/attachments/{id}": {
    get: {
      tags: ["附件"],
      summary: "读取题目图片",
      description:
        "返回图片二进制。默认 variant=crop 读取裁剪图；没有裁剪时回退原图。响应禁止缓存，避免携带旧图。",
      operationId: "getAttachmentContent",
      parameters: [
        idParameter("附件编号"),
        {
          name: "variant",
          in: "query",
          required: false,
          description: "crop 为展示图（有裁剪优先），original 为原图",
          schema: { type: "string", enum: ["crop", "original"], default: "crop" }
        }
      ],
      responses: {
        200: {
          description: "图片内容",
          content: {
            "image/jpeg": { schema: { type: "string", format: "binary" } },
            "image/png": { schema: { type: "string", format: "binary" } },
            "image/webp": { schema: { type: "string", format: "binary" } }
          }
        },
        404: errorResponse("附件或文件不存在")
      }
    },
    delete: {
      tags: ["附件"],
      summary: "删除未关联附件",
      description:
        "只允许删除尚未绑定错题且未被题目来源、内容单元、派生记录或选项图片引用的附件。已绑定或仍被引用时返回 409，需要先解除引用。删除会同时清理原图和裁剪派生文件。",
      operationId: "deleteUnboundAttachment",
      parameters: [idParameter("附件编号")],
      responses: {
        200: jsonResponse(
          "删除成功",
          {
            type: "object",
            required: ["deleted"],
            properties: { deleted: { type: "boolean", enum: [true] } },
            additionalProperties: false
          }
        ),
        404: errorResponse("没有找到这张题目图片"),
        409: errorResponse("图片已关联到错题或仍被题目结构引用")
      }
    }
  },
  "/api/attachments/{id}/extract": {
    post: {
      tags: ["附件"],
      summary: "可选图片文字识别",
      description:
        "由用户点击“识别文字”后调用。图片（有裁剪时仅发送裁剪区域）只发送到同一部署环境内的内部 OCR 服务。识别结果只是候选文字，必须由学生确认；失败或未配置时返回 available=false，仍可用图片 + 文字保存。",
      operationId: "extractAttachmentText",
      parameters: [idParameter("附件编号")],
      requestBody: requestBody(ref("ExtractAttachmentInput")),
      responses: {
        200: jsonResponse("识别或降级结果", ref("ExtractionResult")),
        404: errorResponse("没有找到这张题目图片")
      }
    }
  },
  "/api/attachments/{id}/ocr-boxes": {
    post: {
      tags: ["附件"],
      summary: "识别并分组题目框",
      description:
        "subject 必填，本阶段只开放 math。内部 OCR 返回原始文字字块后，纯文本模型复用现有题目边界逻辑生成整题区域。响应同时保留原始字块供缓存分析，但前端只展示 questions 中的整题框。接口不创建正式候选题。",
      operationId: "getAttachmentOcrBoxes",
      parameters: [idParameter("附件编号")],
      requestBody: requestBody(ref("QuestionSubjectInput")),
      responses: {
        200: jsonResponse("OCR 字块结果", ref("QuestionScanOcr")),
        400: errorResponse("缺少或非法 subject，或当前学科 OCR 尚未开放"),
        404: errorResponse("没有找到这张验证图片"),
        503: errorResponse("内部 OCR 未配置")
      }
    }
  },
  "/api/attachments/{id}/ocr-boxes/confirm": {
    post: {
      tags: ["附件"],
      summary: "确认题框并开始题目分析",
      description:
        "subject 必填且本阶段只开放 math。单题只提交一个题框，多题提交全部已勾选题框。区域未变化时复用首次 OCR；区域移动、缩放、缓存缺失或置信度过低时按新区域重新 OCR。分析结果进入现有扫描候选页，仍须用户确认后导入题库。",
      operationId: "confirmQuestionScanBoxes",
      parameters: [idParameter("附件编号")],
      requestBody: requestBody(ref("ConfirmQuestionScanBoxesInput")),
      responses: {
        200: jsonResponse(
          "题框分析完成",
          ref("ConfirmQuestionScanBoxesResult")
        ),
        400: errorResponse("缺少或非法 subject、当前学科 OCR 尚未开放或题框选择无效"),
        404: errorResponse("没有找到这张验证图片"),
        422: errorResponse("缓存 OCR 或题框区域无效"),
        502: errorResponse("题框识别或题目分析失败")
      }
    }
  },
  "/api/attachments/{id}/crop": {
    post: {
      tags: ["附件"],
      summary: "保存人工裁剪图",
      description:
        "请求体必须是浏览器已经按元数据裁剪、旋转后的图片二进制。服务端校验原图尺寸、裁剪范围和旋转角度后保存派生文件，不覆盖原图。失败不会删除原图或旧裁剪。",
      operationId: "saveAttachmentCrop",
      parameters: [
        idParameter("附件编号"),
        {
          name: "Content-Type",
          in: "header",
          required: true,
          schema: {
            type: "string",
            enum: ["image/jpeg", "image/png", "image/webp"]
          }
        },
        {
          name: "X-Crop-X",
          in: "header",
          required: true,
          description: "旋转后图片坐标系中的起点 X",
          schema: { type: "integer", minimum: 0 }
        },
        {
          name: "X-Crop-Y",
          in: "header",
          required: true,
          schema: { type: "integer", minimum: 0 }
        },
        {
          name: "X-Crop-Width",
          in: "header",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "X-Crop-Height",
          in: "header",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "X-Crop-Rotation",
          in: "header",
          required: true,
          schema: { type: "integer", enum: [0, 90, 180, 270] }
        },
        {
          name: "X-Crop-Source-Width",
          in: "header",
          required: true,
          description: "原图宽度，用于检测原图是否已变化",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "X-Crop-Source-Height",
          in: "header",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(
        { type: "string", format: "binary" },
        {
          description: "裁剪后的图片二进制。",
          contentType: "application/octet-stream"
        }
      ),
      responses: {
        200: jsonResponse("裁剪已保存", ref("Attachment")),
        400: errorResponse("裁剪参数无效或原图尺寸已变化"),
        404: errorResponse("没有找到这张题目图片"),
        409: errorResponse(
          "OCR 来源证据只用于追溯，不能修改为题目裁剪图",
          { error: "OCR 来源图不能修改题目裁剪图", code: "ATTACHMENT_NOT_CONTENT" }
        )
      }
    },
    delete: {
      tags: ["附件"],
      summary: "恢复原图",
      description: "删除裁剪派生文件和元数据，保留原图，返回已恢复的附件信息。",
      operationId: "clearAttachmentCrop",
      parameters: [idParameter("附件编号")],
      responses: {
        200: jsonResponse("已恢复原图", ref("Attachment")),
        404: errorResponse("没有找到这张题目图片"),
        409: errorResponse(
          "OCR 来源证据只用于追溯，不能修改题目裁剪图",
          { error: "OCR 来源图不能修改题目裁剪图", code: "ATTACHMENT_NOT_CONTENT" }
        )
      }
    }
  }
};

Object.assign(paths, {
  "/api/mistakes": {
    get: {
      tags: ["错题"],
      summary: "列出错题",
      description:
        "兼容接口，等价于 GET /api/questions?subject=<subject>&category=mistake 后按 status 转换响应外壳。subject 必填；只读取指定学科的统一题库，不维护第二份题目数据。包含附件安全元数据和小问摘要，不返回正确答案、解析或提示；非法 status 会按 all 处理。",
      operationId: "listMistakes",
      parameters: [
        questionSubjectQueryParameter,
        {
          name: "status",
          in: "query",
          required: false,
          schema: {
            type: "string",
            enum: ["all", "new", "practicing", "relearning", "mastered"],
            default: "all"
          }
        }
      ],
      responses: {
        200: {
          description: "错题列表",
          content: {
            "application/json": {
              schema: { type: "array", items: ref("Mistake") }
            }
          }
        },
        400: errorResponse("缺少或非法 subject")
      }
    },
    post: {
      tags: ["错题"],
      summary: "录入错题",
      description:
        "subject 必填，不会默认数学。题目文字与图片至少提供一项；正确答案与小问至少提供一项。题型按学科策略校验，语文、英语当前仅支持 general。可附带 /api/diagnose 的确认结果。成功后返回错题和一次性复习会话编号。",
      operationId: "createMistake",
      requestBody: requestBody(ref("CreateMistakeInput")),
      responses: {
        201: jsonResponse("错题已创建", ref("Mistake")),
        400: errorResponse("缺少或非法 subject，或题目、答案、题型、小问、附件参数无效"),
        409: errorResponse(
          "诊断上下文已变化，请重新诊断",
          { error: "题目或答案已变化，请重新诊断后再保存" }
        )
      }
    }
  },
  "/api/diagnose": {
    post: {
      tags: ["错题"],
      summary: "诊断错题（可选 AI 辅助）",
      description:
        "调用已配置模型；未配置或调用失败时降级为本地规则。返回 contextHash，保存错题时原样回传 diagnosis 才能绑定本次诊断。",
      operationId: "diagnoseMistake",
      requestBody: requestBody(ref("DiagnoseInput")),
      responses: {
        200: jsonResponse("诊断结果", ref("Diagnosis")),
        400: errorResponse("缺少题目或输入过长")
      }
    }
  },
  "/api/mistakes/{id}": {
    get: {
      tags: ["错题"],
      summary: "读取错题详情",
      description:
        "学生视角详情，不返回正确答案、解析、提示和可接受答案。需要带解答权限时使用编辑会话接口。",
      operationId: "getMistake",
      parameters: [idParameter("错题编号")],
      responses: {
        200: jsonResponse("错题详情（已脱敏）", ref("Mistake")),
        404: errorResponse("没有找到这道错题")
      }
    },
    patch: {
      tags: ["错题"],
      summary: "修改错题",
      description:
        "与 POST /api/mistakes/{id}/update 等价。只更新传入字段；学科不可修改，题型按原题学科校验。关键字段变化会增加 revision 并按规则重置掌握进度。必须提供幂等键。",
      operationId: "patchMistake",
      parameters: [idParameter("错题编号"), idempotencyKeyParameter()],
      requestBody: requestBody(ref("UpdateMistakeInput")),
      responses: {
        200: jsonResponse("修改结果", ref("UpdateResult")),
        400: errorResponse("缺少幂等键、字段无效或试图修改学科"),
        404: errorResponse("没有找到这道错题")
      }
    },
    delete: {
      tags: ["错题"],
      summary: "删除错题",
      description:
        "删除错题及其小问、附件元数据和附件文件，并清理派生裁剪文件；不会留下孤儿文件。",
      operationId: "deleteMistake",
      parameters: [idParameter("错题编号")],
      responses: {
        200: jsonResponse(
          "删除成功",
          {
            type: "object",
            required: ["deleted"],
            properties: { deleted: { type: "boolean", enum: [true] } },
            additionalProperties: false
          }
        ),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/mistakes/{id}/evidence": {
    get: {
      tags: ["错题"],
      summary: "读取掌握证据",
      description:
        "返回当前状态、活动复习计划和不可篡改的掌握证据链（含关联作答摘要），用于家长或验收追溯。",
      operationId: "getMistakeEvidence",
      parameters: [idParameter("错题编号")],
      responses: {
        200: jsonResponse("掌握证据", ref("MasteryEvidence")),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/mistakes/{id}/edit-session": {
    post: {
      tags: ["错题"],
      summary: "申请题目修正会话",
      description:
        "必须显式确认进入修正流程。返回一次性 token，放入后续 GET /api/mistakes/{id}/edit 的 X-Edit-Session 头；默认 2 分钟有效，读取一次后失效。",
      operationId: "createMistakeEditSession",
      parameters: [idParameter("错题编号")],
      requestBody: requestBody(ref("EditSessionInput")),
      responses: {
        200: jsonResponse("修正会话", ref("EditSessionResult")),
        400: errorResponse("未确认进入修正流程"),
        404: errorResponse("没有找到这道错题"),
        409: errorResponse("复习场景尚未完成本次作答")
      }
    }
  },
  "/api/mistakes/{id}/edit": {
    get: {
      tags: ["错题"],
      summary: "读取可编辑错题（含解答）",
      description:
        "使用 edit-session 返回的一次性 token。返回正确答案、解析、提示和可接受答案；token 读取后立即失效。",
      operationId: "getMistakeForEdit",
      parameters: [
        idParameter("错题编号"),
        {
          name: "X-Edit-Session",
          in: "header",
          required: true,
          description: "POST /edit-session 返回的 token",
          schema: { type: "string" }
        }
      ],
      responses: {
        200: jsonResponse("含解答的错题", ref("Mistake")),
        403: errorResponse("修正会话无效或已过期"),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/mistakes/{id}/update": {
    post: {
      tags: ["错题"],
      summary: "修改错题（推荐入口）",
      description:
        "与 PATCH /api/mistakes/{id} 等价，兼容旧调用方。必须提供幂等键；返回修订前后编号、变更字段和是否重置掌握进度。",
      operationId: "updateMistake",
      parameters: [idParameter("错题编号"), idempotencyKeyParameter()],
      requestBody: requestBody(ref("UpdateMistakeInput")),
      responses: {
        200: jsonResponse("修改结果", ref("UpdateResult")),
        400: errorResponse("缺少幂等键或字段无效"),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/mistakes/{id}/attempts": {
    post: {
      tags: ["错题"],
      summary: "提交作答",
      description:
        "确定性判题后记录作答、掌握证据和下一次复习时间。可选 X-Review-Session 用于标记本次复习会话已完成。作答本身不要求 Idempotency-Key。",
      operationId: "submitAttempt",
      parameters: [
        idParameter("错题编号"),
        {
          name: "X-Review-Session",
          in: "header",
          required: false,
          description: "复习会话编号；来自 /api/review/next 或 /api/review/{id}",
          schema: { type: "string" }
        }
      ],
      requestBody: requestBody(ref("AttemptInput")),
      responses: {
        200: jsonResponse("作答与掌握度结果", ref("AttemptResult")),
        400: errorResponse("作答参数无效或小问不匹配"),
        404: errorResponse("没有找到这道错题")
      }
    }
  }
});

Object.assign(paths, {
  "/api/review/next": {
    get: {
      tags: ["复习"],
      summary: "读取下一道到期错题",
      description:
        "按显式 subject、到期时间和学习状态优先级返回下一题，不返回正确答案或解析，并签发一次性复习会话编号。没有到期题时返回 JSON null。",
      operationId: "getNextReview",
      parameters: [questionSubjectQueryParameter],
      responses: {
        200: {
          description: "下一道错题或 null",
          content: {
            "application/json": {
              schema: anyOfNullable(ref("Mistake"))
            }
          }
        },
        400: errorResponse("缺少或非法 subject")
      }
    }
  },
  "/api/review/queue": {
    get: {
      tags: ["复习"],
      summary: "读取复习队列",
      description:
        "返回当前到期错题，按状态与到期时间排序。count 为本次返回条数，不是全部到期总数。",
      operationId: "listReviewQueue",
      parameters: [
        questionSubjectQueryParameter,
        {
          name: "limit",
          in: "query",
          required: false,
          description: "返回条数，1～20，默认 5",
          schema: { type: "integer", minimum: 1, maximum: 20, default: 5 }
        }
      ],
      responses: {
        200: jsonResponse(
          "复习队列",
          {
            type: "object",
            required: ["items", "count"],
            properties: {
              items: { type: "array", items: ref("Mistake") },
              count: { type: "integer", minimum: 0 }
            },
            additionalProperties: false
          }
        ),
        400: errorResponse("缺少或非法 subject")
      }
    }
  },
  "/api/review/{id}": {
    get: {
      tags: ["复习"],
      summary: "读取指定错题用于复习",
      description:
        "返回脱敏错题并签发复习会话编号。复习会话 30 分钟有效，用于修正题目前的“是否已完成本次作答”校验。",
      operationId: "getReviewMistake",
      parameters: [idParameter("错题编号")],
      responses: {
        200: jsonResponse("复习用错题（已脱敏）", ref("Mistake")),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/review/{id}/hints": {
    post: {
      tags: ["复习"],
      summary: "获取分级提示",
      description:
        "等级 1～4，逐级增加引导；模型不可用时降级为本地规则提示，并记录提示事件用于提示依赖统计。必须提供幂等键。",
      operationId: "getReviewHint",
      parameters: [idParameter("错题编号"), idempotencyKeyParameter()],
      requestBody: requestBody(ref("HintInput")),
      responses: {
        200: jsonResponse("提示内容", ref("HintResult")),
        400: errorResponse("提示等级无效或缺少幂等键"),
        404: errorResponse("没有找到这道错题")
      }
    }
  },
  "/api/review/{id}/follow-up": {
    post: {
      tags: ["复习"],
      summary: "提交追问",
      description:
        "围绕当前错题追问，返回引导性回答和下一步建议；不直接泄露最终答案。必须提供幂等键。",
      operationId: "followUpReview",
      parameters: [idParameter("错题编号"), idempotencyKeyParameter()],
      requestBody: requestBody(ref("FollowUpInput")),
      responses: {
        200: jsonResponse("追问结果", ref("FollowUpResult")),
        400: errorResponse("追问为空、过长或缺少幂等键"),
        404: errorResponse("没有找到这道错题")
      }
    }
  },

  "/api/knowledge-points": {
    get: {
      tags: ["知识库"],
      summary: "按知识点聚合学习状态",
      description:
        "返回当前教材知识点及错题数量、四状态分布和掌握度。没有当前教材时返回兼容的旧版知识点汇总。",
      operationId: "listKnowledgePointSummary",
      responses: {
        200: {
          description: "知识点汇总",
          content: {
            "application/json": {
              schema: {
                type: "array",
                items: ref("KnowledgePointSummary")
              }
            }
          }
        }
      }
    }
  },
  "/api/knowledge-base": {
    get: {
      tags: ["知识库"],
      summary: "读取知识库目录",
      description:
        "返回当前教材的知识点卡片、知识片段、来源统计和审核状态。内容按教材版本隔离，不混用其他版本签字。",
      operationId: "getKnowledgeBase",
      responses: {
        200: jsonResponse("知识库目录", ref("KnowledgeBase"))
      }
    }
  },
  "/api/knowledge-base/search": {
    get: {
      tags: ["知识库"],
      summary: "全文检索可追溯知识",
      description:
        "支持知识点名称、别名、关键词和全文检索，返回片段、来源引用与覆盖状态。覆盖不足时 status=not_covered，不伪造来源。",
      operationId: "searchKnowledge",
      parameters: [
        {
          name: "q",
          in: "query",
          required: true,
          description: "检索词",
          schema: { type: "string", minLength: 1, maxLength: 500 }
        },
        {
          name: "limit",
          in: "query",
          required: false,
          description: "返回条数，1～5，默认 3",
          schema: { type: "integer", minimum: 1, maximum: 5, default: 3 }
        }
      ],
      responses: {
        200: jsonResponse("检索结果", ref("KnowledgeSearchResult")),
        400: errorResponse("检索词为空")
      }
    }
  },
  "/api/knowledge-base/{cardId}": {
    get: {
      tags: ["知识库"],
      summary: "读取知识卡片",
      description:
        "cardId 可以是数字编号、slug 或知识点名称。只在当前教材范围内查找；找不到时返回 404，不回退到其他教材。",
      operationId: "getKnowledgeCard",
      parameters: [
        {
          name: "cardId",
          in: "path",
          required: true,
          description: "知识卡片编号、slug 或知识点名称",
          schema: { type: "string", minLength: 1 }
        }
      ],
      responses: {
        200: jsonResponse("知识卡片", ref("KnowledgeCard")),
        404: errorResponse("没有找到这张知识卡片")
      }
    }
  },

  "/api/feedback/daily": {
    get: {
      tags: ["反馈"],
      summary: "读取日总结",
      description:
        "按自然日汇总作答、正确率、提示依赖、掌握变化和到期题数。历史数据按当时教材快照展示。",
      operationId: "getDailyFeedback",
      parameters: [
        {
          name: "date",
          in: "query",
          required: false,
          description: "YYYY-MM-DD；默认今天",
          schema: { type: "string", format: "date" }
        },
        {
          name: "knowledgePoint",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: 100 }
        }
      ],
      responses: {
        200: jsonResponse("日总结", ref("DailyFeedback")),
        400: errorResponse("日期格式无效")
      }
    }
  },
  "/api/feedback/weekly": {
    get: {
      tags: ["反馈"],
      summary: "读取周报",
      description:
        "以 end 为最后一天向前取 7 天，返回家长可读周报。历史周报保留当时教材快照并标注“按当时教材”，不追溯重算。",
      operationId: "getWeeklyFeedback",
      parameters: [
        {
          name: "end",
          in: "query",
          required: false,
          description: "YYYY-MM-DD；默认今天",
          schema: { type: "string", format: "date" }
        },
        {
          name: "knowledgePoint",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: 100 }
        }
      ],
      responses: {
        200: jsonResponse("周报", ref("WeeklyFeedback")),
        400: errorResponse("日期格式无效")
      }
    }
  },
  "/api/feedback/calendar": {
    get: {
      tags: ["反馈"],
      summary: "读取打卡月历",
      description:
        "按 Asia/Shanghai 自然月返回每天完成题数、正确题数、作答次数和提示次数，并返回本月打卡汇总。未来日期由客户端置灰，不返回答案或提示正文。",
      operationId: "getFeedbackCalendar",
      parameters: [
        {
          name: "month",
          in: "query",
          required: false,
          description: "YYYY-MM；默认当前月份",
          schema: { type: "string", pattern: "^\\d{4}-\\d{2}$" }
        }
      ],
      responses: {
        200: jsonResponse("打卡月历", ref("FeedbackCalendar")),
        400: errorResponse("月份格式无效")
      }
    }
  },
  "/api/feedback/day": {
    get: {
      tags: ["反馈"],
      summary: "读取当日完成情况",
      description:
        "按 Asia/Shanghai 自然日返回题目级完成明细。同题多次作答聚合为一行，最近一次结果决定是否正确；不返回正确答案、原始作答或提示正文。",
      operationId: "getFeedbackDay",
      parameters: [
        {
          name: "date",
          in: "query",
          required: false,
          description: "YYYY-MM-DD；默认今天",
          schema: { type: "string", format: "date" }
        }
      ],
      responses: {
        200: jsonResponse("当日完成情况", ref("FeedbackDay")),
        400: errorResponse("日期格式无效")
      }
    }
  },

  "/api/dashboard": {
    get: {
      tags: ["运维"],
      summary: "读取学习仪表盘",
      description: "返回错题状态统计、下一道到期题和最近 5 道错题摘要。",
      operationId: "getDashboard",
      responses: {
        200: jsonResponse("仪表盘数据", ref("Dashboard"))
      }
    }
  },
  "/api/home/summary": {
    get: {
      tags: ["运维"],
      summary: "读取今日学习首页摘要",
      description:
        "返回每日一句、累计学习天数、近 7 天打卡与语文/英语/数学今日任务计数。",
      operationId: "getHomeSummary",
      responses: {
        200: jsonResponse("今日学习摘要")
      }
    }
  },
  "/api/eink/queue": {
    get: {
      tags: ["墨水屏"],
      summary: "读取墨水屏到期队列",
      description:
        "返回全部到期错题数和最多 20 条最小摘要，不返回题干、答案、提示、附件内容或附件 URL。不适配墨水屏单页（eink_fit_status=unfit）的错题会被排除，count 与 index 均按过滤后的队列计算。响应不得压缩。",
      operationId: "getEinkQueue",
      parameters: [
        {
          name: "limit",
          in: "query",
          required: false,
          description: "返回条数，缺省 20",
          schema: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            default: 20
          }
        }
      ],
      responses: {
        200: jsonResponse(
          "到期队列",
          {
            type: "object",
            required: ["count", "updatedAt", "items"],
            properties: {
              count: {
                type: "integer",
                minimum: 0,
                description: "排除不适配错题后的到期错题数，不是 items.length"
              },
              updatedAt: { type: "string", format: "date-time" },
              items: {
                type: "array",
                maxItems: 20,
                items: {
                  type: "object",
                  required: ["id", "index", "hasPhoto", "partCount"],
                  properties: {
                    id: { type: "integer", minimum: 1 },
                    index: { type: "integer", minimum: 1 },
                    kp: { type: "string" },
                    hasPhoto: { type: "boolean" },
                    partCount: { type: "integer", minimum: 1 }
                  },
                  additionalProperties: false
                }
              }
            },
            additionalProperties: false
          },
          {
            count: 16,
            updatedAt: "2026-11-17T10:00:00.000Z",
            items: [
              {
                id: 9,
                index: 1,
                kp: "圆",
                hasPhoto: false,
                partCount: 1
              }
            ]
          }
        ),
        400: errorResponse("limit 不是 1～20 的整数")
      }
    }
  },
  "/api/eink/dashboard": {
    get: {
      tags: ["墨水屏"],
      summary: "读取电子墨水屏学习看板",
      description:
        "返回看板设备帧：固定 800×480、48000 字节，包含 Asia/Shanghai 当前日期、当前月学习日历、语文/数学/英语三科真实待复习数量，以及按日期稳定选择且带可核验出处的本地每日名言。支持强 ETag 与 If-None-Match 304。",
      operationId: "getEinkDashboard",
      parameters: [
        {
          name: "If-None-Match",
          in: "header",
          required: false,
          description: "上一次看板响应的强 ETag",
          schema: { type: "string" }
        }
      ],
      responses: {
        200: {
          description: "48000 字节无压缩看板帧",
          headers: {
            "Content-Length": {
              description: "固定为 48000",
              schema: { type: "integer", enum: [48000] }
            },
            ETag: {
              description: "基于最终看板帧内容计算的强校验值",
              schema: { type: "string" }
            },
            "X-Etag": {
              description: "与 ETag 相同的兼容头",
              schema: { type: "string" }
            },
            "Cache-Control": {
              schema: { type: "string", enum: ["no-transform"] }
            }
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" }
            }
          }
        },
        304: { description: "看板内容未变化，无响应体" }
      }
    }
  },
  "/api/eink/bundle": {
    get: {
      tags: ["墨水屏"],
      summary: "读取今日学习包清单",
      description:
        "返回终端本地播放所需的今日学习包清单（数学/语文/英语），包含逐张帧的下载地址、总数与生成时间，不内嵌 48000 字节帧。数学取排除不适配后的可见到期队列，mathLimit 限制条目数；语文/英语取今日到期字词队列并遵守每日上限，英语模式取字词设置。响应为 JSON、不得压缩，支持强 ETag 与 If-None-Match 304；数据读取失败返回 503，不伪造 0。",
      operationId: "getEinkBundle",
      parameters: [
        {
          name: "mathLimit",
          in: "query",
          required: false,
          description: "数学播放列表最多条目数，缺省 20",
          schema: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            default: 20
          }
        },
        {
          name: "If-None-Match",
          in: "header",
          required: false,
          description: "上一次学习包响应的强 ETag",
          schema: { type: "string" }
        }
      ],
      responses: {
        200: jsonResponse(
          "今日学习包清单",
          {
            type: "object",
            required: [
              "version",
              "date",
              "generatedAt",
              "dashboardUrl",
              "playlist"
            ],
            properties: {
              version: { type: "integer", enum: [1] },
              date: { type: "string", format: "date" },
              generatedAt: { type: "string", format: "date-time" },
              dashboardUrl: {
                type: "string",
                enum: ["/api/eink/dashboard"]
              },
              playlist: {
                type: "array",
                minItems: 3,
                maxItems: 3,
                items: {
                  type: "object",
                  required: ["subject", "label", "total", "items"],
                  properties: {
                    subject: {
                      type: "string",
                      enum: ["math", "chinese", "english"]
                    },
                    label: { type: "string" },
                    mode: {
                      type: "string",
                      enum: [
                        "pinyin_to_hanzi",
                        "zh_to_en",
                        "en_to_zh"
                      ]
                    },
                    total: { type: "integer", minimum: 0 },
                    items: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["index", "questionUrl", "answerUrl"],
                        properties: {
                          index: { type: "integer", minimum: 1 },
                          id: { type: "integer", minimum: 1 },
                          hasPhoto: { type: "boolean" },
                          questionUrl: { type: "string" },
                          answerUrl: { type: "string" }
                        },
                        additionalProperties: false
                      }
                    }
                  },
                  additionalProperties: false
                }
              }
            },
            additionalProperties: false
          },
          {
            version: 1,
            date: "2026-11-30",
            generatedAt: "2026-11-30T01:00:00.000Z",
            dashboardUrl: "/api/eink/dashboard",
            playlist: [
              {
                subject: "math",
                label: "数学",
                total: 1,
                items: [
                  {
                    index: 1,
                    id: 12,
                    hasPhoto: false,
                    questionUrl: "/api/eink/page?id=12&mode=question",
                    answerUrl: "/api/eink/page?id=12&mode=answer"
                  }
                ]
              },
              {
                subject: "chinese",
                label: "语文",
                mode: "pinyin_to_hanzi",
                total: 1,
                items: [
                  {
                    index: 1,
                    questionUrl:
                      "/api/eink/vocab/page?subject=chinese" +
                      "&index=1&view=question",
                    answerUrl:
                      "/api/eink/vocab/page?subject=chinese" +
                      "&index=1&view=answer"
                  }
                ]
              },
              {
                subject: "english",
                label: "英语",
                mode: "zh_to_en",
                total: 1,
                items: [
                  {
                    index: 1,
                    questionUrl:
                      "/api/eink/vocab/page?subject=english" +
                      "&index=1&mode=zh_to_en&view=question",
                    answerUrl:
                      "/api/eink/vocab/page?subject=english" +
                      "&index=1&mode=zh_to_en&view=answer"
                  }
                ]
              }
            ]
          }
        ),
        304: { description: "学习包未变化，无响应体" },
        400: errorResponse("mathLimit 不是 1～20 的整数"),
        503: errorResponse("学习数据读取失败，未返回伪造数据", {
          error: "学习包数据暂不可用，请稍后重试",
          code: "EINK_BUNDLE_UNAVAILABLE"
        })
      }
    }
  },
  "/api/eink/page": {
    get: {
      tags: ["墨水屏"],
      summary: "读取 800×480 1bpp 设备帧",
      description:
        "固定返回 48000 字节裸帧：每行 100 字节、MSB 在左、0=黑、1=白，不压缩。带 If-None-Match 命中时返回 304。不适配墨水屏单页的错题返回 409 JSON，不返回设备帧。",
      operationId: "getEinkPage",
      parameters: [
        {
          name: "id",
          in: "query",
          required: true,
          description: "错题编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "mode",
          in: "query",
          required: false,
          description: "页面模式，缺省 question",
          schema: {
            type: "string",
            enum: ["question", "answer"],
            default: "question"
          }
        },
        {
          name: "If-None-Match",
          in: "header",
          required: false,
          description: "上一次响应的强 ETag",
          schema: { type: "string" }
        }
      ],
      responses: {
        200: {
          description: "48000 字节无压缩设备帧",
          headers: {
            "Content-Length": {
              description: "固定为 48000",
              schema: { type: "integer", enum: [48000] }
            },
            ETag: {
              description: "基于最终帧内容计算的强校验值",
              schema: { type: "string" }
            },
            "X-Etag": {
              description: "与 ETag 相同的兼容头",
              schema: { type: "string" }
            },
            "Cache-Control": {
              schema: { type: "string", enum: ["no-transform"] }
            }
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" }
            }
          }
        },
        304: { description: "内容未变化，无响应体" },
        400: errorResponse("id 或 mode 非法"),
        404: errorResponse("错题不存在", {
          error: "没有找到这道错题",
          code: "MISTAKE_NOT_FOUND"
        }),
        409: errorResponse("错题不适配墨水屏单页（PD-12）", {
          error: "不适配墨水屏单页",
          code: "EINK_UNFIT",
          reasons: ["EINK_UNFIT_TEXT"]
        })
      }
    }
  },
  "/api/eink/preview": {
    get: {
      tags: ["墨水屏"],
      summary: "读取设备帧对应的 PNG 预览",
      description:
        "返回 800×480 PNG，与同参数 page 帧逐像素一致；仅供人工查看和验收。不适配单页的错题返回标注“不适配墨水屏单页”的提示图，并带 X-Eink-Unfit: 1。",
      operationId: "getEinkPreview",
      parameters: [
        {
          name: "id",
          in: "query",
          required: true,
          description: "错题编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "mode",
          in: "query",
          required: false,
          description: "页面模式，缺省 question",
          schema: {
            type: "string",
            enum: ["question", "answer"],
            default: "question"
          }
        }
      ],
      responses: {
        200: {
          ...binaryResponse(
            "与设备帧逐像素一致的 PNG 预览；不适配错题为“不适配墨水屏单页”提示图",
            "image/png"
          ),
          headers: {
            "X-Eink-Unfit": {
              description:
                "不适配提示图时为 1；正常预览不返回该响应头",
              schema: { type: "string", enum: ["1"] }
            }
          }
        },
        400: errorResponse("id 或 mode 非法"),
        404: errorResponse("错题不存在", {
          error: "没有找到这道错题",
          code: "MISTAKE_NOT_FOUND"
        })
      }
    }
  },
  "/api/eink/audio": {
    get: {
      tags: ["墨水屏"],
      summary: "读取听写词条的 OGG Opus 音频",
      description:
        "按语文或英语词条 itemId 返回预生成的单声道 OGG Opus。响应不重定向、不压缩，支持单段 HTTP Range。",
      operationId: "getEinkVocabAudio",
      parameters: [
        {
          name: "id",
          in: "query",
          required: true,
          description: "UI 听写接口返回的 vocab itemId。",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "subject",
          in: "query",
          required: true,
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "Range",
          in: "header",
          required: false,
          schema: { type: "string" }
        }
      ],
      responses: {
        200: binaryResponse("完整 OGG Opus 音频", "audio/ogg; codecs=opus"),
        206: binaryResponse("OGG Opus 音频片段", "audio/ogg; codecs=opus"),
        400: errorResponse("subject 或 id 非法"),
        404: errorResponse("词条不存在、学科不匹配或音频缺失", {
          error: "该词条没有可用的 OGG 音频",
          code: "AUDIO_NOT_FOUND"
        }),
        416: errorResponse("Range 超出音频文件范围", {
          error: "音频 Range 超出文件范围",
          code: "AUDIO_RANGE_NOT_SATISFIABLE"
        })
      }
    }
  },
  "/api/eink/vocab/page": {
    get: {
      tags: ["墨水屏"],
      summary: "读取字词听写提示帧或答案帧",
      description:
        "按今日到期字词队列返回 800×480、48000 字节 1bpp 帧，一次一题。view=question（缺省）为提示帧：语文提示为课本拼音，英语按模式提示中文释义或英文单词，不渲染答案。view=answer 为答案帧：语文大字显示汉字词条与拼音，英语显示英文单词、音标（如有）与中文释义。空队列返回“今天没有到期字词”提示帧。view 参与 ETag，带 If-None-Match 命中时返回 304。",
      operationId: "getEinkVocabPage",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科：chinese 或 english",
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "index",
          in: "query",
          required: false,
          description:
            "今日到期队列中的题号，从 1 开始；缺省 1，非法或超出队列返回 400",
          schema: { type: "integer", minimum: 1, default: 1 }
        },
        {
          name: "mode",
          in: "query",
          required: false,
          description:
            "英语听写模式；缺省跟随字词设置 englishMode。语文不接受该参数",
          schema: { type: "string", enum: ["zh_to_en", "en_to_zh"] }
        },
        {
          name: "view",
          in: "query",
          required: false,
          description:
            "帧视图：question 提示帧（缺省）或 answer 答案帧；其他值返回 400",
          schema: {
            type: "string",
            enum: ["question", "answer"],
            default: "question"
          }
        },
        {
          name: "If-None-Match",
          in: "header",
          required: false,
          description: "上一次响应的强 ETag",
          schema: { type: "string" }
        }
      ],
      responses: {
        200: {
          description: "48000 字节无压缩字词帧",
          headers: {
            "Content-Length": {
              description: "固定为 48000",
              schema: { type: "integer", enum: [48000] }
            },
            ETag: {
              description: "基于最终帧内容计算的强校验值",
              schema: { type: "string" }
            },
            "X-Etag": {
              description: "与 ETag 相同的兼容头",
              schema: { type: "string" }
            },
            "Cache-Control": {
              schema: { type: "string", enum: ["no-transform"] }
            }
          },
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" }
            }
          }
        },
        304: { description: "字词帧内容未变化，无响应体" },
        400: errorResponse("subject、index、mode 或 view 非法", {
          error: "index 超出今日到期字词数量（共 1 条）",
          code: "EINK_VOCAB_INDEX_OUT_OF_RANGE"
        })
      }
    }
  },
  "/api/eink/vocab/preview": {
    get: {
      tags: ["墨水屏"],
      summary: "读取字词帧的 PNG 预览",
      description:
        "返回 800×480 PNG，与同参数 vocab/page 帧逐像素一致；仅供人工查看和验收。参数（含 view）与错误行为同 vocab/page。",
      operationId: "getEinkVocabPreview",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科：chinese 或 english",
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "index",
          in: "query",
          required: false,
          description:
            "今日到期队列中的题号，从 1 开始；缺省 1，非法或超出队列返回 400",
          schema: { type: "integer", minimum: 1, default: 1 }
        },
        {
          name: "mode",
          in: "query",
          required: false,
          description:
            "英语听写模式；缺省跟随字词设置 englishMode。语文不接受该参数",
          schema: { type: "string", enum: ["zh_to_en", "en_to_zh"] }
        },
        {
          name: "view",
          in: "query",
          required: false,
          description:
            "帧视图：question 提示帧（缺省）或 answer 答案帧；其他值返回 400",
          schema: {
            type: "string",
            enum: ["question", "answer"],
            default: "question"
          }
        }
      ],
      responses: {
        200: binaryResponse(
          "与设备帧逐像素一致的 800×480 PNG 预览",
          "image/png"
        ),
        400: errorResponse("subject、index、mode 或 view 非法", {
          error: "index 超出今日到期字词数量（共 1 条）",
          code: "EINK_VOCAB_INDEX_OUT_OF_RANGE"
        })
      }
    }
  },
  "/api/operations/metrics": {
    get: {
      tags: ["运维"],
      summary: "读取运营指标",
      description:
        "仅平台管理员可访问。返回全库模型调用、工具调用、Agent 运行、诊断降级率和成本估算。from/to 使用 ISO 8601；默认最近 7 天。",
      operationId: "getOperationsMetrics",
      parameters: [
        {
          name: "x-platform-session",
          in: "header",
          required: true,
          schema: { type: "string" }
        },
        {
          name: "from",
          in: "query",
          required: false,
          description: "ISO 8601 起始时间",
          schema: { type: "string", format: "date-time" }
        },
        {
          name: "to",
          in: "query",
          required: false,
          description: "ISO 8601 结束时间",
          schema: { type: "string", format: "date-time" }
        },
        {
          name: "costPer1kInput",
          in: "query",
          required: false,
          schema: { type: "number", minimum: 0, default: 0 }
        },
        {
          name: "costPer1kOutput",
          in: "query",
          required: false,
          schema: { type: "number", minimum: 0, default: 0 }
        }
      ],
      responses: {
        200: jsonResponse("运营指标", ref("OperationsMetrics")),
        400: errorResponse("时间范围格式无效"),
        401: errorResponse("缺少平台管理员会话"),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/demo": {
    post: {
      tags: ["运维"],
      summary: "写入演示数据",
      description:
        "首次调用写入 5 道演示错题；已有错题时不会重复写入。仅用于开发/演示环境，不要在正式数据上调用。",
      operationId: "addDemoData",
      responses: {
        200: jsonResponse(
          "写入结果",
          {
            type: "object",
            required: ["added"],
            properties: { added: { type: "integer", minimum: 0 } },
            additionalProperties: true
          },
          { added: 5 }
        )
      }
    }
  },
  "/api/learning-data": {
    delete: {
      tags: ["运维"],
      summary: "删除当前家庭全部学习数据（危险）",
      description:
        "删除当前家庭的全部错题、作答、提示、掌握证据和附件；不会删除其他家庭的数据。必须显式携带确认头；不可撤销，请先备份。",
      operationId: "deleteAllLearningData",
      "x-dangerous": true,
      parameters: [
        {
          name: "X-Confirm-Delete",
          in: "header",
          required: true,
          description: "固定值 DELETE_ALL_LEARNING_DATA",
          schema: {
            type: "string",
            enum: ["DELETE_ALL_LEARNING_DATA"]
          }
        }
      ],
      responses: {
        200: jsonResponse("删除统计", ref("DeleteAllResult")),
        400: errorResponse("缺少明确确认")
      }
    }
  }
});

Object.assign(paths, {
  "/api/question-groups": {
    post: {
      tags: ["题库"],
      summary: "创建题组",
      description:
        "创建只负责组织子题的题组；题组不保存掌握状态或复习时间。",
      operationId: "createQuestionGroup",
      requestBody: requestBody(ref("CreateQuestionGroupInput")),
      responses: {
        201: jsonResponse("创建的题组", ref("QuestionGroup")),
        400: errorResponse("学科、题组类型或来源图片无效")
      }
    }
  },
  "/api/question-groups/{id}": {
    get: {
      tags: ["题库"],
      summary: "读取题组及子题",
      operationId: "getQuestionGroup",
      parameters: [idParameter("题组编号")],
      responses: {
        200: jsonResponse("题组", ref("QuestionGroup")),
        404: errorResponse("没有找到这个题组")
      }
    },
    patch: {
      tags: ["题库"],
      summary: "修改题组标题或类型",
      operationId: "updateQuestionGroup",
      parameters: [idParameter("题组编号")],
      requestBody: requestBody(ref("UpdateQuestionGroupInput")),
      responses: {
        200: jsonResponse("更新后的题组", ref("QuestionGroup")),
        400: errorResponse("没有修改字段或题组类型无效"),
        404: errorResponse("没有找到这个题组")
      }
    },
    delete: {
      tags: ["题库"],
      summary: "删除题组并保留全部子题",
      operationId: "deleteQuestionGroup",
      parameters: [idParameter("题组编号")],
      responses: {
        200: jsonResponse("删除结果", {
          type: "object",
          required: ["deleted"],
          properties: { deleted: { type: "boolean" } },
          additionalProperties: false
        }),
        404: errorResponse("没有找到这个题组")
      }
    }
  },
  "/api/question-groups/{id}/items": {
    post: {
      tags: ["题库"],
      summary: "按请求顺序向题组追加题目",
      operationId: "addQuestionGroupItems",
      parameters: [idParameter("题组编号")],
      requestBody: requestBody(ref("AddQuestionGroupItemsInput")),
      responses: {
        200: jsonResponse("更新后的题组", ref("QuestionGroup")),
        400: errorResponse("题目不存在或学科不一致"),
        404: errorResponse("没有找到这个题组"),
        409: errorResponse("题目已经属于其他题组")
      }
    }
  },
  "/api/question-groups/{id}/items/{questionId}": {
    delete: {
      tags: ["题库"],
      summary: "从题组移出一道题",
      description: "只解除组织关系，不删除题目。",
      operationId: "removeQuestionGroupItem",
      parameters: [
        idParameter("题组编号"),
        {
          name: "questionId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("移出结果", {
          type: "object",
          required: ["removed"],
          properties: { removed: { type: "boolean" } },
          additionalProperties: false
        }),
        404: errorResponse("题组或组内题目不存在")
      }
    }
  },
  "/api/questions": {
    get: {
      tags: ["题库"],
      summary: "列出统一题库题目",
      description:
        "按显式 subject 返回该学科全部题目；可用 category 按分类筛选。category=mistake 返回错题，包括没有分类记录的遗留题目。字段保持旧错题接口语义，只读取同一份正式题目数据。",
      operationId: "listQuestions",
      parameters: [
        questionSubjectQueryParameter,
        {
          name: "category",
          in: "query",
          required: false,
          description: "题目分类，例如 mistake 或 normal；省略时返回全部题目。",
          schema: {
            type: "string",
            maxLength: 40,
            default: "all"
          }
        },
        {
          name: "tag",
          in: "query",
          required: false,
          description: "按规范化标签精确筛选；与 category 条件取交集。",
          schema: { type: "string", minLength: 1, maxLength: 20 }
        },
        {
          name: "questionType",
          in: "query",
          required: false,
          description: "按基础题型筛选。",
          schema: {
            type: "string",
            enum: [
              "general",
              "calculation",
              "word_problem",
              "single_choice",
              "multiple_choice",
              "true_false",
              "fill_blank",
              "short_answer",
              "proof",
              "drawing",
              "composite"
            ]
          }
        },
        {
          name: "grouped",
          in: "query",
          required: false,
          description:
            "true 按题组顺序展示并继续返回散题，false 只返回散题；省略时返回全部。",
          schema: { type: "boolean" }
        }
      ],
      responses: {
        200: jsonResponse("题库列表", ref("QuestionList")),
        400: errorResponse("缺少或非法 subject")
      }
    }
  },
  "/api/questions/{id}": {
    get: {
      tags: ["题库"],
      summary: "读取题目兼容详情",
      description:
        "返回题目兼容字段以及分类、标签、内容单元、选项、来源和图片派生关系。默认不返回正确答案和解析。",
      operationId: "getQuestion",
      parameters: [idParameter("题目编号")],
      responses: {
        200: jsonResponse("题目详情", ref("Question")),
        404: errorResponse("没有找到这道题目")
      }
    }
  },
  "/api/questions/{id}/tags": {
    put: {
      tags: ["题库"],
      summary: "完整替换单题标签",
      description:
        "标签先按 Unicode NFKC、空白和小写规则规范化。空数组清空标签；任一标签非法时整组不写入。",
      operationId: "setQuestionTags",
      parameters: [idParameter("题目编号")],
      requestBody: requestBody(ref("SetQuestionTagsInput")),
      responses: {
        200: jsonResponse("更新后的题目", ref("Question")),
        400: errorResponse("标签格式、数量或长度无效"),
        404: errorResponse("没有找到这道题目")
      }
    }
  },
  "/api/question-tags": {
    get: {
      tags: ["题库"],
      summary: "查询当前学生的标签建议",
      description:
        "按规范化标签聚合当前学生实际使用的标签，支持规范化名称包含匹配，并按题目数量降序返回。",
      operationId: "listQuestionTagSuggestions",
      parameters: [
        questionSubjectQueryParameter,
        {
          name: "query",
          in: "query",
          required: false,
          description: "按规范化标签包含匹配。",
          schema: { type: "string", minLength: 1, maxLength: 20 }
        },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            default: 20
          }
        }
      ],
      responses: {
        200: jsonResponse("标签建议列表", ref("TagList")),
        400: errorResponse("缺少或非法 subject、查询词或返回数量无效")
      }
    }
  },
  "/api/questions/scans": {
    post: {
      tags: ["题库"],
      summary: "异步创建扫描任务",
      description:
        "subject 必填，本阶段 OCR 与分析仅开放 math。首期只接收一张图片。接口只创建并排队任务，立即返回 202；客户端轮询 statusUrl。相同 Idempotency-Key 重放返回同一任务，不同请求复用同键返回 409。",
      operationId: "createQuestionScan",
      parameters: [
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "扫描请求幂等键，最长 200 字符。",
          schema: { type: "string", minLength: 1, maxLength: 200 }
        }
      ],
      requestBody: requestBody(ref("CreateQuestionScanInput")),
      responses: {
        202: jsonResponse(
          "扫描任务已排队",
          {
            type: "object",
            required: ["scanId", "status", "statusUrl"],
            properties: {
              scanId: { type: "integer", minimum: 1 },
              status: {
                type: "string",
                enum: [
                  "queued",
                  "processing",
                  "ready",
                  "partial",
                  "failed",
                  "cancelled",
                  "expired"
                ]
              },
              statusUrl: { type: "string" }
            },
            additionalProperties: false
          }
        ),
        400: errorResponse(
          "缺少幂等键、subject 或图片无效，或当前学科 OCR 尚未开放"
        ),
        409: errorResponse("幂等键已用于不同请求，或图片已有扫描任务处理中")
      }
    }
  },
  "/api/questions/scans/{id}": {
    get: {
      tags: ["题库"],
      summary: "读取扫描任务",
      description:
        "返回扫描任务、OCR 字块、候选、选择统计和有效期。过期任务只读。",
      operationId: "getQuestionScan",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("扫描任务", ref("QuestionScan")),
        404: errorResponse("没有找到这次扫描任务")
      }
    }
  },
  "/api/questions/scans/{id}/cancel": {
    post: {
      tags: ["题库"],
      summary: "取消扫描任务",
      description:
        "仅 queued/processing 任务可取消。取消后会中止后台 OCR/分析，不再写入后续候选；已经原子提交的结果保留。",
      operationId: "cancelQuestionScan",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("已取消的扫描任务", ref("QuestionScan")),
        404: errorResponse("没有找到这次扫描任务"),
        409: errorResponse("扫描任务已结束，不能取消")
      }
    }
  },
  "/api/questions/scans/{id}/selection": {
    post: {
      tags: ["题库"],
      summary: "批量调整候选选择",
      description:
        "全选只选内容完整候选并保留手动选择；全部错题只叠加完整且疑似错误项并保留手动选择；取消全选会清空包括手动项在内的全部选择。残缺候选不会被快捷选择自动选中。",
      operationId: "updateQuestionScanSelection",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("QuestionScanSelectionInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        400: errorResponse("选择操作无效或缺少候选编号"),
        409: errorResponse("扫描任务已失效")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}": {
    patch: {
      tags: ["题库"],
      summary: "修改候选内容",
      description:
        "必须带 expectedVersion。可修改候选题干、题型、选项、答案、小问和相对区域；关键字段修改后 reviewStatus 自动回到 pending。不能修改 reviewStatus 或失败项，也不能创建正式题目。",
      operationId: "updateQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          description: "候选编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("UpdateQuestionScanCandidateInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        400: errorResponse("文字、区域无效或试图直接修改审核状态"),
        404: errorResponse("没有找到这道候选题"),
        409: errorResponse("扫描任务已失效或候选版本冲突")
      }
    }
  },
  "/api/questions/scans/{id}/candidates": {
    post: {
      tags: ["题库"],
      summary: "手工补录扫描漏题",
      description:
        "OCR/LLM 不可用时允许在保留原图的基础上补录题干。手工候选仍须完成内容校验和人工确认后才能导入。",
      operationId: "createManualQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(
        ref("CreateManualQuestionScanCandidateInput")
      ),
      responses: {
        201: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        400: errorResponse("手工补录内容无效"),
        404: errorResponse("没有找到扫描任务")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/confirm": {
    post: {
      tags: ["题库"],
      summary: "确认扫描候选",
      description:
        "独立确认端点。服务端重新校验分析状态、版本、内容和未解决 blocker；成功后记录 reviewedBy 与 reviewedAt。",
      operationId: "confirmQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("CandidateExpectedVersionInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        409: errorResponse("版本冲突或存在未解决 blocker")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/exclude": {
    post: {
      tags: ["题库"],
      summary: "排除扫描候选",
      operationId: "excludeQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("CandidateExpectedVersionInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        409: errorResponse("版本冲突或候选已导入")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/restore": {
    post: {
      tags: ["题库"],
      summary: "恢复已排除的扫描候选",
      operationId: "restoreQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("CandidateExpectedVersionInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        409: errorResponse("版本冲突或候选已导入")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/split": {
    post: {
      tags: ["题库"],
      summary: "拆分一框多题候选",
      description:
        "将原候选排除，并按 2～20 个区域生成待分析的新候选。首期不跨图拆分。",
      operationId: "splitQuestionScanCandidate",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("SplitQuestionScanCandidateInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        409: errorResponse("版本冲突或候选已导入")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/merge": {
    post: {
      tags: ["题库"],
      summary: "合并扫描候选",
      description:
        "合并同一页候选并生成一个待重新分析的候选。首期禁止跨页合并。",
      operationId: "mergeQuestionScanCandidates",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("MergeQuestionScanCandidateInput")),
      responses: {
        200: jsonResponse("更新后的扫描任务", ref("QuestionScan")),
        409: errorResponse("版本冲突或跨页合并")
      }
    }
  },
  "/api/questions/scans/{id}/import": {
    post: {
      tags: ["题库"],
      summary: "导入用户确认的扫描候选",
      description:
        "只导入已确认候选；每道候选独立事务，生成题目区域图片、标签和原图追溯记录。请求必须带 Idempotency-Key，允许逐题部分成功，重放不会重复建题。",
      operationId: "importQuestionScan",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description: "导入批次幂等键，最长 200 字符。",
          schema: { type: "string", minLength: 1, maxLength: 200 }
        }
      ],
      requestBody: requestBody(ref("ImportQuestionScanInput")),
      responses: {
        200: jsonResponse(
          "逐题导入结果",
          {
            type: "object",
            required: [
              "scan",
              "successCount",
              "failedCount",
              "results"
            ],
            properties: {
              scan: ref("QuestionScan"),
              successCount: { type: "integer", minimum: 0 },
              failedCount: { type: "integer", minimum: 0 },
              batchId: { type: "integer", minimum: 1 },
              replayed: { type: "boolean" },
              results: {
                type: "array",
                items: {
                  type: "object",
                  required: ["candidateId", "status", "tags"],
                  properties: {
                    candidateId: { type: "integer", minimum: 1 },
                    status: {
                      type: "string",
                      enum: ["imported", "already_imported", "failed"]
                    },
                    questionId: { type: "integer", minimum: 1 },
                    errorCode: { type: "string" },
                    tags: {
                      type: "array",
                      items: { type: "string" }
                    },
                    error: { type: "string" }
                  },
                  additionalProperties: false
                }
              }
            },
            additionalProperties: false
          }
        ),
        400: errorResponse("未选择、缺少幂等键、标签无效或版本参数无效"),
        404: errorResponse("没有找到扫描任务"),
        409: errorResponse("扫描任务已失效、候选未确认或版本冲突")
      }
    }
  },
  "/api/questions/scans/{id}/analyze": {
    post: {
      tags: ["题库"],
      summary: "逐题分析已勾选的多题边界",
      description:
        "仅用于 multi 扫描。提交后立即创建后台逐题分析任务并返回 202；通过扫描详情接口轮询 status、stage、progress 和每个候选的 analysisStatus。后台按题目区域裁图并复用 single 模式的 OCR+LLM 流程分析小问、学生答案和标准答案。未勾选题不处理；逐题失败不影响其他题。",
      operationId: "analyzeQuestionScan",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      requestBody: requestBody(ref("AnalyzeQuestionScanInput")),
      responses: {
        202: jsonResponse(
          "逐题分析任务已创建",
          {
            type: "object",
            required: ["scanId", "status", "statusUrl"],
            properties: {
              scanId: { type: "integer", minimum: 1 },
              status: {
                type: "string",
                enum: [
                  "queued",
                  "processing",
                  "ready",
                  "partial",
                  "cancelled",
                  "expired"
                ]
              },
              statusUrl: { type: "string" }
            },
            additionalProperties: false
          }
        ),
        400: errorResponse("未勾选或候选编号无效"),
        404: errorResponse("没有找到扫描任务"),
        409: errorResponse("扫描任务已失效或不是多题扫描")
      }
    }
  },
  "/api/questions/scans/{id}/candidates/{candidateId}/image": {
    get: {
      tags: ["题库"],
      summary: "读取候选裁剪图",
      description:
        "按候选相对区域裁剪原图并返回 PNG；禁止缓存，不返回本地路径。",
      operationId: "getQuestionScanCandidateImage",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          description: "扫描任务编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "candidateId",
          in: "path",
          required: true,
          description: "候选编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: binaryResponse("候选裁剪图", "image/png"),
        404: errorResponse("没有找到候选图片")
      }
    }
  },
  "/api/vocab/items": {
    get: {
      tags: ["字词"],
      summary: "查询字词条目",
      description:
        "按学科和状态查询当前学生的生字词/单词条目，含排期档位、到期日与来源课文。传 learned=true 时只返回已经提交过听写或复习结果的条目；同时传 due=true、status=active 时只返回今天已到期的条目，未来排期词不进入当天复习列表。语文 scope=textbook 时应用同一教材同一单元的固定组词规则：已被单元词语覆盖的生字不再单独返回，未覆盖生字返回 dictationDisplay（如“力（力量）”）和对应固定组词拼音。",
      operationId: "listVocabItems",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: false,
          description: "学科；缺省返回全部",
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "status",
          in: "query",
          required: false,
          description: "状态；缺省或 all 返回全部",
          schema: {
            type: "string",
            enum: ["active", "mastered", "unknown", "all"]
          }
        },
        {
          name: "scope",
          in: "query",
          required: false,
          description:
            "传 textbook 时只返回归属生效教材的条目，并补充 unitId/unitName/lessonId/lessonName/listType 定位字段；缺省保持旧行为。",
          schema: { type: "string", enum: ["textbook"] }
        },
        {
          name: "includeUnstarted",
          in: "query",
          required: false,
          description:
            "语文或英语；为 true 时按显式教材设置返回整册全部唯一字词。未入册词 itemId 为 null，不回退默认教材。",
          schema: { type: "boolean" }
        },
        {
          name: "learned",
          in: "query",
          required: false,
          description:
            "为 true 时只返回已存在 vocab_review_events 或 last_reviewed_at 的条目；必须指定语文或英语学科，不能与 includeUnstarted=true 同时使用。缺省保持旧行为。",
          schema: { type: "boolean" }
        },
        {
          name: "due",
          in: "query",
          required: false,
          description:
            "为 true 时只返回当前自然日已到期且 status=active 的条目；已提交正确结果的条目按新 due_at 排期，只有到达新到期日才重新出现。不能与 status=mastered 或 includeUnstarted=true 同时使用。",
          schema: { type: "boolean" }
        },
        {
          name: "page",
          in: "query",
          required: false,
          description: "从 1 开始的页码；传 page/pageSize 时返回分页元数据。",
          schema: { type: "integer", minimum: 1, maximum: 100000, default: 1 }
        },
        {
          name: "pageSize",
          in: "query",
          required: false,
          description: "每页条数；学生端手机为 6，平板/桌面为 10。",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 20 }
        }
      ],
      responses: {
        200: jsonResponse("字词条目列表", ref("VocabItemsResponse"), {
          items: [],
          count: 0
        }),
        400: errorResponse("筛选参数无效")
      }
    },
    post: {
      tags: ["字词"],
      summary: "录入字词（单条或批量粘贴）",
      description:
        "录入生字词/英语单词并加入艾宾浩斯排期。支持单条 term、结构化 entries 数组或 text 批量粘贴；同学生同学科同词条按现有条目返回，不重复建卡。",
      operationId: "createVocabItems",
      requestBody: requestBody(ref("VocabItemsInput"), {
        example: {
          subject: "chinese",
          text: "山 shān\n水 shuǐ",
          listType: "会写"
        }
      }),
      responses: {
        201: jsonResponse(
          "录入结果",
          ref("VocabItemsCreated"),
          { created: 2, existing: 0, items: [] }
        ),
        400: errorResponse("词条或参数无效"),
        404: errorResponse("没有找到对应学科的教材单元或课文")
      }
    }
  },
  "/api/vocab/items/{id}": {
    patch: {
      tags: ["字词"],
      summary: "调整字词条目状态或到期日",
      description: "可手动设为 active、mastered 或 unknown；unknown 暂停进入复习队列。",
      operationId: "updateVocabItem",
      parameters: [idParameter("字词条目编号")],
      requestBody: requestBody(ref("VocabItemPatch"), {
        example: { status: "mastered" }
      }),
      responses: {
        200: jsonResponse("更新后的条目", ref("VocabItem")),
        400: errorResponse("参数无效"),
        404: errorResponse("没有找到这个字词条目")
      }
    },
    delete: {
      tags: ["字词"],
      summary: "删除字词条目",
      description: "删除条目及其复习事件；词条主数据与教材挂载保留。",
      operationId: "deleteVocabItem",
      parameters: [idParameter("字词条目编号")],
      responses: {
        200: jsonResponse("删除成功", {
          type: "object",
          required: ["deleted"],
          properties: { deleted: { type: "boolean", const: true } },
          additionalProperties: false
        }),
        404: errorResponse("没有找到这个字词条目")
      }
    }
  },
  "/api/vocab/catalog": {
    get: {
      tags: ["字词"],
      summary: "读取学科教材目录",
      description:
        "按学科返回生效教材及其有词单元与课文目录；教材在系统配置选择，未设置时回退第一本有词教材。",
      operationId: "getVocabCatalog",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科",
          schema: { type: "string", enum: ["chinese", "english"] }
        }
      ],
      responses: {
        200: jsonResponse("教材目录", ref("VocabCatalog"), {
          textbooks: []
        }),
        400: errorResponse("subject 不是 chinese 或 english")
      }
    }
  },
  "/api/vocab/textbooks": {
    get: {
      tags: ["字词"],
      summary: "读取学科教材与独立词书列表及当前选择",
      description:
        "返回该学科教材与独立词书列表、当前学习源编号及是否为回退默认值；kind 区分 textbook/wordbook，无任何学习源时 currentTextbookId 为 null。",
      operationId: "listVocabTextbooks",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科",
          schema: { type: "string", enum: ["chinese", "english"] }
        }
      ],
      responses: {
        200: jsonResponse("教材与词书列表", ref("VocabTextbooks"), {
          currentTextbookId: null,
          isDefault: true,
          textbooks: []
        }),
        400: errorResponse("subject 不是 chinese 或 english")
      }
    },
    post: {
      tags: ["字词"],
      summary: "新建英语词书",
      description:
        "新建不绑定教材的英语词书，自动创建内部「全书」容器；年级与学期可选，空词书也会出现在英语单词页。本期只支持英语。",
      operationId: "createVocabWordbook",
      requestBody: requestBody(ref("VocabWordbookInput"), {
        example: {
          name: "PET 词汇"
        }
      }),
      responses: {
        201: jsonResponse("新建的词书与默认单元", ref("VocabWordbookCreated"), {
          id: 1,
          name: "PET 词汇",
          kind: "wordbook",
          subject: "english",
          grade: null,
          semester: null,
          unitId: 1,
          unitName: "全书"
        }),
        400: errorResponse("词书名称或学科无效；年级、学期可选")
      }
    }
  },
  "/api/vocab/textbooks/{id}": {
    patch: {
      tags: ["字词"],
      summary: "修改用户自建英语词书",
      description:
        "只允许修改 source_key 以 vocab-wordbook: 开头的英语词书；可修改名称、年级和学期，至少提供一个字段。内置英语教材受保护。",
      operationId: "updateVocabWordbook",
      parameters: [idParameter("英语词书编号")],
      requestBody: requestBody(ref("VocabWordbookPatch"), {
        example: {
          name: "六年级核心词汇",
          grade: 6,
          semester: "upper"
        }
      }),
      responses: {
        200: jsonResponse("更新后的英语词书", ref("VocabTextbookSummary"), {
          id: 12,
          name: "六年级核心词汇",
          kind: "wordbook",
          subject: "english",
          grade: 6,
          semester: "upper"
        }),
        400: errorResponse("没有可修改字段，或名称、年级、学期无效"),
        404: errorResponse("词书不存在或不是英语词书"),
        409: errorResponse("内置英语教材不能修改", {
          error: "内置英语教材不能修改或删除",
          code: "VOCAB_WORDBOOK_PROTECTED"
        })
      }
    },
    delete: {
      tags: ["字词"],
      summary: "删除用户自建英语词书",
      description:
        "删除训练计划、单元、课文和本册 occurrence；共享单词的学习条目会改挂到其他词书，仅属于本词书的条目及复习事件会删除。必须提供二次确认请求头。",
      operationId: "deleteVocabWordbook",
      parameters: [
        idParameter("英语词书编号"),
        {
          name: "X-Confirm-Delete",
          in: "header",
          required: true,
          description: "固定值 DELETE_VOCAB_WORDBOOK",
          schema: {
            type: "string",
            const: "DELETE_VOCAB_WORDBOOK"
          }
        }
      ],
      responses: {
        200: jsonResponse("删除成功", ref("VocabWordbookDeleted"), {
          deleted: true,
          textbookId: 12
        }),
        400: errorResponse("缺少或错误的删除确认请求头"),
        404: errorResponse("词书不存在或不是英语词书"),
        409: errorResponse("内置英语教材不能删除", {
          error: "内置英语教材不能修改或删除",
          code: "VOCAB_WORDBOOK_PROTECTED"
        })
      }
    }
  },
  "/api/vocab/textbooks/{id}/import": {
    post: {
      tags: ["字词"],
      summary: "导入英语词书表格",
      description:
        "支持最多 10000 行、800 万字符的 Markdown、TSV、CSV 表格，表头含单词、音标、中文含义、英文例句、例句中文、词性；额外列忽略，词性原文保留。按行部分成功：失败行返回行号和原因；同一词书重复单词不重复挂载。新词首次导入写入主释义，已有词只写本册 occurrence 释义，不覆盖主释义。",
      operationId: "importVocabWordbook",
      parameters: [idParameter("英语词书编号")],
      requestBody: requestBody(ref("VocabWordbookImportInput"), {
        example: {
          text:
            "| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |\n| --- | --- | --- | --- | --- | --- |\n| apple | ˈæpəl | 苹果 | I eat an apple. | 我吃一个苹果。 | n. |"
        }
      }),
      responses: {
        200: jsonResponse("逐行导入结果", ref("VocabWordbookImport"), {
          textbookId: 1,
          textbookName: "六年级英语词书",
          unitId: 1,
          unitName: "全书",
          imported: 1,
          skipped: 0,
          failed: 0,
          total: 1,
          rows: [{ line: 3, status: "imported", word: "apple" }]
        }),
        400: errorResponse("表格格式无效、缺少单词表头或单元格过长"),
        413: errorResponse("导入表格请求内容超过 10 MB"),
        404: errorResponse("词书不存在或不是英语词书")
      }
    }
  },
  "/api/vocab/textbooks/{id}/audio-summary": {
    get: {
      tags: ["字词"],
      summary: "读取英语词书音频准备情况",
      description:
        "只针对用户自建英语词书，按当前家庭统计整本音频准备情况；公共预置音频也计为已准备。",
      operationId: "getVocabWordbookAudioSummary",
      parameters: [idParameter("英语词书编号")],
      responses: {
        200: jsonResponse("音频准备情况", ref("VocabAudioSummary"), {
          textbookId: 12,
          generationAvailable: true,
          total: 100,
          ready: 80,
          missing: 20,
          job: null
        }),
        403: errorResponse("需要家长会话"),
        404: errorResponse("英语词书不存在"),
        409: errorResponse("公共教材不使用家庭音频生成")
      }
    }
  },
  "/api/vocab/textbooks/{id}/audio-jobs": {
    post: {
      tags: ["字词"],
      summary: "生成或重新生成整本英语词书音频",
      description:
        "mode=missing 补齐缺少音频的词，mode=all 重新生成整本。同一家庭同一词书同时只运行一个任务；重复提交返回已有活动任务。",
      operationId: "startVocabWordbookAudioJob",
      parameters: [idParameter("英语词书编号")],
      requestBody: requestBody(ref("VocabAudioJobInput"), {
        example: { mode: "missing" }
      }),
      responses: {
        200: jsonResponse(
          "已有活动任务",
          ref("VocabAudioJobStarted"),
          {
            jobId: "vaj_existing",
            textbookId: 12,
            mode: "missing",
            status: "running",
            total: 20,
            processed: 3,
            succeeded: 3,
            failed: 0,
            errorCode: null,
            createdAt: "2026-12-28T00:00:00.000Z",
            startedAt: "2026-12-28T00:00:01.000Z",
            finishedAt: null,
            reused: true
          }
        ),
        202: jsonResponse(
          "已开始整本音频任务",
          ref("VocabAudioJobStarted"),
          {
            jobId: "vaj_new",
            textbookId: 12,
            mode: "missing",
            status: "queued",
            total: 20,
            processed: 0,
            succeeded: 0,
            failed: 0,
            errorCode: null,
            createdAt: "2026-12-28T00:00:00.000Z",
            startedAt: null,
            finishedAt: null,
            reused: false
          }
        ),
        400: errorResponse("mode 或词书编号无效"),
        403: errorResponse("需要家长会话"),
        404: errorResponse("英语词书不存在"),
        409: errorResponse("公共教材不可生成，或没有需要处理的词", {
          error: "这本词书的音频已经齐全",
          code: "VOCAB_AUDIO_NOTHING_TO_GENERATE"
        }),
        503: errorResponse("当前环境未开启音频生成", {
          error: "当前环境未开启音频生成",
          code: "VOCAB_AUDIO_GENERATION_UNAVAILABLE"
        })
      }
    }
  },
  "/api/vocab/textbooks/{id}/audio-jobs/{jobId}": {
    get: {
      tags: ["字词"],
      summary: "读取整本英语词书音频任务进度",
      description:
        "任务按当前家庭和英语词书隔离；完成后成功项已原子替换，失败项可直接重新发起任务。",
      operationId: "getVocabWordbookAudioJob",
      parameters: [
        idParameter("英语词书编号"),
        {
          name: "jobId",
          in: "path",
          required: true,
          schema: { type: "string", minLength: 1, maxLength: 80 }
        }
      ],
      responses: {
        200: jsonResponse("音频任务进度", ref("VocabAudioJob")),
        403: errorResponse("需要家长会话"),
        404: errorResponse("任务或英语词书不存在")
      }
    }
  },
  "/api/vocab/audio": {
    get: {
      tags: ["字词"],
      summary: "读取当前家庭可用的听写音频",
      description:
        "英语词条优先使用当前家庭生成的音频，其次回退公共预置音频；语文使用公共预置音频。响应不进入共享缓存。",
      operationId: "getVocabAudio",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "term",
          in: "query",
          required: true,
          schema: { type: "string", minLength: 1, maxLength: 100 }
        },
        {
          name: "textbookId",
          in: "query",
          required: false,
          description:
            "当前听写使用的词书编号；提供时只优先取该家庭在这本词书中的生成音频，缺省时按家庭当前生成音频选择。",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "format",
          in: "query",
          required: false,
          schema: {
            type: "string",
            enum: ["mp3", "ogg"],
            default: "mp3"
          }
        }
      ],
      responses: {
        200: binaryResponse("听写音频", "audio/*"),
        206: binaryResponse("听写音频片段", "audio/*"),
        400: errorResponse("学科、词条或格式无效"),
        403: errorResponse("需要家长会话"),
        404: errorResponse("该听写音频暂不可用", {
          error: "该听写音频暂不可用",
          code: "AUDIO_NOT_FOUND"
        })
      }
    }
  },
  "/api/vocab/occurrences": {
    get: {
      tags: ["字词"],
      summary: "读取教材词条列表",
      description:
        "按教材返回全书词条（textbookId），或按单元/课文返回该学科词条（subject + unitId/lessonId）；含单元与课文名及当前学生是否已入册（itemId 为 null 表示未入册）。语文返回字/词、课本拼音与释义；英语返回单词与中文释义。",
      operationId: "listVocabOccurrences",
      parameters: [
        {
          name: "textbookId",
          in: "query",
          required: false,
          description:
            "教材编号；提供时返回该书分页词条并忽略 subject/unitId/lessonId",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "page",
          in: "query",
          required: false,
          description: "配合 textbookId 使用；默认第 1 页",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "pageSize",
          in: "query",
          required: false,
          description: "配合 textbookId 使用；默认 20，最大 100",
          schema: { type: "integer", minimum: 1, maximum: 100 }
        },
        {
          name: "query",
          in: "query",
          required: false,
          description: "按单词或中文含义搜索；英语优先匹配本册释义",
          schema: { type: "string", maxLength: 100 }
        },
        {
          name: "subject",
          in: "query",
          required: false,
          description: "学科；按教材查询时可省略",
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "unitId",
          in: "query",
          required: false,
          description: "教材单元编号；与 lessonId 至少提供一个",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "lessonId",
          in: "query",
          required: false,
          description: "课文编号；提供时优先按课文过滤",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("词条列表", ref("VocabOccurrences"), {
          items: []
        }),
        400: errorResponse("参数无效或缺少 unitId/lessonId"),
        404: errorResponse("教材不是语文/英语，或没有找到对应学科的教材单元或课文")
      }
    }
  },
  "/api/vocab/occurrences/{id}": {
    patch: {
      tags: ["字词"],
      summary: "修改教材词条",
      description:
        "修改该出现位置的词条文字、拼音/音标、释义或类别；语文拼音同时更新词条主拼音。",
      operationId: "updateVocabOccurrence",
      requestBody: requestBody(ref("VocabOccurrencePatch"), {
        example: { subject: "chinese", pinyin: "báo" }
      }),
      parameters: [idParameter("词条出现位置编号")],
      responses: {
        200: jsonResponse("更新后的词条", ref("VocabOccurrence")),
        400: errorResponse("参数无效或词条重复"),
        404: errorResponse("没有找到对应学科的词条")
      }
    },
    delete: {
      tags: ["字词"],
      summary: "删除教材词条",
      description:
        "删除该出现位置；词条在其他位置无挂载时一并删除主词条及其复习条目。",
      operationId: "deleteVocabOccurrence",
      parameters: [
        idParameter("词条出现位置编号"),
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科",
          schema: { type: "string", enum: ["chinese", "english"] }
        }
      ],
      responses: {
        200: jsonResponse("删除成功", {
          type: "object",
          required: ["deleted", "removedItems"],
          properties: {
            deleted: { type: "boolean", const: true },
            removedItems: {
              type: "integer",
              minimum: 0,
              description: "一并删除的复习条目数"
            }
          },
          additionalProperties: false
        }),
        400: errorResponse("参数无效"),
        404: errorResponse("没有找到对应学科的词条")
      }
    }
  },
  "/api/vocab/review/today": {
    get: {
      tags: ["字词"],
      summary: "今日到期复习清单",
      description:
        "到期优先、逾期最久在前；超出每日上限（默认 25，可配置 5～100）的条目顺延，不掺入未到期新词。只返回提示，不下发答案。可按学科过滤，计数仅统计该学科。",
      operationId: "getVocabReviewToday",
      parameters: [
        {
          name: "date",
          in: "query",
          required: false,
          description: "按指定日期模拟到期清单（YYYY-MM-DD），默认今天",
          schema: { type: "string", format: "date" }
        },
        {
          name: "subject",
          in: "query",
          required: false,
          description: "学科；缺省返回全部学科",
          schema: { type: "string", enum: ["chinese", "english"] }
        }
      ],
      responses: {
        200: jsonResponse("今日复习清单", ref("VocabReviewToday"), {
          date: "2026-11-28",
          dailyLimit: 25,
          dueCount: 0,
          deferredCount: 0,
          reviewedToday: 0,
          items: []
        }),
        400: errorResponse("日期格式无效")
      }
    }
  },
  "/api/vocab/reviews": {
    post: {
      tags: ["字词"],
      summary: "批量提交听写勾选结果",
      description:
        "人工勾选会/不会后批量提交。同日同条目重复提交按最后一次覆盖排期，历史事件全部保留。",
      operationId: "submitVocabReviews",
      requestBody: requestBody(ref("VocabReviewsInput"), {
        example: {
          reviews: [
            { itemId: 1, result: "correct", surface: "web" },
            { itemId: 2, result: "incorrect" }
          ]
        }
      }),
      responses: {
        200: jsonResponse("提交后的排期状态", ref("VocabReviewsResult"), {
          updated: []
        }),
        400: errorResponse("复习结果无效"),
        404: errorResponse("没有找到字词条目")
      }
    }
  },
  "/api/vocab/settings": {
    get: {
      tags: ["字词"],
      summary: "读取字词复习设置",
      operationId: "getVocabSettings",
      responses: {
        200: jsonResponse("字词设置", ref("VocabSettings"), {
          dailyLimit: 25,
          englishMode: "zh_to_en",
          englishAutoWaitSeconds: 10,
          chineseAutoWaitSeconds: 10,
          textbooks: { chinese: null, english: null }
        })
      }
    },
    put: {
      tags: ["字词"],
      summary: "更新字词复习设置",
      description:
        "每日复习上限 5～100；该上限也用于单词训练营推荐日均新词量。英语听写模式 zh_to_en（默认）或 en_to_zh；英语与语文自动听写等待时间分别为 3～60 秒（默认 10 秒，仅影响当前孩子对应学科的自动播放）；可选语文/英语教材编号（null 清除，读取时回退第一本有词教材）。",
      operationId: "updateVocabSettings",
      requestBody: requestBody(ref("VocabSettingsInput"), {
        example: {
          dailyLimit: 30,
          englishMode: "en_to_zh",
          englishAutoWaitSeconds: 10,
          chineseAutoWaitSeconds: 10,
          chineseTextbookId: 1
        }
      }),
      responses: {
        200: jsonResponse("更新后的字词设置", ref("VocabSettings")),
        400: errorResponse("设置值无效")
      }
    }
  },
  "/api/vocab/training-plan": {
    get: {
      tags: ["字词"],
      summary: "读取字词训练计划",
      description:
        "按学科和显式教材返回未复习新词、计划剩余天数、今日新词及复习数量；subject 缺省 english，兼容旧调用。",
      operationId: "getVocabTrainingPlan",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: false,
          description: "学科；缺省 english",
          schema: { type: "string", enum: ["chinese", "english"], default: "english" }
        },
        {
          name: "textbookId",
          in: "query",
          required: true,
          description: "对应学科的教材或英语词书编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("字词训练计划", ref("VocabTrainingPlan")),
        400: errorResponse("学科或教材编号无效"),
        404: errorResponse("没有找到对应学科教材")
      }
    },
    put: {
      tags: ["字词"],
      summary: "设置字词训练计划",
      description:
        "按完成天数或每日新词数设置所选语文或英语教材的听写计划；durationDays 与 dailyNewCount 必须且只能提供一个，subject 缺省 english。调整同一教材计划时保留原开始日期；按每日新词数设置时由服务端计算计划天数。",
      operationId: "saveVocabTrainingPlan",
      requestBody: requestBody(ref("VocabTrainingPlanInput"), {
        example: { subject: "chinese", textbookId: 1, durationDays: 60 }
      }),
      responses: {
        200: jsonResponse("更新后的字词训练计划", ref("VocabTrainingPlan")),
        400: errorResponse("学科、计划天数或每日新词数无效"),
        404: errorResponse("没有找到对应学科教材")
      }
    }
  },
  "/api/vocab/dictation": {
    get: {
      tags: ["字词"],
      summary: "获取听写出题提示",
      description:
        "语文显示课本拼音（多音字用 occurrence.pinyin_in_book），英语按模式显示中文或英文；缺省取今日到期清单，指定 unitId/lessonId 时按教材挂载出题。语文同一教材同一单元的词语若包含某生字，该生字不再单独听写；未覆盖生字使用固定组词（如“力（力量）”）并显示其拼音。scope=review&status=active 只返回今天已到期且已经提交过听写或复习结果的归属条目，正确提交推进新到期日后当天立即离队；status=mastered 返回已掌握分类；scope=new 返回训练计划中的今日新词。",
      operationId: "getVocabDictation",
      parameters: [
        {
          name: "subject",
          in: "query",
          required: true,
          description: "学科",
          schema: { type: "string", enum: ["chinese", "english"] }
        },
        {
          name: "mode",
          in: "query",
          required: false,
          description: "英语听写模式；缺省读系统设置",
          schema: { type: "string", enum: ["zh_to_en", "en_to_zh"] }
        },
        {
          name: "scope",
          in: "query",
          required: false,
          description:
            "review 按 status 返回复习队列，其中 active 仅包含今天到期项；new 返回语文或英语训练计划的今日新词。",
          schema: { type: "string", enum: ["review", "new"] }
        },
        {
          name: "status",
          in: "query",
          required: false,
          description:
            "配合 scope=review；缺省 active，active 仅返回今天到期项，mastered 查看已掌握项。",
          schema: { type: "string", enum: ["active", "mastered"] }
        },
        {
          name: "unitId",
          in: "query",
          required: false,
          description: "教材单元编号",
          schema: { type: "integer", minimum: 1 }
        },
        {
          name: "lessonId",
          in: "query",
          required: false,
          description: "课文编号",
          schema: { type: "integer", minimum: 1 }
        }
      ],
      responses: {
        200: jsonResponse("听写提示列表", ref("VocabDictation"), {
          subject: "chinese",
          mode: "pinyin_to_hanzi",
          items: []
        }),
        400: errorResponse("参数无效"),
        404: errorResponse("没有找到对应学科的教材单元或课文")
      }
    }
  },
  "/api/auth/setup": {
    post: {
      tags: ["家庭"],
      summary: "初始化默认家庭所有者",
      description: "仅首次部署可用；为默认家庭创建第一个家长账号并签发会话。",
      operationId: "setupDefaultFamilyOwner",
      requestBody: requestBody({
        type: "object",
        required: ["loginName", "password"],
        properties: {
          loginName: { type: "string", minLength: 3, maxLength: 40 },
          password: { type: "string", minLength: 8, maxLength: 128 }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("初始化的家庭、家长与家庭会话令牌", {
          type: "object",
          required: ["family", "user", "token"],
          properties: {
            family: ref("Family"),
            user: ref("FamilyUser"),
            token: { type: "string" }
          },
          additionalProperties: false
        }),
        400: errorResponse("参数无效"),
        409: errorResponse("默认家庭所有者已经初始化")
      }
    }
  },
  "/api/auth/register": {
    post: {
      tags: ["家庭"],
      summary: "使用邀请码注册家庭",
      description: "邀请制注册；创建家庭、所有者账号与首个孩子，并签发家庭会话。",
      operationId: "registerFamily",
      requestBody: requestBody({
        type: "object",
        required: ["inviteCode", "familyName", "loginName", "password"],
        properties: {
          inviteCode: { type: "string", minLength: 1 },
          familyName: { type: "string", minLength: 1, maxLength: 60 },
          loginName: { type: "string", minLength: 3, maxLength: 40 },
          password: { type: "string", minLength: 8, maxLength: 128 },
          childName: { type: "string", maxLength: 60 },
          childGrade: { type: "integer", minimum: 1, maximum: 9 }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("注册结果与会话令牌", {
          type: "object",
          required: ["family", "user", "token"],
          properties: {
            family: ref("Family"),
            user: ref("FamilyUser"),
            student: anyOfNullable(ref("Student")),
            token: { type: "string" }
          },
          additionalProperties: false
        }),
        400: errorResponse("邀请码无效、过期或用尽"),
        409: errorResponse("家庭数量或登录名冲突")
      }
    }
  },
  "/api/auth/login": {
    post: {
      tags: ["家庭"],
      summary: "家长登录",
      operationId: "loginFamily",
      requestBody: requestBody({
        type: "object",
        required: ["loginName", "password"],
        properties: {
          loginName: { type: "string" },
          password: { type: "string" }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("登录结果与家庭会话令牌", {
          type: "object",
          required: ["family", "user", "token"],
          properties: {
            family: ref("Family"),
            user: ref("FamilyUser"),
            token: { type: "string" }
          },
          additionalProperties: false
        }),
        401: errorResponse("登录名或密码错误"),
        403: errorResponse("家庭已停用")
      }
    }
  },
  "/api/auth/logout": {
    post: {
      tags: ["家庭"],
      summary: "家长登出",
      description: "吊销当前家庭会话；令牌放在 x-family-session 请求头。",
      operationId: "logoutFamily",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("会话吊销结果", {
          type: "object",
          required: ["revoked"],
          properties: { revoked: { type: "boolean" } }
        })
      }
    }
  },
  "/api/family": {
    get: {
      tags: ["家庭"],
      summary: "读取当前家庭概览",
      operationId: "getFamilyOverview",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("家庭、配额与孩子列表", {
          type: "object",
          required: ["family", "quota", "students"],
          properties: {
            family: ref("Family"),
            quota: ref("FamilyQuota"),
            students: { type: "array", items: ref("Student") }
          }
        }),
        401: errorResponse("需要家长会话")
      }
    },
    patch: {
      tags: ["家庭"],
      summary: "修改当前家庭名称",
      operationId: "updateFamily",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      requestBody: requestBody({
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", minLength: 1, maxLength: 60 } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的家庭", ref("Family")),
        400: errorResponse("家庭名称无效"),
        401: errorResponse("需要家长会话")
      }
    }
  },
  "/api/family/students": {
    get: {
      tags: ["家庭"],
      summary: "读取孩子列表",
      operationId: "listFamilyStudents",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("孩子列表", { type: "array", items: ref("Student") }),
        401: errorResponse("需要家长会话")
      }
    },
    post: {
      tags: ["家庭"],
      summary: "新增孩子档案",
      description: "受家庭孩子配额限制，默认 2 个。",
      operationId: "createFamilyStudent",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      requestBody: requestBody({
        type: "object",
        required: ["name", "grade"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 60 },
          grade: { type: "integer", minimum: 1, maximum: 9 }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("新增的孩子", ref("Student")),
        400: errorResponse("孩子信息无效"),
        401: errorResponse("需要家长会话"),
        409: errorResponse("孩子数量超过家庭配额")
      }
    }
  },
  "/api/family/current-student": {
    get: {
      tags: ["家庭"],
      summary: "读取当前孩子",
      description: "返回当前家长会话选中的孩子和家庭内可选孩子列表；没有当前孩子时返回可用的第一个孩子。",
      operationId: "getCurrentFamilyStudent",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("当前孩子与孩子列表", {
          type: "object",
          required: ["currentStudent", "currentStudentId", "students"],
          properties: {
            currentStudent: ref("Student"),
            currentStudentId: { type: "integer", minimum: 1 },
            students: { type: "array", items: ref("Student") }
          },
          additionalProperties: false
        }),
        401: errorResponse("需要家长会话"),
        404: errorResponse("家庭还没有可用的孩子档案")
      }
    },
    put: {
      tags: ["家庭"],
      summary: "切换当前孩子",
      description: "只切换当前家长会话的学习上下文，不迁移任何学习数据；其他会话和兄弟姐妹不受影响。",
      operationId: "switchCurrentFamilyStudent",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      requestBody: requestBody({
        type: "object",
        required: ["studentId"],
        properties: { studentId: { type: "integer", minimum: 1 } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("切换结果", {
          type: "object",
          required: ["previousStudentId", "currentStudentId", "currentStudent"],
          properties: {
            previousStudentId: { type: ["integer", "null"] },
            currentStudentId: { type: "integer", minimum: 1 },
            currentStudent: ref("Student")
          },
          additionalProperties: false
        }),
        401: errorResponse("需要家长会话"),
        403: errorResponse("孩子不属于当前家庭或已归档")
      }
    }
  },
  "/api/family/students/{id}/subject-books": {
    get: {
      tags: ["家庭"],
      summary: "读取孩子×学科教材设置",
      description: "按孩子返回数学教材、语文教材/词书和英语教材/词书；不读取家庭级当前教材。",
      operationId: "getFamilyStudentSubjectBooks",
      parameters: [
        idParameter("孩子编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("孩子与分学科教材设置", {
          type: "object",
          required: ["student", "subjects"],
          properties: {
            student: ref("Student"),
            subjects: { type: "object", additionalProperties: true }
          },
          additionalProperties: false
        }),
        401: errorResponse("需要家长会话"),
        404: errorResponse("家庭中没有这个孩子")
      }
    },
    put: {
      tags: ["家庭"],
      summary: "设置孩子×学科教材/词书",
      description: "语文和英语直接写入该孩子的字词教材设置；数学仅在孩子还没有数学教材时允许直接首次设置，已有教材必须走教材切换预演与执行。跨年级设置必须二次确认并填写原因。",
      operationId: "updateFamilyStudentSubjectBooks",
      parameters: [
        idParameter("孩子编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["subject", "textbookId"],
        properties: {
          subject: { type: "string", enum: ["math", "chinese", "english"] },
          textbookId: { type: ["integer", "null"], minimum: 1 },
          confirmCrossGrade: { type: "boolean" },
          gradeChangeReason: { type: "string", maxLength: 200 }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的分学科教材设置", {
          type: "object",
          required: ["student", "subjects"],
          properties: {
            student: ref("Student"),
            subjects: { type: "object", additionalProperties: true },
            gradeChange: { type: ["object", "null"], additionalProperties: true }
          },
          additionalProperties: false
        }),
        400: errorResponse("教材无效、已有数学教材需走切换流程或缺少跨年级确认"),
        401: errorResponse("需要家长会话"),
        404: errorResponse("家庭中没有这个孩子")
      }
    }
  },
  "/api/family/students/{id}": {
    patch: {
      tags: ["家庭"],
      summary: "修改孩子档案",
      operationId: "updateFamilyStudent",
      parameters: [
        idParameter("孩子编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 60 },
          grade: { type: "integer", minimum: 1, maximum: 9 },
          status: { type: "string", enum: ["active", "archived"] }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的孩子", ref("Student")),
        400: errorResponse("孩子信息无效"),
        401: errorResponse("需要家长会话"),
        404: errorResponse("家庭中没有这个孩子")
      }
    }
  },
  "/api/family/students/{id}/archive": {
    post: {
      tags: ["家庭"],
      summary: "归档孩子档案",
      operationId: "archiveFamilyStudent",
      parameters: [
        idParameter("孩子编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("归档后的孩子", ref("Student")),
        401: errorResponse("需要家长会话"),
        404: errorResponse("家庭中没有这个孩子")
      }
    }
  },
  "/api/family/audit": {
    get: {
      tags: ["家庭"],
      summary: "读取家庭审计日志",
      operationId: "listFamilyAudit",
      parameters: [
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } }
      ],
      responses: {
        200: jsonResponse("家庭审计事件", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        401: errorResponse("需要家长会话")
      }
    }
  },
  "/api/family/devices": {
    get: {
      tags: ["家庭"],
      summary: "读取家庭当前有效设备列表",
      description:
        "仅返回当前未吊销的设备。已吊销设备保留在服务端供安全审计和平台管理，不向家庭设备列表展示；同一终端重新扫码绑定会创建新的有效设备和令牌，旧令牌保持失效。",
      operationId: "listFamilyDevices",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("设备列表", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        401: errorResponse("需要家长会话")
      }
    }
  },
  "/api/family/devices/pairing-codes": {
    post: {
      tags: ["家庭"],
      summary: "生成一次性设备配对码",
      operationId: "createDevicePairingCode",
      parameters: [{ name: "x-family-session", in: "header", required: true, schema: { type: "string" } }],
      requestBody: requestBody({
        type: "object",
        required: ["studentId"],
        properties: {
          studentId: { type: "integer", minimum: 1 },
          ttlMinutes: { type: "integer", minimum: 1, maximum: 60 }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("配对码与有效期", {
          type: "object",
          required: ["code", "expiresAt", "studentId"],
          properties: {
            code: { type: "string" },
            expiresAt: { type: "string", format: "date-time" },
            studentId: { type: "integer" }
          }
        }),
        400: errorResponse("配对码参数无效"),
        401: errorResponse("需要家长会话"),
        404: errorResponse("孩子不存在")
      }
    }
  },
  "/api/family/devices/{id}": {
    patch: {
      tags: ["家庭"],
      summary: "改绑设备到其他孩子",
      description: "只改变后续取数，不迁移历史学习数据。",
      operationId: "rebindFamilyDevice",
      parameters: [
        idParameter("设备编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["studentId"],
        properties: { studentId: { type: "integer", minimum: 1 } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("改绑后的设备", { type: "object", additionalProperties: true }),
        400: errorResponse("孩子信息无效"),
        401: errorResponse("需要家长会话"),
        404: errorResponse("设备或孩子不存在")
      }
    }
  },
  "/api/family/devices/{id}/revoke": {
    post: {
      tags: ["家庭"],
      summary: "吊销设备令牌",
      description: "吊销后设备请求立即失效，并使设备 cacheEpoch 递增。",
      operationId: "revokeFamilyDevice",
      parameters: [
        idParameter("设备编号"),
        { name: "x-family-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("吊销后的设备", { type: "object", additionalProperties: true }),
        401: errorResponse("需要家长会话"),
        404: errorResponse("设备不存在")
      }
    }
  },
  "/api/devices/pair": {
    post: {
      tags: ["家庭"],
      summary: "设备使用一次性配对码注册",
      operationId: "pairDevice",
      requestBody: requestBody({
        type: "object",
        required: ["code"],
        properties: {
          code: { type: "string" },
          name: { type: "string", maxLength: 100 },
          kind: { type: "string", enum: ["eink", "tablet", "phone", "other"] }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("设备令牌、设备与绑定孩子", {
          type: "object",
          required: ["token", "device", "student"],
          properties: {
            token: { type: "string" },
            device: { type: "object", additionalProperties: true },
            student: { type: "object", additionalProperties: true }
          }
        }),
        400: errorResponse("配对码或设备类型无效"),
        409: errorResponse("配对码已使用、已过期或设备配额已满")
      }
    }
  },
  "/api/devices/me": {
    get: {
      tags: ["家庭"],
      summary: "读取当前设备与绑定孩子",
      description:
        "返回当前设备公开信息与绑定孩子；cacheEpoch 随改绑、吊销和家庭学习数据清除单调递增，供终端失效离线页面缓存。",
      operationId: "getDeviceProfile",
      parameters: [{ name: "x-device-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("设备信息", { type: "object", additionalProperties: true }),
        401: errorResponse("设备令牌无效或已吊销")
      }
    }
  },
  "/api/devices/heartbeat": {
    post: {
      tags: ["家庭"],
      summary: "设备心跳",
      operationId: "deviceHeartbeat",
      parameters: [{ name: "x-device-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("设备信息与最后在线时间", { type: "object", additionalProperties: true }),
        401: errorResponse("设备令牌无效或已吊销")
      }
    }
  },
  "/api/devices/pairing-claims": {
    post: {
      tags: ["家庭"],
      summary: "新终端发起扫码绑定申请",
      description:
        "终端无需预置家庭会话即可创建短时申请，返回仅终端保存的轮询密钥和可展示的二维码内容。二维码不包含长期设备令牌。",
      operationId: "createDevicePairingClaim",
      requestBody: requestBody({
        type: "object",
        properties: {
          name: { type: "string", maxLength: 100 },
          kind: { type: "string", enum: ["eink", "tablet", "phone", "other"] },
          ttlMinutes: { type: "integer", minimum: 1, maximum: 60 }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("绑定申请、轮询密钥与二维码内容", {
          type: "object",
          required: ["claimId", "pollSecret", "qrPayload", "pageUrl"],
          additionalProperties: true
        }),
        400: errorResponse("设备类型或有效期无效")
      }
    }
  },
  "/api/devices/pairing-claims/{claimId}": {
    get: {
      tags: ["家庭"],
      summary: "预览绑定申请或读取二维码 SVG",
      description:
        "format=svg 时公开返回二维码 SVG；其他请求需要家长会话，只返回申请状态和设备名称，用于扫码确认页。",
      operationId: "inspectDevicePairingClaim",
      parameters: [
        { name: "claimId", in: "path", required: true, schema: { type: "string" } },
        { name: "format", in: "query", required: false, schema: { type: "string", enum: ["svg"] } },
        familySessionHeader
      ],
      responses: {
        200: jsonResponse("绑定申请或二维码 SVG", {
          oneOf: [
            { type: "object", additionalProperties: true },
            { type: "string" }
          ]
        }),
        404: errorResponse("绑定申请不存在"),
        410: errorResponse("绑定申请已过期")
      }
    }
  },
  "/api/devices/pairing-claims/{claimId}/approve": {
    post: {
      tags: ["家庭"],
      summary: "家长确认扫码绑定并选择孩子",
      description: "绑定孩子必须属于当前家长家庭。确认后申请仍须由原终端使用轮询密钥单次领取。",
      operationId: "approveDevicePairingClaim",
      parameters: [
        { name: "claimId", in: "path", required: true, schema: { type: "string" } },
        familySessionHeader
      ],
      requestBody: requestBody({
        type: "object",
        required: ["studentId"],
        properties: { studentId: { type: "integer", minimum: 1 } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("已确认的申请与孩子", { type: "object", additionalProperties: true }),
        401: errorResponse("需要家长会话"),
        404: errorResponse("申请或孩子不存在"),
        409: errorResponse("申请已被处理"),
        410: errorResponse("申请已过期")
      }
    }
  },
  "/api/devices/pairing-claims/{claimId}/claim": {
    post: {
      tags: ["家庭"],
      summary: "终端轮询并单次领取设备令牌",
      description:
        "轮询密钥只保存在发起申请的终端。家长确认前返回 202；确认后返回 201 和一次性设备令牌，重复领取返回 409。",
      operationId: "claimDevicePairingClaim",
      parameters: [
        { name: "claimId", in: "path", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["pollSecret"],
        properties: { pollSecret: { type: "string" } },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("设备令牌、设备与绑定孩子", { type: "object", additionalProperties: true }),
        202: jsonResponse("等待家长确认", { type: "object", additionalProperties: true }),
        403: errorResponse("轮询密钥无效"),
        409: errorResponse("申请已被领取"),
        410: errorResponse("申请已过期")
      }
    }
  },
  "/api/devices/pairing-claims/{claimId}/page": {
    get: {
      tags: ["家庭", "墨水屏"],
      summary: "读取终端绑定二维码页面帧",
      description: "仅原终端使用轮询密钥读取 800×480、48000 字节的 1bpp 二维码帧。",
      operationId: "getDevicePairingClaimPage",
      parameters: [
        { name: "claimId", in: "path", required: true, schema: { type: "string" } },
        { name: "x-pairing-claim-secret", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: binaryResponse("绑定二维码页面帧", "application/octet-stream"),
        403: errorResponse("轮询密钥无效"),
        410: errorResponse("申请已过期")
      }
    }
  },
  "/api/admin/login": {
    post: {
      tags: ["后台"],
      summary: "平台管理员登录",
      operationId: "loginPlatformAdmin",
      requestBody: requestBody({
        type: "object",
        required: ["loginName", "password"],
        properties: {
          loginName: { type: "string" },
          password: { type: "string" }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("管理员与后台会话令牌", {
          type: "object",
          required: ["admin", "token"],
          properties: {
            admin: { type: "object", additionalProperties: true },
            token: { type: "string" }
          }
        }),
        401: errorResponse("管理员登录失败")
      }
    }
  },
  "/api/admin/logout": {
    post: {
      tags: ["后台"],
      summary: "平台管理员登出",
      operationId: "logoutPlatformAdmin",
      parameters: [{ name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }],
      responses: {
        200: jsonResponse("会话吊销结果", {
          type: "object",
          required: ["revoked"],
          properties: { revoked: { type: "boolean" } }
        })
      }
    }
  },
  "/api/admin/invite-codes": {
    get: {
      tags: ["后台"],
      summary: "列出邀请码",
      operationId: "listAdminInviteCodes",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } }
      ],
      responses: {
        200: jsonResponse("邀请码列表", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        403: errorResponse("需要平台管理员权限")
      }
    },
    post: {
      tags: ["后台"],
      summary: "创建家庭邀请码",
      operationId: "createAdminInviteCode",
      parameters: [{ name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }],
      requestBody: requestBody(
        {
          type: "object",
          properties: {
            maxUses: { type: "integer", minimum: 1, maximum: 50, default: 1 },
            ttlDays: { type: "integer", minimum: 1, maximum: 365, default: 7 },
            expiresAt: { type: "string", format: "date-time" }
          },
          additionalProperties: false
        },
        { required: false }
      ),
      responses: {
        201: jsonResponse("创建的邀请码（原文只返回一次）", {
          type: "object",
          required: ["id", "code"],
          properties: {
            id: { type: "integer" },
            code: { type: "string" },
            maxUses: { type: "integer" },
            expiresAt: { type: "string", format: "date-time" }
          },
          additionalProperties: true
        }),
        400: errorResponse("邀请码参数无效"),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/admin/invite-codes/{id}/revoke": {
    post: {
      tags: ["后台"],
      summary: "吊销邀请码",
      operationId: "revokeAdminInviteCode",
      parameters: [
        idParameter("邀请码编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("吊销结果", {
          type: "object",
          required: ["revoked"],
          properties: { revoked: { type: "boolean" } }
        }),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("邀请码不存在")
      }
    }
  },
  "/api/admin/families": {
    get: {
      tags: ["后台"],
      summary: "列出家庭接入摘要",
      description: "只返回家庭运营摘要、配额和在用数量，不返回聊天、作答正文或凭据。",
      operationId: "listAdminFamilies",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 100 } }
      ],
      responses: {
        200: jsonResponse("家庭摘要列表", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        401: errorResponse("管理员会话无效"),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/admin/families/{id}": {
    get: {
      tags: ["后台"],
      summary: "读取家庭运营详情",
      description: "返回家庭账号、孩子、设备和配额的操作状态，不返回聊天和作答正文。",
      operationId: "getAdminFamily",
      parameters: [
        idParameter("家庭编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("家庭运营详情", { type: "object", additionalProperties: true }),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("家庭不存在")
      }
    }
  },
  "/api/admin/families/{id}/status": {
    patch: {
      tags: ["后台"],
      summary: "停用或恢复家庭接入",
      description: "可逆操作。停用后家长会话和设备令牌失效；不删除家庭数据。",
      operationId: "updateAdminFamilyStatus",
      parameters: [
        idParameter("家庭编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["status"],
        properties: { status: { type: "string", enum: ["active", "disabled"] } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的家庭", { type: "object", additionalProperties: true }),
        400: errorResponse("状态无效"),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("家庭不存在")
      }
    }
  },
  "/api/admin/devices/{id}/revoke": {
    post: {
      tags: ["后台"],
      summary: "平台吊销设备",
      description: "立即撤销设备令牌；家庭数据保留。",
      operationId: "revokeAdminDevice",
      parameters: [
        idParameter("设备编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("已吊销设备", { type: "object", additionalProperties: true }),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("设备不存在")
      }
    }
  },
  "/api/admin/feature-flags": {
    get: {
      tags: ["后台"],
      summary: "列出可选功能开关",
      description: "只包含可选或兼容能力，不提供关闭核心学习与安全策略的开关。",
      operationId: "listAdminFeatureFlags",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("功能开关列表", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/admin/feature-flags/{key}": {
    patch: {
      tags: ["后台"],
      summary: "更新可选功能开关",
      operationId: "updateAdminFeatureFlag",
      parameters: [
        { name: "key", in: "path", required: true, schema: { type: "string" } },
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["enabled"],
        properties: { enabled: { type: "boolean" } },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的功能开关", { type: "object", additionalProperties: true }),
        400: errorResponse("开关值无效"),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("功能开关不存在")
      }
    }
  },
  "/api/admin/audit": {
    get: {
      tags: ["后台"],
      summary: "读取平台操作审计",
      operationId: "listAdminAudit",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } },
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
        { name: "action", in: "query", required: false, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("平台审计事件", {
          type: "array",
          items: { type: "object", additionalProperties: true }
        }),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/admin/families/{id}/quota": {
    patch: {
      tags: ["后台"],
      summary: "调整家庭孩子配额",
      operationId: "updateFamilyQuota",
      parameters: [
        idParameter("家庭编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        properties: {
          maxChildren: { type: "integer", minimum: 1, maximum: 20 },
          maxDevices: { type: "integer", minimum: 1, maximum: 100 }
        },
        additionalProperties: false
      }),
      responses: {
        200: jsonResponse("更新后的配额", ref("FamilyQuota")),
        400: errorResponse("配额无效"),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("家庭不存在")
      }
    }
  },
  "/api/admin/question-bank": {
    get: {
      tags: ["后台"],
      summary: "列出公共题草稿与版本状态",
      description: "仅返回公共题；家庭私有题不会出现在平台管理结果中。",
      operationId: "listAdminPublicQuestions",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } },
        { name: "subject", in: "query", required: false, schema: questionSubjectSchema },
        { name: "grade", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 12 } },
        { name: "includeRetired", in: "query", required: false, schema: { type: "boolean", default: false } },
        { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 100 } }
      ],
      responses: {
        200: jsonResponse("公共题列表", {
          type: "array",
          items: ref("QuestionBankQuestionSummary")
        }),
        403: errorResponse("需要平台管理员权限")
      }
    },
    post: {
      tags: ["后台"],
      summary: "创建公共题",
      description: "平台管理员创建公共题草稿；来源和版权/授权说明齐全后才能发布。家庭只能读取已发布题目。",
      operationId: "createPublicQuestion",
      parameters: [
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["subject", "content"],
        properties: {
          subject: questionSubjectSchema,
          grade: { type: ["integer", "null"], minimum: 1, maximum: 12 },
          content: { type: "object", additionalProperties: true },
          textbookAlignments: { type: "array", items: { type: "object", additionalProperties: true } },
          contentTags: { type: "array", items: { type: "string" } },
          source: { description: "题目来源" },
          copyright: { description: "版权说明" },
          license: { description: "授权说明" }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("创建的公共题与当前版本", ref("QuestionBankQuestion")),
        400: errorResponse("题目内容或学科无效"),
        403: errorResponse("需要平台管理员权限")
      }
    }
  },
  "/api/admin/question-bank/{id}/versions": {
    post: {
      tags: ["后台"],
      summary: "新增公共题版本",
      description: "已发布内容不可原地修改；新增版本默认草稿，发布时校验来源和版权/授权说明。",
      operationId: "addPublicQuestionVersion",
      parameters: [
        idParameter("题目编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      requestBody: requestBody({
        type: "object",
        required: ["content"],
        properties: {
          content: { type: "object", additionalProperties: true },
          status: { type: "string", enum: ["draft", "reviewing", "published"] },
          source: { description: "题目来源" },
          copyright: { description: "版权说明" },
          license: { description: "授权说明" }
        },
        additionalProperties: false
      }),
      responses: {
        201: jsonResponse("更新后的公共题与新版本", ref("QuestionBankQuestion")),
        400: errorResponse("题目内容无效"),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("公共题不存在")
      }
    }
  },
  "/api/admin/question-bank/{id}/publish": {
    post: {
      tags: ["后台"],
      summary: "发布公共题",
      description: "发布最新版本；来源或版权/授权说明缺失时拒绝发布。",
      operationId: "publishPublicQuestion",
      parameters: [
        idParameter("题目编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("已发布的公共题", ref("QuestionBankQuestion")),
        400: errorResponse("来源或版权/授权说明缺失"),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("公共题不存在")
      }
    }
  },
  "/api/admin/question-bank/{id}/retire": {
    post: {
      tags: ["后台"],
      summary: "下架公共题",
      description: "将公共题标记为 retired，保留版本和审计记录。",
      operationId: "retireAdminPublicQuestion",
      parameters: [
        idParameter("题目编号"),
        { name: "x-platform-session", in: "header", required: true, schema: { type: "string" } }
      ],
      responses: {
        200: jsonResponse("已下架公共题", ref("QuestionBankQuestion")),
        403: errorResponse("需要平台管理员权限"),
        404: errorResponse("公共题不存在")
      }
    }
  },
  "/api/question-bank": {
    get: {
      tags: ["题库"],
      summary: "读取当前家庭可见题库",
      description: "返回公共题和当前家庭题；家庭题不会出现在其他家庭结果中。传 studentId 时按该孩子年级和当前教材对齐过滤，传 textbookId 时按指定教材对齐过滤。",
      operationId: "listQuestionBank",
      parameters: [
        { name: "subject", in: "query", required: false, schema: questionSubjectSchema },
        { name: "scope", in: "query", required: false, schema: { type: "string", enum: ["public", "family"] } },
        { name: "grade", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 12 } },
        { name: "studentId", in: "query", required: false, schema: { type: "integer", minimum: 1 }, description: "按当前孩子年级与教材过滤" },
        { name: "textbookId", in: "query", required: false, schema: { type: "integer", minimum: 1 }, description: "按指定教材对齐过滤" }
      ],
      responses: {
        200: jsonResponse("可见题库列表", {
          type: "array",
          items: ref("QuestionBankQuestionSummary")
        }),
        400: errorResponse("筛选参数无效")
      }
    }
  },
  "/api/question-bank/{id}": {
    get: {
      tags: ["题库"],
      summary: "读取题目详情与当前版本",
      description: "公共题所有家庭可读；家庭题仅所属家庭可读。",
      operationId: "getQuestionBankQuestion",
      parameters: [idParameter("题目编号")],
      responses: {
        200: jsonResponse("题目详情", ref("QuestionBankQuestion")),
        404: errorResponse("题目不存在或无权访问")
      }
    }
  }
});
const INFO_DESCRIPTION = [
  "子鱼学习AI 的本地学习数据 HTTP API，覆盖教材、字词、附件、错题、题库、复习、知识库、反馈和运维。",
  "",
  "### 接入前须知",
  "",
  "- 当前服务未内置账号体系或 API Key。默认只监听 `127.0.0.1`；对第三方开放时请放在反向代理/API 网关之后，并补上 TLS、鉴权和访问日志。",
  "- 浏览器跨域调用默认不被允许；第三方前端应使用同源代理或服务端调用。",
  "- 正式路径不带尾斜杠。服务兼容 `/api/.../` 写法；`/api`、`/api-docs`、`/docs` 会 308 重定向到 `/api/docs`，`/openapi.json` 会重定向到 `/api/openapi.json`。",
  "- 所有 JSON 错误统一为 `{ error, code? }`；路由不存在时为 404 + `ROUTE_NOT_FOUND`。",
  "- 写接口使用 `Idempotency-Key` 时，同键重放返回首次结果；不同请求复用同键会冲突。",
  "- 图片上传、裁剪使用图片二进制请求体；读取图片返回二进制，不返回本地路径。",
  "- 单图 OCR 和批量扫描只调用同一部署环境内的 OCR Service，不发送给外部多模态模型，也不需要额外同意参数。",
  "- `DELETE /api/learning-data` 会不可逆删除全部学习数据，调用前必须先备份。",
  "",
  "### 推荐接入流程",
  "",
  "1. `GET /api/health` 检查服务；`GET /api/bootstrap` 读取当前学生和教材。",
  "2. 文字题直接 `POST /api/mistakes`；图片题先 `POST /api/attachments`，再带 `attachmentIds` 保存。",
  "3. 作业页可先 `POST /api/questions/scans` 生成候选；`single` 直接分析，`multi` 勾选后调用 `/analyze`，再通过 `/import` 写入统一题库。",
  "4. 通过 `GET /api/review/queue` 取题，`POST /api/mistakes/{id}/attempts` 提交作答。",
  "5. 使用 `GET /api/feedback/daily`、`/weekly`、`/calendar` 和 `/day` 展示学习反馈。"
].join("\n");

export function buildOpenApiDocument({
  baseUrl = "/",
  version = "0.40.0"
} = {}) {
  return {
    openapi: "3.1.0",
    info: {
      title: "子鱼学习AI 学习数据 API",
      version,
      summary: "面向第三方集成的学习数据只读/写入接口",
      description: INFO_DESCRIPTION,
      contact: { name: "子鱼学习AI" }
    },
    servers: [
      {
        url: baseUrl,
        description: "当前部署（由请求 Host 动态生成）"
      }
    ],
    tags: TAGS,
    paths,
    components,
    "x-api-audience": "third-party",
    "x-authentication": "none",
    "x-idempotency-header": "Idempotency-Key"
  };
}

export { TAGS };
