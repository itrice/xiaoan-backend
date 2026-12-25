import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LearningRepository,
  runWithTenantContext
} from "../src/database.js";
import { AttachmentStore } from "../src/attachments.js";
import { createTenantContext } from "../src/security/tenant-context.js";
import {
  clearAttachmentCrop,
  saveAttachmentCrop
} from "../src/attachment-crop.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2fXkAAAAASUVORK5CYII=",
  "base64"
);

function withTemporaryDirectory(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-question-image-assets-")
  );
  try {
    return callback(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function createFixture(directory) {
  const databasePath = path.join(directory, "learning.sqlite");
  const repository = new LearningRepository(databasePath);
  const store = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  return { repository, store };
}

function saveAttachment(
  repository,
  store,
  name,
  { assetRole = "content", kind = "question" } = {}
) {
  const saved = store.save(PNG, {
    declaredMime: "image/png",
    originalName: name,
    kind
  });
  const attachment = repository.insertAttachment({
    ...saved,
    assetRole
  });
  return { ...attachment, storageKey: saved.storageKey };
}

function assertError(run, code, status = 400) {
  assert.throws(
    run,
    (error) => error.code === code && error.status === status
  );
}

test("正式题图与 OCR 来源证据分离，替换普通附件不会删除证据", () => {
  withTemporaryDirectory((directory) => {
    const { repository, store } = createFixture(directory);
    try {
      const content = saveAttachment(repository, store, "diagram.png");
      const replacement = saveAttachment(repository, store, "replacement.png");
      const evidence = saveAttachment(repository, store, "scan-1.png", {
        assetRole: "ocr_evidence"
      });
      const unboundEvidence = saveAttachment(
        repository,
        store,
        "scan-unbound.png",
        { assetRole: "ocr_evidence" }
      );
      const mistake = repository.createMistake({
        subject: "math",
        question: "求下图阴影部分的面积。",
        correctAnswer: "8",
        knowledgePoint: "组合图形面积",
        errorType: "不会做",
        attachmentIds: [content.id]
      });
      repository.bindEvidenceAttachments(mistake.id, [evidence.id]);

      const current = repository.getMistake(mistake.id);
      assert.equal(current.attachments.length, 1);
      assert.equal(current.attachments[0].id, content.id);
      assert.equal(current.attachments[0].assetRole, "content");

      const detail = repository.getQuestion(mistake.id);
      assert.equal(detail.attachments.length, 1);
      assert.equal(detail.ocrEvidence.length, 1);
      assert.equal(detail.ocrEvidence[0].id, evidence.id);
      assert.equal(detail.ocrEvidence[0].assetRole, "ocr_evidence");
      assert.equal("storageKey" in detail.ocrEvidence[0], false);
      assert.equal("originalName" in detail.ocrEvidence[0], false);
      assert.equal(
        detail.imageDerivations.every(
          (item) =>
            item.attachmentId === content.id &&
            !Object.hasOwn(item, "storageKey")
        ),
        true
      );

      assertError(
        () => repository.replaceMistakeAttachments(mistake.id, [evidence.id]),
        "ATTACHMENT_NOT_CONTENT"
      );
      assertError(
        () =>
          repository.createQuestionScanTask({
            subject: "math",
            attachmentIds: [unboundEvidence.id]
          }),
        "SCAN_IMAGE_NOT_CONTENT"
      );
      const filesBeforeCrop = fs.readdirSync(store.directory).sort();
      assertError(
        () =>
          saveAttachmentCrop({
            repository,
            attachmentStore: store,
            attachmentId: evidence.id,
            buffer: PNG,
            declaredMime: "image/png",
            crop: {
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              rotation: 0,
              sourceWidth: 1,
              sourceHeight: 1
            }
          }),
        "ATTACHMENT_NOT_CONTENT",
        409
      );
      assertError(
        () =>
          clearAttachmentCrop({
            repository,
            attachmentStore: store,
            attachmentId: evidence.id
          }),
        "ATTACHMENT_NOT_CONTENT",
        409
      );
      assert.deepEqual(fs.readdirSync(store.directory).sort(), filesBeforeCrop);

      const replaced = repository.replaceMistakeAttachments(mistake.id, [
        replacement.id
      ]);
      assert.equal(replaced.changed, true);
      assert.equal(repository.getMistake(mistake.id).attachments[0].id, replacement.id);
      assert.equal(
        repository.getQuestion(mistake.id).ocrEvidence[0].id,
        evidence.id
      );

      assert.equal(repository.deleteMistake(mistake.id), true);
      assert.equal(repository.getAttachment(evidence.id), null);
      assert.equal(
        fs.existsSync(path.join(store.directory, evidence.storageKey)),
        false
      );
    } finally {
      repository.close();
    }
  });
});

test("普通题面结构不会把 OCR 证据当作题图单元或选项图", () => {
  withTemporaryDirectory((directory) => {
    const { repository, store } = createFixture(directory);
    try {
      const content = saveAttachment(repository, store, "diagram.png");
      const evidence = saveAttachment(repository, store, "scan-1.png", {
        assetRole: "ocr_evidence"
      });
      const mistake = repository.createMistake({
        subject: "math",
        question: "求阴影面积。",
        correctAnswer: "12",
        knowledgePoint: "组合图形面积",
        errorType: "不会做",
        attachmentIds: [content.id]
      });
      repository.bindEvidenceAttachments(mistake.id, [evidence.id]);
      repository.db
        .prepare(
          `INSERT INTO question_content_units (
             question_id, position, unit_type, text_content, attachment_id,
             region_json, source, created_at, updated_at
           ) VALUES (?, 99, 'image', '', ?, '{}', 'legacy', ?, ?)`
        )
        .run(
          mistake.id,
          evidence.id,
          "2026-12-25T00:00:00.000Z",
          "2026-12-25T00:00:00.000Z"
        );
      repository.db
        .prepare(
          `INSERT INTO question_options (
             question_id, part_id, position, label, text_content,
             image_attachment_id, is_correct, created_at
           ) VALUES (?, NULL, 99, 'D', '', ?, 0, ?)`
        )
        .run(mistake.id, evidence.id, "2026-12-25T00:00:00.000Z");

      const question = repository.getQuestion(mistake.id);
      assert.equal(
        question.contentUnits.some((unit) => unit.attachmentId === evidence.id),
        false
      );
      assert.equal(
        question.options.find((option) => option.position === 99)
          .imageAttachmentId,
        null
      );
    } finally {
      repository.close();
    }
  });
});

test("删除家庭数据会同时清理正式题图和 OCR 来源证据文件", () => {
  withTemporaryDirectory((directory) => {
    const { repository, store } = createFixture(directory);
    try {
      const content = saveAttachment(repository, store, "diagram.png");
      const evidence = saveAttachment(repository, store, "scan-1.png", {
        assetRole: "ocr_evidence"
      });
      const mistake = repository.createMistake({
        subject: "math",
        question: "求下图面积。",
        correctAnswer: "6",
        knowledgePoint: "组合图形面积",
        errorType: "不会做",
        attachmentIds: [content.id]
      });
      repository.bindEvidenceAttachments(mistake.id, [evidence.id]);
      const familyId = Number(
        repository.db.prepare("SELECT family_id FROM students WHERE id = ?")
          .get(
            repository.db.prepare("SELECT student_id FROM mistakes WHERE id = ?")
              .get(mistake.id).student_id
          ).family_id
      );

      repository.deleteFamilyLearningData(familyId);

      assert.equal(
        repository.db.prepare("SELECT COUNT(*) AS count FROM attachments").get()
          .count,
        0
      );
      assert.equal(
        fs.existsSync(path.join(store.directory, content.storageKey)),
        false
      );
      assert.equal(
        fs.existsSync(path.join(store.directory, evidence.storageKey)),
        false
      );
    } finally {
      repository.close();
    }
  });
});

test("OCR 来源证据不能借当前租户跨家庭绑定到其他孩子的题目", () => {
  withTemporaryDirectory((directory) => {
    const { repository, store } = createFixture(directory);
    try {
      const content = saveAttachment(repository, store, "diagram.png");
      const evidence = saveAttachment(repository, store, "scan-1.png", {
        assetRole: "ocr_evidence"
      });
      const mistake = repository.createMistake({
        subject: "math",
        question: "求下图面积。",
        correctAnswer: "9",
        knowledgePoint: "组合图形面积",
        errorType: "不会做",
        attachmentIds: [content.id]
      });
      const otherFamily = repository.createFamily({ name: "其他家庭" });
      repository.createFamilyStudent({
        familyId: otherFamily.id,
        name: "其他孩子",
        grade: 5
      });

      assertError(
        () =>
          runWithTenantContext(
            createTenantContext({
              familyId: otherFamily.id,
              userId: 1,
              role: "owner",
              source: "parent_session"
            }),
            () =>
              repository.bindEvidenceAttachments(mistake.id, [evidence.id])
          ),
        "INVALID_OCR_EVIDENCE_ATTACHMENT"
      );
      assert.equal(
        repository.db
          .prepare("SELECT mistake_id FROM attachments WHERE id = ?")
          .get(evidence.id).mistake_id,
        null
      );
    } finally {
      repository.close();
    }
  });
});
