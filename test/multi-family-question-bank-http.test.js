import test from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, jsonBody } from "./helpers/http-fixture.js";

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

async function registerFamily(baseUrl, inviteCode, suffix) {
  const response = await postJson(`${baseUrl}/api/auth/register`, {
    inviteCode,
    familyName: `题库家庭 ${suffix}`,
    loginName: `question-bank-parent-${suffix}`,
    password: "question-bank-pass",
    childName: `题库孩子 ${suffix}`,
    childGrade: 5
  });
  assert.equal(response.status, 201);
  return jsonBody(response);
}

test("公共题由管理员发布，家庭可读，版本更新不改变历史版本号", async () => {
  const server = await startServer({
    prefix: "math-coach-question-bank-http-",
    env: {
      PLATFORM_ADMIN_LOGIN: "platform-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  try {
    const adminLogin = await postJson(`${baseUrl}/api/admin/login`, {
      loginName: "platform-admin",
      password: "admin-pass-123"
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = (await jsonBody(adminLogin)).token;

    const unsourced = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        content: {
          question: "缺少来源的公共题",
          correctAnswer: "1",
          analysis: "暂未填写来源与版权"
        }
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(unsourced.status, 201);
    const unsourcedQuestion = await jsonBody(unsourced);
    assert.equal(unsourcedQuestion.status, "draft");
    const publishUnsourced = await postJson(
      `${baseUrl}/api/admin/question-bank/${unsourcedQuestion.id}/publish`,
      {},
      { "x-platform-session": adminToken }
    );
    assert.equal(publishUnsourced.status, 400);
    assert.equal((await jsonBody(publishUnsourced)).code, "PUBLIC_QUESTION_SOURCE_REQUIRED");

    const noCopyright = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        content: {
          question: "缺少版权说明的公共题",
          correctAnswer: "2",
          source: "平台自有题库"
        }
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(noCopyright.status, 201);
    const noCopyrightQuestion = await jsonBody(noCopyright);
    const publishNoCopyright = await postJson(
      `${baseUrl}/api/admin/question-bank/${noCopyrightQuestion.id}/publish`,
      {},
      { "x-platform-session": adminToken }
    );
    assert.equal(publishNoCopyright.status, 400);
    assert.equal(
      (await jsonBody(publishNoCopyright)).code,
      "PUBLIC_QUESTION_COPYRIGHT_REQUIRED"
    );

    const invite = await postJson(
      `${baseUrl}/api/admin/invite-codes`,
      { maxUses: 2, ttlDays: 3 },
      { "x-platform-session": adminToken }
    );
    const inviteCode = (await jsonBody(invite)).code;
    const familyA = await registerFamily(baseUrl, inviteCode, "a");
    const familyB = await registerFamily(baseUrl, inviteCode, "b");

    const familyMistake = await postJson(
      `${baseUrl}/api/mistakes`,
      {
        subject: "math",
        question: "家庭 A 的私有题：12 + 8 等于多少？",
        studentAnswer: "18",
        correctAnswer: "20",
        analysis: "12 + 8 = 20。"
      },
      { "x-family-session": familyA.token }
    );
    assert.equal(familyMistake.status, 201);

    const familyListA = await fetch(`${baseUrl}/api/question-bank?scope=family`, {
      headers: { "x-family-session": familyA.token }
    });
    assert.equal(familyListA.status, 200);
    const familyQuestionsA = await jsonBody(familyListA);
    assert.equal(familyQuestionsA.length, 1);
    assert.equal(familyQuestionsA[0].scope, "family");
    const familyQuestionId = familyQuestionsA[0].id;

    const familyListB = await fetch(`${baseUrl}/api/question-bank?scope=family`, {
      headers: { "x-family-session": familyB.token }
    });
    assert.equal(familyListB.status, 200);
    assert.deepEqual(await jsonBody(familyListB), []);

    const familyDetailA = await fetch(
      `${baseUrl}/api/question-bank/${familyQuestionId}`,
      { headers: { "x-family-session": familyA.token } }
    );
    assert.equal(familyDetailA.status, 200);
    const familyDetailB = await fetch(
      `${baseUrl}/api/question-bank/${familyQuestionId}`,
      { headers: { "x-family-session": familyB.token } }
    );
    assert.equal(familyDetailB.status, 404);

    const createQuestion = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        grade: 5,
        content: {
          question: "公共题：一个长方形长 5 厘米、宽 3 厘米，面积是多少？",
          correctAnswer: "15平方厘米",
          analysis: "长方形面积 = 长 × 宽。",
          source: "平台自有题库",
          copyright: "平台自有版权，仅限站内使用"
        },
        contentTags: ["几何", "面积"]
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(createQuestion.status, 201);
    const question = await jsonBody(createQuestion);
    assert.equal(question.scope, "public");
    assert.equal(question.ownerFamilyId, null);
    assert.equal(question.status, "draft");
    assert.equal(question.currentVersion.versionNo, 1);

    const draftListA = await fetch(`${baseUrl}/api/question-bank?subject=math`, {
      headers: { "x-family-session": familyA.token }
    });
    assert.ok(!(await jsonBody(draftListA)).some((item) => item.id === question.id));

    const publish = await postJson(
      `${baseUrl}/api/admin/question-bank/${question.id}/publish`,
      {},
      { "x-platform-session": adminToken }
    );
    assert.equal(publish.status, 200);
    assert.equal((await jsonBody(publish)).status, "published");

    for (const family of [familyA, familyB]) {
      const list = await fetch(`${baseUrl}/api/question-bank?subject=math`, {
        headers: { "x-family-session": family.token }
      });
      assert.equal(list.status, 200);
      const items = await jsonBody(list);
      assert.ok(items.some((item) => item.id === question.id));
    }

    const detailA = await fetch(
      `${baseUrl}/api/question-bank/${question.id}`,
      { headers: { "x-family-session": familyA.token } }
    );
    assert.equal(detailA.status, 200);
    const detail = await jsonBody(detailA);
    assert.equal(detail.currentVersion.content.correctAnswer, "15平方厘米");

    const withoutAdmin = await postJson(`${baseUrl}/api/admin/question-bank`, {
      subject: "math",
      content: { question: "越权创建公共题" }
    });
    assert.equal(withoutAdmin.status, 401);

    const familyWrite = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        content: { question: "家庭越权创建公共题" }
      },
      { "x-family-session": familyA.token }
    );
    assert.equal(familyWrite.status, 401);

    const newVersion = await postJson(
      `${baseUrl}/api/admin/question-bank/${question.id}/versions`,
      {
        content: {
          question: "公共题修订：长 6 厘米、宽 3 厘米。",
          correctAnswer: "18平方厘米",
          source: "平台自有题库",
          copyright: "平台自有版权，仅限站内使用"
        },
        status: "published"
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(newVersion.status, 201);
    const updated = await jsonBody(newVersion);
    assert.equal(updated.currentVersion.versionNo, 2);

    const oldVersion = await fetch(`${baseUrl}/api/question-bank/${question.id}`, {
      headers: { "x-family-session": familyA.token }
    });
    const oldVersionBody = await jsonBody(oldVersion);
    assert.equal(oldVersionBody.currentVersion.versionNo, 2);
    const versions = await (async () => {
      const db = new (await import("node:sqlite")).DatabaseSync(
        server.databasePath,
        { readOnly: true }
      );
      try {
        return db
          .prepare(
            "SELECT version_no, content_json FROM question_versions WHERE question_id = ? ORDER BY version_no"
          )
          .all(question.id);
      } finally {
        db.close();
      }
    })();
    assert.deepEqual(
      versions.map((item) => item.version_no),
      [1, 2]
    );
    assert.match(versions[0].content_json, /15平方厘米/);
  } finally {
    await stopServer(server.child);
  }
});
