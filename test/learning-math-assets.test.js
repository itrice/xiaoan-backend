import assert from "node:assert/strict";
import test from "node:test";
import {
  addMathMistake,
  addQuestionAttachment,
  createLearningCoreFixture,
  makeTinyPng
} from "./helpers/learning-core-fixture.js";
import { safeMathQuestionBody } from "../src/learning/pages.js";
import { saveAttachmentCrop } from "../src/attachment-crop.js";

function addMathParts(fixture, mistakeId, layouts = {}) {
  const insert = fixture.repository.db.prepare(
    `INSERT INTO mistake_parts (
      mistake_id, part_no, label, prompt, student_answer, answer_type,
      comparison_rule, knowledge_point, hint, explanation, calculation_layout,
      active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'auto', 'auto', ?, ?, ?, ?, 1, ?, ?)`
  );
  insert.run(
    mistakeId,
    2,
    "（2）",
    "5/6 - 1/6 等于多少？",
    "不得展示的学生答案 2",
    "分数减法",
    "内部提示 2",
    "内部解析 2",
    layouts[2] || null,
    "2026-12-01T00:00:00.000Z",
    "2026-12-01T00:00:00.000Z"
  );
  insert.run(
    mistakeId,
    1,
    "（1）",
    "1/4 + 2/4 等于多少？",
    "不得展示的学生答案 1",
    "分数加法",
    "内部提示 1",
    "内部解析 1",
    layouts[1] || null,
    "2026-12-01T00:00:00.000Z",
    "2026-12-01T00:00:00.000Z"
  );
}

test("数学图片题向当前学习任务返回不透明附件引用并只读取该任务快照图片", () => {
  const fixture = createLearningCoreFixture();
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "1. 计算下面各题。",
      correctAnswer: "按题目图片中的算式依次计算",
      knowledgePoint: "分数四则运算"
    });
    const image = makeTinyPng(320, 180);
    const { attachment } = addQuestionAttachment(
      fixture,
      mistakeId,
      image,
      "question"
    );
    addQuestionAttachment(fixture, mistakeId, makeTinyPng(160, 90), "answer");

    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    const task = created.task;
    assert.equal(task.presentation.question, "1. 计算下面各题。");
    assert.equal(task.presentation.assets.length, 1);
    assert.equal(task.presentation.assets[0].mimeType, "image/png");
    assert.equal(task.presentation.assets[0].altText, "完整原题图片 1");
    const serialized = JSON.stringify(created);
    assert.equal(serialized.includes(`"id":${attachment.id}`), false);
    assert.doesNotMatch(serialized, /storageKey|storage_key|\/api\/attachments/);

    const assetRef = task.presentation.assets[0].assetRef;
    const asset = fixture.service.getTaskAsset(
      fixture.context,
      created.session.id,
      task.id,
      assetRef
    );
    assert.equal(asset.mimeType, "image/png");
    assert.deepEqual(asset.bytes, image);

    const otherFamily = fixture.repository.createFamily({
      name: "图片隔离家庭"
    });
    const otherStudent = fixture.repository.createFamilyStudent({
      familyId: otherFamily.id,
      name: "另一个孩子",
      grade: 6
    });
    const otherContext = {
      ...fixture.context,
      familyId: otherFamily.id,
      studentId: otherStudent.id
    };
    assert.throws(
      () =>
        fixture.service.getTaskAsset(
          otherContext,
          created.session.id,
          task.id,
          assetRef
        ),
      (error) =>
        error.status === 404 &&
        error.code === "LEARNING_SESSION_NOT_FOUND"
    );
    assert.throws(
      () =>
        fixture.service.getTaskAsset(
          fixture.context,
          created.session.id,
          "task_not_this_session",
          assetRef
        ),
      (error) =>
        error.status === 404 && error.code === "LEARNING_ASSET_NOT_FOUND"
    );
  } finally {
    fixture.close();
  }
});

test("数学任务快照始终保留完整原图，不能用派生裁剪图替代", () => {
  const fixture = createLearningCoreFixture();
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "1. 计算下面各题。",
      correctAnswer: "按完整原图中的算式依次计算",
      knowledgePoint: "分数四则运算"
    });
    const originalBytes = makeTinyPng(320, 180);
    const cropBytes = makeTinyPng(120, 80);
    const { attachment, saved } = addQuestionAttachment(
      fixture,
      mistakeId,
      originalBytes,
      "question"
    );
    saveAttachmentCrop({
      repository: fixture.repository,
      attachmentStore: fixture.attachmentStore,
      attachmentId: attachment.id,
      buffer: cropBytes,
      declaredMime: "image/png",
      crop: {
        x: 20,
        y: 20,
        width: 120,
        height: 80,
        rotation: 0,
        sourceWidth: 320,
        sourceHeight: 180
      }
    });
    const storedAttachment = fixture.repository.getAttachment(attachment.id);
    assert.equal(storedAttachment.hasCrop, true);
    assert.match(storedAttachment.displayUrl, /variant=crop/);

    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    assert.equal(created.task.presentation.assets.length, 1);
    assert.equal(
      created.task.presentation.assets[0].altText,
      "完整原题图片 1"
    );

    const snapshotAsset = fixture.repository.db
      .prepare(
        `SELECT *
         FROM learning_snapshot_assets
         WHERE snapshot_task_id = ?`
      )
      .get(created.task.id);
    assert.equal(snapshotAsset.storage_key, saved.storageKey);

    const asset = fixture.service.getTaskAsset(
      fixture.context,
      created.session.id,
      created.task.id,
      created.task.presentation.assets[0].assetRef
    );
    assert.deepEqual(asset.bytes, originalBytes);
    assert.notDeepEqual(asset.bytes, cropBytes);

    const legacyCrop = fixture.repository.db
      .prepare(
        `SELECT storage_key, mime_type
         FROM attachment_crops
         WHERE attachment_id = ?`
      )
      .get(attachment.id);
    fixture.repository.db
      .prepare(
        `DELETE FROM learning_snapshot_assets
         WHERE asset_ref = ?`
      )
      .run(snapshotAsset.asset_ref);
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_snapshot_assets (
          asset_ref, family_id, student_id, snapshot_task_id, storage_key,
          mime_type, alt_text, sort_order, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snapshotAsset.asset_ref,
        snapshotAsset.family_id,
        snapshotAsset.student_id,
        snapshotAsset.snapshot_task_id,
        legacyCrop.storage_key,
        legacyCrop.mime_type,
        snapshotAsset.alt_text,
        snapshotAsset.sort_order,
        snapshotAsset.created_at
      );
    const compatibleActiveAsset = fixture.service.getTaskAsset(
      fixture.context,
      created.session.id,
      created.task.id,
      created.task.presentation.assets[0].assetRef
    );
    assert.deepEqual(compatibleActiveAsset.bytes, originalBytes);

    fixture.repository.db
      .prepare("UPDATE learning_tasks SET status = 'completed' WHERE id = ?")
      .run(created.task.id);
    const frozenCompletedAsset = fixture.service.getTaskAsset(
      fixture.context,
      created.session.id,
      created.task.id,
      created.task.presentation.assets[0].assetRef
    );
    assert.deepEqual(frozenCompletedAsset.bytes, cropBytes);
  } finally {
    fixture.close();
  }
});

test("数学任务快照冻结有序小问且后续题库编辑不改当前任务", () => {
  const fixture = createLearningCoreFixture();
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "1. 计算下面各题。",
      correctAnswer: "（1）3/4；（2）2/3",
      knowledgePoint: "分数四则运算"
    });
    addMathParts(fixture, mistakeId);

    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    const originalParts = [
      {
        partNo: 1,
        label: "（1）",
        prompt: "1/4 + 2/4 等于多少？",
        calculationLayout: null
      },
      {
        partNo: 2,
        label: "（2）",
        prompt: "5/6 - 1/6 等于多少？",
        calculationLayout: null
      }
    ];
    assert.equal(created.task.presentation.question, "1. 计算下面各题。");
    assert.deepEqual(created.task.presentation.parts, originalParts);
    assert.equal(
      JSON.stringify(created).includes("不得展示的学生答案"),
      false
    );
    assert.equal(JSON.stringify(created).includes("内部解析"), false);
    assert.equal(
      safeMathQuestionBody(created.task.presentation),
      [
        "1. 计算下面各题。",
        "（1） 1/4 + 2/4 等于多少？",
        "（2） 5/6 - 1/6 等于多少？"
      ].join("\n\n")
    );

    const snapshotRow = fixture.repository.db
      .prepare(
        `SELECT snapshot_json
         FROM learning_task_snapshots
         WHERE task_id = ?`
      )
      .get(created.task.id);
    const snapshot = JSON.parse(snapshotRow.snapshot_json);
    assert.equal(snapshot.schemaVersion, 2);
    assert.deepEqual(snapshot.parts, originalParts);
    assert.deepEqual(snapshot.blocks, [
      { type: "text", text: "1. 计算下面各题。" },
      { type: "text", text: "（1） 1/4 + 2/4 等于多少？" },
      { type: "text", text: "（2） 5/6 - 1/6 等于多少？" }
    ]);

    fixture.repository.db
      .prepare(
        "UPDATE mistakes SET question = ?, correct_answer = ? WHERE id = ?"
      )
      .run("被修改后的题干", "被修改后的答案", mistakeId);
    fixture.repository.db
      .prepare(
        `UPDATE mistake_parts
         SET label = ?, prompt = ?, student_answer = ?
         WHERE mistake_id = ? AND part_no = 1 AND active = 1`
      )
      .run("（新）", "被修改后的小问", "新学生答案", mistakeId);

    const restored = fixture.service.getSession(
      fixture.context,
      created.session.id
    );
    assert.equal(restored.task.presentation.question, "1. 计算下面各题。");
    assert.deepEqual(restored.task.presentation.parts, originalParts);
  } finally {
    fixture.close();
  }
});

test("同一计算题按小问冻结横式与竖式并保留原始题图边界", () => {
  const fixture = createLearningCoreFixture();
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "1. 计算下面各题。",
      correctAnswer: "（1）484；（2）84",
      knowledgePoint: "整数乘除法",
      questionType: "calculation",
      calculationLayout: "horizontal"
    });
    addMathParts(fixture, mistakeId, {
      1: "horizontal",
      2: "vertical"
    });
    fixture.repository.db
      .prepare(
        `UPDATE mistake_parts
         SET label = ?, prompt = ?
         WHERE mistake_id = ? AND part_no = ?`
      )
      .run("（1）", "356 + 128", mistakeId, 1);
    fixture.repository.db
      .prepare(
        `UPDATE mistake_parts
         SET label = ?, prompt = ?
         WHERE mistake_id = ? AND part_no = ?`
      )
      .run("（2）", "504 ÷ 6", mistakeId, 2);

    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    const expectedParts = [
      {
        partNo: 1,
        label: "（1）",
        prompt: "356 + 128",
        calculationLayout: "horizontal"
      },
      {
        partNo: 2,
        label: "（2）",
        prompt: "504 ÷ 6",
        calculationLayout: "vertical"
      }
    ];
    assert.deepEqual(created.task.presentation.parts, expectedParts);
    assert.equal(
      safeMathQuestionBody(created.task.presentation),
      [
        "1. 计算下面各题。",
        "（1） 【横式】 356 + 128",
        "（2） 【竖式】 504 ÷ 6"
      ].join("\n\n")
    );
    const serialized = JSON.stringify(created);
    assert.equal(serialized.includes("不得展示的学生答案"), false);
    assert.equal(serialized.includes("内部提示"), false);
    assert.equal(serialized.includes("内部解析"), false);

    const snapshot = JSON.parse(
      fixture.repository.db
        .prepare(
          `SELECT snapshot_json FROM learning_task_snapshots WHERE task_id = ?`
        )
        .get(created.task.id).snapshot_json
    );
    assert.equal(snapshot.schemaVersion, 2);
    assert.equal(snapshot.calculationLayout, "horizontal");
    assert.deepEqual(snapshot.parts, expectedParts);
    assert.deepEqual(snapshot.blocks, [
      { type: "text", text: "1. 计算下面各题。" },
      { type: "text", text: "（1） 【横式】 356 + 128" },
      { type: "text", text: "（2） 【竖式】 504 ÷ 6" }
    ]);

    fixture.repository.db
      .prepare(
        `UPDATE mistake_parts
         SET prompt = ?, calculation_layout = 'stepwise'
         WHERE mistake_id = ? AND part_no = 1`
      )
      .run("被修改后的横式题", mistakeId);
    fixture.repository.db
      .prepare("UPDATE mistakes SET calculation_layout = NULL WHERE id = ?")
      .run(mistakeId);

    const restored = fixture.service.getSession(
      fixture.context,
      created.session.id
    );
    assert.deepEqual(restored.task.presentation.parts, expectedParts);
    assert.equal(
      safeMathQuestionBody(restored.task.presentation),
      [
        "1. 计算下面各题。",
        "（1） 【横式】 356 + 128",
        "（2） 【竖式】 504 ÷ 6"
      ].join("\n\n")
    );
  } finally {
    fixture.close();
  }
});

test("旧版占位快照缺少小问字段时仅为当前任务做兼容展示且不改写快照", () => {
  const fixture = createLearningCoreFixture();
  try {
    const mistakeId = addMathMistake(fixture, {
      question: "1. 计算下面各题。",
      knowledgePoint: "分数四则运算",
      questionType: "calculation",
      calculationLayout: "vertical"
    });
    addMathParts(fixture, mistakeId);
    const created = fixture.service.createSession(fixture.context, {
      kind: "math",
      subject: "math"
    });
    const legacySnapshot = {
      schemaVersion: 1,
      type: "math",
      blocks: [{ type: "text", text: "1. 计算下面各题。" }],
      knowledgePoint: "分数四则运算",
      assets: []
    };
    fixture.repository.db
      .prepare("DELETE FROM learning_task_snapshots WHERE task_id = ?")
      .run(created.task.id);
    fixture.repository.db
      .prepare(
        `INSERT INTO learning_task_snapshots (
          task_id, family_id, student_id, session_id, subject, task_kind,
          content_type, content_id, learning_phase, knowledge_point,
          snapshot_status, snapshot_json, content_version, created_at
        ) VALUES (?, ?, ?, ?, 'math', ?, 'mistake', ?, ?, ?, 'available',
                  ?, 'm1-mistake-r1-a0', ?)`
      )
      .run(
        created.task.id,
        fixture.family.id,
        fixture.student.id,
        created.session.id,
        created.task.taskKind,
        mistakeId,
        created.task.phase,
        created.task.knowledgePoint,
        JSON.stringify(legacySnapshot),
        "2026-12-18T02:00:00.000Z"
      );

    const restored = fixture.service.getSession(
      fixture.context,
      created.session.id
    );
    assert.equal(restored.task.presentation.question, "1. 计算下面各题。");
    assert.deepEqual(restored.task.presentation.parts, [
      {
        partNo: 1,
        label: "（1）",
        prompt: "1/4 + 2/4 等于多少？",
        calculationLayout: "vertical"
      },
      {
        partNo: 2,
        label: "（2）",
        prompt: "5/6 - 1/6 等于多少？",
        calculationLayout: "vertical"
      }
    ]);
    assert.match(
      safeMathQuestionBody(restored.task.presentation),
      /（1） 【竖式】 1\/4 \+ 2\/4 等于多少？/
    );
    assert.equal(
      fixture.repository.db
        .prepare(
          `SELECT COUNT(*) AS count FROM mistake_parts
           WHERE mistake_id = ? AND calculation_layout IS NOT NULL`
        )
        .get(mistakeId).count,
      0,
      "兼容展示不得把题目级默认值写回旧小问"
    );

    const stored = JSON.parse(
      fixture.repository.db
        .prepare(
          "SELECT snapshot_json FROM learning_task_snapshots WHERE task_id = ?"
        )
        .get(created.task.id).snapshot_json
    );
    assert.equal(stored.schemaVersion, 1);
    assert.equal(Object.hasOwn(stored, "parts"), false);
    assert.deepEqual(stored.blocks, legacySnapshot.blocks);
  } finally {
    fixture.close();
  }
});
