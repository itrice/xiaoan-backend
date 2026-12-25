import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { LearningRepository } from "../src/database.js";
import { AttachmentStore } from "../src/attachments.js";
import {
  importQuestionScan
} from "../src/question-bank/scan-service.js";
import {
  InternalOcrClient,
  OcrTextQuestionScanner
} from "../src/question-bank/scanner.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function temporaryDirectory(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTemporaryDirectory(directory) {
  try {
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100
    });
  } catch {
    // Windows may retain SQLite handles until process exit.
  }
}

async function makeImage() {
  return sharp({
    create: {
      width: 800,
      height: 1000,
      channels: 3,
      background: { r: 250, g: 250, b: 250 }
    }
  })
    .png()
    .toBuffer();
}

function createMistake(repository, overrides = {}) {
  return repository.createMistake({
    subject: "math",
    question: "计算：324 ÷ 6",
    studentAnswer: "54",
    correctAnswer: "54",
    analysis: "",
    knowledgePoint: "除法",
    errorType: "计算错误",
    questionType: "calculation",
    calculationLayout: "vertical",
    attachmentIds: [],
    ...overrides
  });
}

test("基础题型、计算布局和旧 general 兼容规则", () => {
  const directory = temporaryDirectory("question-basic-types-");
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    const types = [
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
    ];
    for (const questionType of types) {
      const created = createMistake(repository, {
        questionType,
        calculationLayout:
          questionType === "calculation" ? "horizontal" : undefined
      });
      assert.equal(created.questionType, questionType);
      assert.equal(
        created.calculationLayout,
        questionType === "calculation" ? "horizontal" : null
      );
    }
    for (const layout of ["horizontal", "vertical", "stepwise"]) {
      const created = createMistake(repository, {
        calculationLayout: layout
      });
      assert.equal(created.calculationLayout, layout);
    }
    assert.throws(
      () =>
        createMistake(repository, {
          questionType: "word_problem",
          calculationLayout: "vertical"
        }),
      (error) => error.code === "QUESTION_LAYOUT_NOT_APPLICABLE"
    );
    const general = createMistake(repository, {
      questionType: "general",
      calculationLayout: undefined
    });
    assert.equal(general.questionType, "general");
    assert.equal(general.calculationLayout, null);

    const updated = repository.updateMistake(general.id, {
      questionType: "calculation",
      calculationLayout: "stepwise"
    });
    assert.equal(updated.mistake.questionType, "calculation");
    assert.equal(updated.mistake.calculationLayout, "stepwise");
    const cleared = repository.updateMistake(general.id, {
      questionType: "short_answer"
    });
    assert.equal(cleared.mistake.calculationLayout, null);
  } finally {
    repository.close();
    removeTemporaryDirectory(directory);
  }
});

test("计算题可混合保存小问形式且修改形式进入题目修订", () => {
  const directory = temporaryDirectory("question-part-layouts-");
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    const created = createMistake(repository, {
      question: "1. 计算下面各题。",
      correctAnswer: "484；84",
      knowledgePoint: "整数乘除法",
      questionType: "calculation",
      calculationLayout: "horizontal",
      parts: [
        {
          label: "（1）",
          prompt: "356 + 128",
          studentAnswer: "484",
          acceptedAnswers: ["484"],
          calculationLayout: "horizontal"
        },
        {
          label: "（2）",
          prompt: "504 ÷ 6",
          studentAnswer: "84",
          acceptedAnswers: ["84"],
          calculationLayout: "vertical"
        }
      ]
    });
    assert.equal(created.calculationLayout, "horizontal");
    assert.deepEqual(
      created.parts.map((part) => ({
        label: part.label,
        prompt: part.prompt,
        calculationLayout: part.calculationLayout
      })),
      [
        {
          label: "（1）",
          prompt: "356 + 128",
          calculationLayout: "horizontal"
        },
        {
          label: "（2）",
          prompt: "504 ÷ 6",
          calculationLayout: "vertical"
        }
      ]
    );

    assert.throws(
      () =>
        createMistake(repository, {
          questionType: "word_problem",
          calculationLayout: null,
          parts: [
            {
              label: "（1）",
              prompt: "小明有多少本书？",
              acceptedAnswers: ["12"],
              calculationLayout: "vertical"
            }
          ]
        }),
      (error) => error.code === "QUESTION_LAYOUT_NOT_APPLICABLE"
    );

    const updated = repository.updateMistake(created.id, {
      parts: [
        {
          label: "（1）",
          prompt: "356 + 128",
          studentAnswer: "484",
          acceptedAnswers: ["484"],
          calculationLayout: "stepwise"
        },
        {
          label: "（2）",
          prompt: "504 ÷ 6",
          studentAnswer: "84",
          acceptedAnswers: ["84"],
          calculationLayout: "vertical"
        }
      ]
    });
    assert.equal(updated.changedFields.includes("parts"), true);
    assert.equal(updated.revisionAfter, updated.revisionBefore + 1);
    assert.equal(updated.learningReset, true);
    assert.deepEqual(
      updated.mistake.parts.map((part) => part.calculationLayout),
      ["stepwise", "vertical"]
    );

    const general = repository.updateMistake(created.id, {
      questionType: "word_problem",
      calculationLayout: null
    });
    assert.equal(general.mistake.questionType, "word_problem");
    assert.equal(general.mistake.calculationLayout, null);
    assert.deepEqual(
      general.mistake.parts.map((part) => part.calculationLayout),
      [null, null]
    );

    const draft = repository.createMistakeDraft({
      question: "1. 计算下面各题。",
      correctAnswer: "484；84",
      knowledgePoint: "整数乘除法",
      questionType: "calculation",
      calculationLayout: "horizontal",
      parts: [
        {
          label: "（1）",
          prompt: "356 + 128",
          studentAnswer: "484",
          acceptedAnswers: ["484"],
          calculationLayout: "horizontal"
        },
        {
          label: "（2）",
          prompt: "504 ÷ 6",
          studentAnswer: "84",
          acceptedAnswers: ["84"],
          calculationLayout: "vertical"
        }
      ]
    });
    assert.equal(draft.questionType, "calculation");
    assert.equal(draft.calculationLayout, "horizontal");
    assert.deepEqual(
      draft.parts.map((part) => part.calculationLayout),
      ["horizontal", "vertical"]
    );
    assert.equal(Object.hasOwn(draft.diagnosis, "_draft"), false);
    const savedDraft = repository.saveMistakeDraft(draft.id);
    assert.equal(savedDraft.status, "saved");
    assert.equal(savedDraft.mistake.questionType, "calculation");
    assert.equal(savedDraft.mistake.calculationLayout, "horizontal");
    assert.deepEqual(
      savedDraft.mistake.parts.map((part) => part.calculationLayout),
      ["horizontal", "vertical"]
    );
  } finally {
    repository.close();
    removeTemporaryDirectory(directory);
  }
});

test("OCR 分析 schema 保留计算题布局和应用题类型", async () => {
  const blocks = [
    {
      order: 1,
      text: "324÷6=54",
      bbox: [0, 0, 500, 100],
      confidence: 0.98
    }
  ];
  const image = await makeImage();
  const makeScanner = (candidate) =>
    new OcrTextQuestionScanner({
      ocrClient: new InternalOcrClient({
        baseUrl: "https://ocr.example",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              engine: "rapidocr",
              modelVersion: "PP-OCRv6-small",
              width: 800,
              height: 1000,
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
  const evidence = [
    {
      field: "text",
      blockId: "i1b1",
      start: 0,
      end: "324÷6=54".length
    },
    {
      field: "parts[0].prompt",
      blockId: "i1b1",
      start: 0,
      end: "324÷6".length
    }
  ];
  const calculation = await makeScanner({
    evidence,
    text: "324÷6=54",
    questionType: "calculation",
    calculationLayout: "horizontal",
    completeness: "complete",
    parts: [
      {
        prompt: "324÷6",
        suggestedAnswer: "54",
        answerType: "number",
        calculationLayout: "vertical"
      }
    ]
  }).scan({
    subject: "math",
    images: [{ mimeType: "image/png", buffer: image }]
  });
  assert.equal(calculation.candidates[0].questionType, "calculation");
  assert.equal(calculation.candidates[0].calculationLayout, "horizontal");
  assert.equal(
    calculation.candidates[0].parts[0].calculationLayout,
    "vertical"
  );

  const wordProblem = await makeScanner({
    evidence,
    text: "324÷6=54",
    questionType: "word_problem",
    calculationLayout: "vertical",
    completeness: "complete",
    parts: [
      {
        prompt: "324÷6",
        suggestedAnswer: "54",
        answerType: "number"
      }
    ]
  }).scan({
    subject: "math",
    images: [{ mimeType: "image/png", buffer: image }]
  });
  assert.equal(wordProblem.candidates[0].questionType, "word_problem");
  assert.equal(wordProblem.candidates[0].calculationLayout, null);
  assert.equal(
    wordProblem.candidates[0].parts[0].calculationLayout,
    null
  );
});

test("题组增删改、单题唯一归属和删除题组保留题目", () => {
  const directory = temporaryDirectory("question-groups-");
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    const first = createMistake(repository, { question: "计算：10+20" });
    const second = createMistake(repository, { question: "计算：30+40" });
    const loose = createMistake(repository, {
      questionType: "word_problem",
      calculationLayout: undefined,
      question: "应用题"
    });
    const ungrouped = createMistake(repository, {
      question: "计算：50+50"
    });
    const group = repository.createQuestionGroup({
      subject: "math",
      title: "计算题组",
      groupType: "calculation_set"
    });
    const populated = repository.addQuestionGroupItems(group.id, [
      first.id,
      second.id
    ]);
    assert.equal(populated.questionCount, 2);
    assert.deepEqual(
      populated.questions.map((question) => question.id),
      [first.id, second.id]
    );

    const other = repository.createQuestionGroup({
      subject: "math",
      title: "另一组",
      groupType: "calculation_set"
    });
    const renamed = repository.updateQuestionGroup(other.id, {
      title: "另一组（改）",
      groupType: "general"
    });
    assert.equal(renamed.title, "另一组（改）");
    assert.equal(renamed.groupType, "general");
    assert.throws(
      () => repository.addQuestionGroupItems(other.id, [first.id]),
      (error) => error.code === "QUESTION_ALREADY_GROUPED"
    );
    const chinese = createMistake(repository, {
      subject: "chinese",
      questionType: "general",
      calculationLayout: undefined,
      knowledgePoint: "字词",
      question: "看拼音写汉字"
    });
    assert.throws(
      () => repository.addQuestionGroupItems(other.id, [chinese.id]),
      (error) => error.code === "QUESTION_GROUP_SUBJECT_MISMATCH"
    );
    const otherWithLoose = repository.addQuestionGroupItems(other.id, [
      loose.id
    ]);
    assert.equal(otherWithLoose.questions[0].id, loose.id);

    const grouped = repository.listQuestions({
      subject: "math",
      questionType: "calculation",
      grouped: true
    });
    assert.deepEqual(
      grouped.slice(0, 2).map((question) => question.groupId),
      [group.id, group.id]
    );
    assert.equal(
      repository.listQuestions({ subject: "math", grouped: false }).some(
        (question) => question.id === ungrouped.id
      ),
      true
    );

    assert.equal(repository.deleteQuestionGroup(group.id), true);
    assert.equal(repository.getQuestion(first.id).groupId, null);
    assert.ok(repository.getQuestion(first.id));
  } finally {
    repository.close();
    removeTemporaryDirectory(directory);
  }
});

test("题组 HTTP API 创建、加题、读取和删除", async () => {
  const directory = temporaryDirectory("question-groups-http-");
  const server = await startServer({ directory });
  try {
    const first = await fetch(`${server.baseUrl}/api/mistakes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: "math",
        questionType: "calculation",
        calculationLayout: "horizontal",
        question: "18 + 24",
        studentAnswer: "42",
        correctAnswer: "42",
        knowledgePoint: "加法",
        errorType: "计算错误"
      })
    });
    assert.equal(first.status, 201);
    const question = await first.json();
    const created = await fetch(`${server.baseUrl}/api/question-groups`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: "math",
        title: "口算练习",
        groupType: "calculation_set"
      })
    });
    assert.equal(created.status, 201);
    const group = await created.json();
    const added = await fetch(
      `${server.baseUrl}/api/question-groups/${group.id}/items`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionIds: [question.id] })
      }
    );
    assert.equal(added.status, 200);
    const populated = await added.json();
    assert.equal(populated.questions[0].groupId, group.id);
    assert.equal(populated.questions[0].groupPosition, 1);
    const patched = await fetch(
      `${server.baseUrl}/api/question-groups/${group.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "口算练习（改）" })
      }
    );
    assert.equal(patched.status, 200);
    assert.equal((await patched.json()).title, "口算练习（改）");
    const filtered = await fetch(
      `${server.baseUrl}/api/questions?subject=math&questionType=calculation&grouped=true`
    );
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json();
    assert.equal(filteredBody.questions[0].groupId, group.id);
    assert.equal(filteredBody.questions[0].calculationLayout, "horizontal");
    assert.equal(
      (await fetch(`${server.baseUrl}/api/question-groups/${group.id}`)).status,
      200
    );
    assert.equal(
      (
        await fetch(
          `${server.baseUrl}/api/question-groups/${group.id}/items/${question.id}`,
          { method: "DELETE" }
        )
      ).status,
      200
    );
    const secondAdd = await fetch(
      `${server.baseUrl}/api/question-groups/${group.id}/items`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionIds: [question.id] })
      }
    );
    assert.equal(secondAdd.status, 200);
    assert.equal(
      (
        await fetch(`${server.baseUrl}/api/question-groups/${group.id}`, {
          method: "DELETE"
        })
      ).status,
      200
    );
    assert.equal(
      (await fetch(`${server.baseUrl}/api/questions/${question.id}`)).status,
      200
    );
  } finally {
    await stopServer(server.child);
    removeTemporaryDirectory(directory);
  }
});

test("OCR 导入多道计算题会创建题组并保存竖式演算图片", async () => {
  const directory = temporaryDirectory("question-group-import-");
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  const store = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  try {
    const saved = store.save(await makeImage(), {
      declaredMime: "image/png",
      originalName: "calculation-set.png",
      kind: "question"
    });
    const attachment = repository.insertAttachment(saved);
    const candidate = (candidateNo, region) => ({
      status: "ready",
      analysisStage: "analyzed",
      analysisStatus: "succeeded",
      questionNo: candidateNo,
      text: candidateNo === 1 ? "324 ÷ 6" : "125 × 8",
      questionType: "calculation",
      calculationLayout: candidateNo === 1 ? "horizontal" : "vertical",
      solutionThought: "先确定除数，再完成竖式计算。",
      solutionSteps: ["写出被除数与除数", "逐位计算并对齐", "写出最终答案"],
      answer: candidateNo === 1 ? "54" : "1000",
      studentAnswer: candidateNo === 1 ? "54" : "1000",
      suggestedAnswer: candidateNo === 1 ? "54" : "1000",
      parts: [
        {
          partNo: 1,
          label: "小问 1",
          prompt: candidateNo === 1 ? "324 ÷ 6" : "125 × 8",
          studentAnswer: candidateNo === 1 ? "54" : "1000",
          suggestedAnswer: candidateNo === 1 ? "54" : "1000",
          answerType: "number",
          calculationLayout: "vertical",
          comparisonRule: "auto",
          confidence: 0.95,
          pendingReasons: []
        }
      ],
      completenessStatus: "complete",
      suspectedWrong: true,
      answerPending: false,
      confidence: 0.95,
      region,
      sourceBlocks: []
    });
    const scan = repository.createQuestionScanTask({
      subject: "math",
      attachmentIds: [attachment.id],
      scanMode: "multi",
      status: "ready",
      stage: "complete",
      candidates: [
        candidate(1, { x: 0, y: 0, width: 1, height: 0.45 }),
        candidate(2, { x: 0, y: 0.5, width: 1, height: 0.45 })
      ],
      scanner: { provider: "fixture", model: "fixture" }
    });
    for (const item of scan.candidates) {
      repository.confirmQuestionScanCandidate(scan.id, item.id, {
        expectedVersion: item.version
      });
    }
    const prepared = repository.getQuestionScan(scan.id);
    const result = await importQuestionScan({
      repository,
      attachmentStore: store,
      scanId: scan.id,
      candidateIds: prepared.candidates.map((item) => item.id),
      expectedVersions: Object.fromEntries(
        prepared.candidates.map((item) => [item.id, item.version])
      )
    });
    assert.equal(result.successCount, 2);
    const groupIds = result.results.map((item) => item.groupId);
    assert.equal(new Set(groupIds).size, 1);
    assert.ok(groupIds[0]);
    const group = repository.getQuestionGroup(groupIds[0]);
    assert.equal(group.questionCount, 2);
    assert.equal(group.groupType, "calculation_set");
    for (const question of group.questions) {
      assert.equal(question.questionType, "calculation");
      assert.equal(
        question.calculationLayout,
        question.question.includes("324") ? "horizontal" : "vertical"
      );
      const withSolution = repository.getQuestion(question.id, {
        includeSolution: true
      });
      assert.equal(
        withSolution.parts[0].calculationLayout,
        "vertical"
      );
      assert.equal(
        withSolution.analysis,
        "先确定除数，再完成竖式计算。"
      );
      assert.deepEqual(withSolution.methodSteps, [
        "写出被除数与除数",
        "逐位计算并对齐",
        "写出最终答案"
      ]);
      assert.equal(
        withSolution.correctAnswer,
        question.question.includes("324") ? "54" : "1000"
      );
      assert.equal(question.attachments.length, 0);
      assert.deepEqual(
        new Set(withSolution.ocrEvidence.map((item) => item.kind)),
        new Set(["question", "answer"])
      );
      assert.ok(
        withSolution.ocrEvidence.every(
          (item) => item.assetRole === "ocr_evidence"
        )
      );
    }
  } finally {
    repository.close();
    removeTemporaryDirectory(directory);
  }
});
