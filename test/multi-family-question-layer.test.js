import test from "node:test";
import assert from "node:assert/strict";
import { LearningRepository, runWithTenantContext } from "../src/database.js";
import { createTenantContext } from "../src/security/tenant-context.js";

function contextFor(familyId, userId = 1) {
  return createTenantContext({
    familyId,
    userId,
    role: "owner",
    source: "parent_session"
  });
}

function createMistake(repository, overrides = {}) {
  return repository.createMistake({
    question: "一件商品原价 240 元，先涨价 20%，现在的价格是多少元？",
    studentAnswer: "240元",
    correctAnswer: "288元",
    analysis: "先求涨价部分，再加回原价。",
    knowledgePoint: "百分数",
    errorType: "单位“1”找错",
    ...overrides
  });
}

test("新错题与旧错题都生成题目主记录、不可变版本和孩子学习条目", () => {
  const repository = new LearningRepository();
  const mistake = createMistake(repository);

  const linked = repository.db
    .prepare(
      "SELECT question_id, question_version_id FROM mistakes WHERE id = ?"
    )
    .get(mistake.id);
  assert.ok(linked.question_id);
  assert.ok(linked.question_version_id);

  const question = repository.getQuestionBankQuestion(linked.question_id, {
    includeContent: true
  });
  assert.equal(question.scope, "family");
  assert.equal(question.subject, "math");
  assert.equal(question.status, "published");
  assert.equal(question.currentVersion.versionNo, 1);
  assert.equal(
    question.currentVersion.content.question,
    mistake.question
  );

  const items = repository.listStudentQuestionItems();
  assert.equal(items.length, 1);
  assert.equal(items[0].questionId, linked.question_id);
  assert.equal(items[0].questionVersionId, linked.question_version_id);

  assert.throws(
    () =>
      repository.db
        .prepare("UPDATE question_versions SET content_json = '{}' WHERE id = ?")
        .run(linked.question_version_id),
    /题目版本不可修改/
  );

  const updated = repository.addQuestionBankVersion(linked.question_id, {
    content: { ...question.currentVersion.content, analysis: "新解析" },
    publishedByType: "parent"
  });
  assert.equal(updated.currentVersion.versionNo, 2);
  const stillOld = repository.db
    .prepare(
      "SELECT question_version_id FROM mistakes WHERE id = ?"
    )
    .get(mistake.id);
  assert.equal(stillOld.question_version_id, linked.question_version_id);

  repository.close();
});

test("公共题所有家庭可读，家庭题跨家庭不可见也不可写", () => {
  const repository = new LearningRepository();
  const familyA = repository.createFamily({ name: "家庭 A" });
  const familyB = repository.createFamily({ name: "家庭 B" });
  const studentA = repository.createFamilyStudent({
    familyId: familyA.id,
    name: "孩子 A",
    grade: 5
  });
  const studentB = repository.createFamilyStudent({
    familyId: familyB.id,
    name: "孩子 B",
    grade: 6
  });
  const contextA = contextFor(familyA.id);
  const contextB = contextFor(familyB.id);

  const publicQuestion = repository.createQuestionBankQuestion({
    scope: "public",
    subject: "math",
    grade: 5,
    content: {
      question: "公共题：1 + 1 等于多少？",
      correctAnswer: "2",
      source: "平台题库",
      copyright: "平台自有版权"
    },
    createdByType: "admin"
  });
  assert.equal(publicQuestion.ownerFamilyId, null);
  assert.equal(publicQuestion.status, "draft");
  assert.throws(
    () =>
      repository.createQuestionBankQuestion({
        scope: "public",
        subject: "math",
        content: {
          question: "公共题不能创建即发布",
          source: "平台题库",
          copyright: "平台自有版权"
        },
        status: "published",
        createdByType: "admin"
      }),
    (error) => error.code === "PUBLIC_QUESTION_REVIEW_REQUIRED"
  );
  const publishedQuestion = repository.publishQuestionBankQuestion(
    publicQuestion.id,
    { publishedByType: "admin" }
  );
  assert.equal(publishedQuestion.status, "published");

  const familyQuestion = runWithTenantContext(contextA, () =>
    repository.createQuestionBankQuestion({
      scope: "family",
      subject: "math",
      grade: 5,
      content: { question: "家庭 A 的私有题", correctAnswer: "A" },
      createdByType: "parent",
      createdById: 1
    })
  );
  assert.equal(familyQuestion.ownerFamilyId, familyA.id);

  const listA = runWithTenantContext(contextA, () =>
    repository.listQuestionBankQuestions()
  );
  assert.deepEqual(
    listA.map((item) => item.id).sort((left, right) => left - right),
    [publicQuestion.id, familyQuestion.id].sort((left, right) => left - right)
  );

  const listB = runWithTenantContext(contextB, () =>
    repository.listQuestionBankQuestions()
  );
  assert.deepEqual(
    listB.map((item) => item.id),
    [publicQuestion.id]
  );
  assert.equal(
    runWithTenantContext(contextB, () =>
      repository.getQuestionBankQuestion(familyQuestion.id)
    ),
    null
  );
  assert.ok(
    runWithTenantContext(contextB, () =>
      repository.getQuestionBankQuestion(publicQuestion.id)
    )
  );

  assert.throws(
    () =>
      runWithTenantContext(contextB, () =>
        repository.addQuestionBankVersion(familyQuestion.id, {
          content: { question: "越权修改" },
          publishedByType: "parent"
        })
      ),
    /无权访问/
  );
  assert.throws(
    () =>
      runWithTenantContext(contextB, () =>
        repository.addStudentQuestionItem({
          studentId: studentB.id,
          questionId: familyQuestion.id
        })
      ),
    /无权访问/
  );

  const publicItemB = runWithTenantContext(contextB, () =>
    repository.addStudentQuestionItem({
      studentId: studentB.id,
      questionId: publicQuestion.id
    })
  );
  assert.ok(publicItemB);
  assert.equal(
    runWithTenantContext(contextB, () =>
      repository.listStudentQuestionItems(studentB.id)
    ).length,
    1
  );
  assert.equal(
    runWithTenantContext(contextA, () =>
      repository.listStudentQuestionItems(studentA.id)
    ).length,
    0
  );

  const copied = runWithTenantContext(contextA, () =>
    repository.copyPublicQuestionToFamily(publicQuestion.id)
  );
  assert.equal(copied.scope, "family");
  assert.equal(copied.ownerFamilyId, familyA.id);
  assert.equal(copied.originQuestionId, publicQuestion.id);
  assert.equal(copied.originVersionId, publishedQuestion.currentVersionId);
  assert.equal(
    runWithTenantContext(contextB, () =>
      repository.getQuestionBankQuestion(copied.id)
    ),
    null
  );

  assert.throws(
    () =>
      runWithTenantContext(contextA, () =>
        repository.createQuestionBankQuestion({
          scope: "public",
          subject: "math",
          content: { question: "家庭不能写公共题" },
          createdByType: "parent"
        })
      ),
    /只有平台管理员/
  );

  repository.close();
});
