import assert from "node:assert/strict";
import test from "node:test";
import {
  addMathMistake,
  addQuestionAttachment,
  createLearningCoreFixture,
  makeTinyPng
} from "./helpers/learning-core-fixture.js";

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
    assert.equal(task.presentation.assets[0].altText, "原题图片 1");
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
