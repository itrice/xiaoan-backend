import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LearningRepository } from "../src/database.js";
import { toDateKey } from "../src/vocab/schedule.js";
import { importVocabCatalog } from "../scripts/import-vocab-catalog.mjs";
import {
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const TODAY = toDateKey(new Date());

const MODULE_SEED = {
  meta: { reviewStatus: "unreviewed" },
  textbooks: [
    {
      textbookKey: "module-zh-5",
      subject: "chinese",
      editionKey: "module-edition-zh-5",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 5,
      semester: "upper",
      displayName: "模块语文五年级上册",
      units: [
        {
          unitNo: 1,
          title: "第一单元",
          lessons: [
            { lessonNo: 1, title: "课一" },
            { lessonNo: 2, title: "课二" }
          ],
          entries: [
            {
              term: "山",
              kind: "char",
              pinyin: "shān",
              listType: "会写",
              lessonNo: 1,
              position: 1
            },
            {
              term: "水",
              kind: "char",
              pinyin: "shuǐ",
              listType: "会认",
              lessonNo: 1,
              position: 2
            },
            {
              term: "月亮",
              kind: "word",
              pinyin: "yuè liàng",
              listType: "词语",
              lessonNo: 2,
              position: 1
            }
          ]
        }
      ]
    },
    {
      textbookKey: "module-zh-6",
      subject: "chinese",
      editionKey: "module-edition-zh-6",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 6,
      semester: "upper",
      displayName: "模块语文六年级上册",
      units: [
        {
          unitNo: 1,
          title: "第六单元",
          lessons: [
            { lessonNo: 1, title: "课甲" },
            { lessonNo: 2, title: "课乙" }
          ],
          entries: [
            {
              term: "山",
              kind: "char",
              pinyin: "shān",
              listType: "会写",
              lessonNo: 1,
              position: 1
            },
            {
              term: "石",
              kind: "char",
              pinyin: "shí",
              listType: "会写",
              lessonNo: 1,
              position: 2
            },
            {
              term: "山",
              kind: "char",
              pinyin: "shān",
              listType: "会认",
              lessonNo: 2,
              position: 2
            }
          ]
        }
      ]
    },
    {
      textbookKey: "module-en-5",
      subject: "english",
      editionKey: "module-edition-en-5",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 5,
      semester: "upper",
      displayName: "模块英语五年级上册",
      units: [
        {
          unitNo: 1,
          title: "Unit 1",
          lessons: [{ lessonNo: 1, title: "Part A" }],
          entries: [
            {
              term: "apple",
              phonetic: "ˈæpl",
              meaning: "苹果",
              listType: "单词",
              lessonNo: 1,
              position: 1
            }
          ]
        }
      ]
    },
    {
      textbookKey: "module-en-6",
      subject: "english",
      editionKey: "module-edition-en-6",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 6,
      semester: "upper",
      displayName: "模块英语六年级上册",
      units: [
        {
          unitNo: 1,
          title: "Unit 1",
          lessons: [{ lessonNo: 1, title: "Part A" }],
          entries: [
            {
              term: "banana",
              phonetic: "bəˈnɑːnə",
              meaning: "香蕉",
              listType: "单词",
              lessonNo: 1,
              position: 1
            }
          ]
        }
      ]
    }
  ]
};

function referenceIds(directory) {
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    importVocabCatalog(repository.db, MODULE_SEED);
    const one = (sql, ...params) =>
      repository.db.prepare(sql).get(...params);
    const textbookId = (key) =>
      one("SELECT id FROM textbooks WHERE textbook_key = ?", key).id;
    const lessonId = (unitId, lessonNo) =>
      one(
        "SELECT id FROM textbook_lessons WHERE unit_id = ? AND lesson_no = ?",
        unitId,
        lessonNo
      ).id;
    const zh5Id = textbookId("module-zh-5");
    const zh6Id = textbookId("module-zh-6");
    const en5Id = textbookId("module-en-5");
    const en6Id = textbookId("module-en-6");
    const zh5Unit = one(
      "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = 1",
      zh5Id
    ).id;
    const zh6Unit = one(
      "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = 1",
      zh6Id
    ).id;
    const en5Unit = one(
      "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = 1",
      en5Id
    ).id;
    const en6Unit = one(
      "SELECT id FROM textbook_units WHERE textbook_id = ? AND unit_no = 1",
      en6Id
    ).id;
    const termId = (table, column, value) =>
      one(`SELECT id FROM ${table} WHERE ${column} = ?`, value).id;
    const occurrenceId = (unitId, lessonNo, listType) =>
      one(
        `SELECT id FROM zh_occurrences
         WHERE unit_id = ? AND lesson_id = ? AND list_type = ?`,
        unitId,
        lessonId(unitId, lessonNo),
        listType
      ).id;
    return {
      zh5Id,
      zh6Id,
      en5Id,
      en6Id,
      zh5Unit,
      zh6Unit,
      en5Unit,
      en6Unit,
      zh5Lesson1: lessonId(zh5Unit, 1),
      zh6Lesson2: lessonId(zh6Unit, 2),
      en5Lesson: lessonId(en5Unit, 1),
      en6Lesson: lessonId(en6Unit, 1),
      shanTermId: termId("zh_terms", "word", "山"),
      shuiTermId: termId("zh_terms", "word", "水"),
      moonTermId: termId("zh_terms", "word", "月亮"),
      stoneTermId: termId("zh_terms", "word", "石"),
      appleTermId: termId("en_terms", "term", "apple"),
      bananaTermId: termId("en_terms", "term", "banana"),
      zh5ShanOccurrence: occurrenceId(zh5Unit, 1, "会写"),
      zh5ShuiOccurrence: occurrenceId(zh5Unit, 1, "会认"),
      zh6ShanOccurrence: occurrenceId(zh6Unit, 2, "会认"),
      zh6ShanWrittenOccurrence: occurrenceId(zh6Unit, 1, "会写"),
      appleOccurrence: one(
        "SELECT id FROM en_occurrences WHERE unit_id = ? AND term_id = ?",
        en5Unit,
        termId("en_terms", "term", "apple")
      ).id,
      bananaOccurrence: one(
        "SELECT id FROM en_occurrences WHERE unit_id = ? AND term_id = ?",
        en6Unit,
        termId("en_terms", "term", "banana")
      ).id
    };
  } finally {
    repository.close();
  }
}

async function withModuleServer(callback, { seed = true } = {}) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-vocab-modules-")
  );
  try {
    const ids = seed ? referenceIds(directory) : null;
    const server = await startServer({
      directory,
      prefix: "math-coach-vocab-modules-"
    });
    try {
      return await callback({ ...server, ids });
    } finally {
      await stopServer(server.child);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function api(server, pathname, { method = "GET", body } = {}) {
  const response = await fetch(`${server.baseUrl}${pathname}`, {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

test("教材列表返回生效值与默认回退，设置接口校验教材归属", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const chinese = await api(
      server,
      "/api/vocab/textbooks?subject=chinese"
    );
    assert.equal(chinese.status, 200);
    assert.equal(chinese.data.currentTextbookId, ids.zh5Id);
    assert.equal(chinese.data.isDefault, true);
    assert.deepEqual(
      chinese.data.textbooks.map((book) => [
        book.id,
        book.name,
        book.kind
      ]),
      [
        [ids.zh5Id, "模块语文五年级上册", "textbook"],
        [ids.zh6Id, "模块语文六年级上册", "textbook"]
      ]
    );

    const settings = await api(server, "/api/vocab/settings");
    assert.deepEqual(settings.data.textbooks, {
      chinese: null,
      english: null
    });

    const selected = await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: ids.zh6Id }
    });
    assert.equal(selected.status, 200);
    assert.equal(selected.data.textbooks.chinese, ids.zh6Id);
    assert.equal(selected.data.textbooks.english, null);

    const switched = await api(
      server,
      "/api/vocab/textbooks?subject=chinese"
    );
    assert.equal(switched.data.currentTextbookId, ids.zh6Id);
    assert.equal(switched.data.isDefault, false);

    assert.equal(
      (
        await api(server, "/api/vocab/settings", {
          method: "PUT",
          body: {}
        })
      ).status,
      400
    );
    assert.equal(
      (
        await api(server, "/api/vocab/settings", {
          method: "PUT",
          body: { chineseTextbookId: ids.en6Id }
        })
      ).status,
      400
    );
    assert.equal(
      (
        await api(server, "/api/vocab/settings", {
          method: "PUT",
          body: { chineseTextbookId: 999999 }
        })
      ).status,
      400
    );

    const db = new DatabaseSync(server.databasePath);
    let bareId;
    try {
      const now = new Date().toISOString();
      bareId = Number(
        db
          .prepare(
            `INSERT INTO textbooks
             (textbook_key, edition_key, publisher, edition, grade, semester,
              display_name, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            "module-bare-zh",
            "module-edition-bare",
            "测试出版社",
            "测试版",
            4,
            "upper",
            "无词语文教材",
            now,
            now
          ).lastInsertRowid
      );
    } finally {
      db.close();
    }
    assert.equal(
      (
        await api(server, "/api/vocab/settings", {
          method: "PUT",
          body: { chineseTextbookId: bareId }
        })
      ).status,
      400
    );

    const cleared = await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: null }
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.textbooks.chinese, null);
    const fallback = await api(
      server,
      "/api/vocab/textbooks?subject=chinese"
    );
    assert.equal(fallback.data.currentTextbookId, ids.zh5Id);
    assert.equal(fallback.data.isDefault, true);

    assert.equal(
      (await api(server, "/api/vocab/textbooks?subject=math")).status,
      400
    );
  });
});

test("英语训练计划按完成天数分配新词并将听写结果纳入间隔复习", async () => {
  await withModuleServer(async (server) => {
    const createdBook = await api(server, "/api/vocab/textbooks", {
      method: "POST",
      body: { name: "训练计划测试词书" }
    });
    assert.equal(createdBook.status, 201);
    const textbookId = createdBook.data.id;
    const imported = await api(
      server,
      `/api/vocab/textbooks/${textbookId}/import`,
      {
        method: "POST",
        body: {
          text: [
            "单词,音标,中文含义",
            ...Array.from(
              { length: 6 },
              (_, index) => `word${index + 1},/w${index + 1}/,释义${index + 1}`
            )
          ].join("\n")
        }
      }
    );
    assert.equal(imported.status, 200);
    assert.equal(imported.data.imported, 6);

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: textbookId, dailyLimit: 5 }
    });
    const unplanned = await api(
      server,
      `/api/vocab/training-plan?textbookId=${textbookId}`
    );
    assert.equal(unplanned.status, 200);
    assert.equal(unplanned.data.totalWords, 6);
    assert.equal(unplanned.data.remainingNewWords, 6);
    assert.equal(unplanned.data.recommendedDays, 2);
    assert.equal(unplanned.data.todayNewCount, 0);
    assert.equal(unplanned.data.activeReviewCount, 0);
    assert.equal(unplanned.data.masteredReviewCount, 0);

    const invalid = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, durationDays: 0 }
    });
    assert.equal(invalid.status, 400);

    const saved = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, durationDays: 2 }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.durationDays, 2);
    assert.equal(saved.data.todayNewCount, 3);
    assert.deepEqual(
      saved.data.todayNewWords.map((item) => item.word),
      ["word1", "word2", "word3"]
    );

    const dictation = await api(
      server,
      "/api/vocab/dictation?subject=english&scope=new"
    );
    assert.equal(dictation.status, 200);
    assert.equal(dictation.data.items.length, 3);
    assert.equal(dictation.data.items[0].prompt, "释义1");

    const reviewed = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: [
          { itemId: dictation.data.items[0].itemId, result: "correct" }
        ]
      }
    });
    assert.equal(reviewed.status, 200);
    const updated = await api(
      server,
      `/api/vocab/training-plan?textbookId=${textbookId}`
    );
    assert.equal(updated.data.remainingNewWords, 5);
    assert.equal(updated.data.todayNewCount, 2);
    assert.equal(updated.data.activeReviewCount, 1);
    assert.deepEqual(
      updated.data.todayNewWords.map((item) => item.word),
      ["word2", "word3"]
    );
    const learnedItems = await api(
      server,
      `/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&page=1&pageSize=20`
    );
    assert.equal(learnedItems.status, 200);
    assert.equal(learnedItems.data.total, 1);
    assert.deepEqual(
      learnedItems.data.items.map((item) => item.term),
      ["word1"]
    );
  });
});

test("听写计划可按每日新词数计算天数并严格二选一输入", async () => {
  await withModuleServer(async (server) => {
    const createdBook = await api(server, "/api/vocab/textbooks", {
      method: "POST",
      body: { name: "按每日词数设置测试词书" }
    });
    assert.equal(createdBook.status, 201);
    const textbookId = createdBook.data.id;
    const imported = await api(
      server,
      `/api/vocab/textbooks/${textbookId}/import`,
      {
        method: "POST",
        body: {
          text: [
            "单词,音标,中文含义",
            ...Array.from(
              { length: 10 },
              (_, index) => `daily${index + 1},/d${index + 1}/,每日${index + 1}`
            )
          ].join("\n")
        }
      }
    );
    assert.equal(imported.status, 200);
    assert.equal(imported.data.imported, 10);

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: textbookId, dailyLimit: 5 }
    });

    const bothModes = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, durationDays: 3, dailyNewCount: 4 }
    });
    assert.equal(bothModes.status, 400);
    const noMode = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId }
    });
    assert.equal(noMode.status, 400);
    for (const dailyNewCount of [0, 1.5, 101]) {
      const invalid = await api(server, "/api/vocab/training-plan", {
        method: "PUT",
        body: { textbookId, dailyNewCount }
      });
      assert.equal(invalid.status, 400);
    }
    const aboveDailyLimit = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, dailyNewCount: 6 }
    });
    assert.equal(aboveDailyLimit.status, 400);

    const byDailyCount = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, dailyNewCount: 4 }
    });
    assert.equal(byDailyCount.status, 200);
    assert.equal(byDailyCount.data.planMode, "daily");
    assert.equal(byDailyCount.data.durationDays, 3);
    assert.equal(byDailyCount.data.daysRemaining, 3);
    assert.equal(byDailyCount.data.dailyNewCount, 4);
    assert.equal(byDailyCount.data.todayNewCount, 4);
    assert.deepEqual(
      byDailyCount.data.todayNewWords.map((item) => item.word),
      ["daily1", "daily2", "daily3", "daily4"]
    );

    const reread = await api(
      server,
      `/api/vocab/training-plan?textbookId=${textbookId}`
    );
    assert.equal(reread.status, 200);
    assert.equal(reread.data.planMode, "daily");
    assert.equal(reread.data.durationDays, 3);
    assert.equal(reread.data.dailyNewCount, 4);

    const byDuration = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, durationDays: 2 }
    });
    assert.equal(byDuration.status, 200);
    assert.equal(byDuration.data.planMode, "duration");
    assert.equal(byDuration.data.durationDays, 2);
    assert.equal(byDuration.data.dailyNewCount, 5);
    assert.equal(byDuration.data.todayNewCount, 5);
  });
});

test("复习已学只包含真实学习记录并保持分页、计数和教材口径一致", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const createdBook = await api(server, "/api/vocab/textbooks", {
      method: "POST",
      body: { name: "复习已学口径测试词书" }
    });
    assert.equal(createdBook.status, 201);
    const textbookId = createdBook.data.id;
    const imported = await api(
      server,
      `/api/vocab/textbooks/${textbookId}/import`,
      {
        method: "POST",
        body: {
          text: [
            "单词,音标,中文含义",
            ...Array.from(
              { length: 100 },
              (_, index) =>
                `review${index + 1},/review${index + 1}/,复习词${index + 1}`
            )
          ].join("\n")
        }
      }
    );
    assert.equal(imported.status, 200);
    assert.equal(imported.data.imported, 100);

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: textbookId, dailyLimit: 5 }
    });
    const savedPlan = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { textbookId, durationDays: 20 }
    });
    assert.equal(savedPlan.status, 200);
    assert.equal(savedPlan.data.todayNewCount, 5);
    assert.equal(savedPlan.data.activeReviewCount, 0);
    assert.equal(savedPlan.data.masteredReviewCount, 0);

    const beforeLearning = await api(
      server,
      "/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&page=1&pageSize=20"
    );
    assert.equal(beforeLearning.status, 200);
    assert.equal(beforeLearning.data.total, 0);
    assert.deepEqual(beforeLearning.data.items, []);
    assert.equal(
      (
        await api(
          server,
          "/api/vocab/items?learned=true&page=1&pageSize=20"
        )
      ).status,
      400
    );
    assert.equal(
      (
        await api(
          server,
          "/api/vocab/items?subject=english&learned=true&includeUnstarted=true"
        )
      ).status,
      400
    );
    assert.equal(
      (
        await api(
          server,
          "/api/vocab/items?subject=english&learned=yes"
        )
      ).status,
      400
    );

    const reviewBeforeLearning = await api(
      server,
      "/api/vocab/dictation?subject=english&scope=review&status=active"
    );
    assert.equal(reviewBeforeLearning.status, 200);
    assert.deepEqual(reviewBeforeLearning.data.items, []);

    const today = await api(
      server,
      "/api/vocab/dictation?subject=english&scope=new"
    );
    assert.equal(today.status, 200);
    assert.equal(today.data.items.length, 5);
    const submitted = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: today.data.items.map((item, index) => ({
          itemId: item.itemId,
          result: index === today.data.items.length - 1 ? "incorrect" : "correct"
        }))
      }
    });
    assert.equal(submitted.status, 200);

    const afterLearning = await api(
      server,
      `/api/vocab/training-plan?textbookId=${textbookId}`
    );
    assert.equal(afterLearning.data.activeReviewCount, 5);
    assert.equal(afterLearning.data.masteredReviewCount, 0);

    const firstPage = await api(
      server,
      "/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&page=1&pageSize=2"
    );
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.data.total, 5);
    assert.equal(firstPage.data.hasNext, true);
    assert.deepEqual(
      firstPage.data.items.map((item) => item.term),
      ["review1", "review2"]
    );

    const lastPage = await api(
      server,
      "/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&page=3&pageSize=2"
    );
    assert.equal(lastPage.data.total, 5);
    assert.equal(lastPage.data.page, 3);
    assert.equal(lastPage.data.hasNext, false);
    assert.deepEqual(
      lastPage.data.items.map((item) => [item.term, item.status]),
      [["review5", "active"]]
    );

    const learnedQueue = await api(
      server,
      "/api/vocab/dictation?subject=english&scope=review&status=active"
    );
    assert.deepEqual(learnedQueue.data.items, []);
    const dueLearned = await api(
      server,
      "/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&due=true&page=1&pageSize=20"
    );
    assert.equal(dueLearned.data.total, 0);
    assert.deepEqual(dueLearned.data.items, []);

    const firstItemId = today.data.items[0].itemId;
    const db = new DatabaseSync(server.databasePath);
    try {
      db.prepare("DELETE FROM vocab_review_events WHERE item_id = ?").run(
        firstItemId
      );
      db.prepare(
        `UPDATE vocab_items
         SET interval_index = 4, consecutive_correct = 4, updated_at = ?
         WHERE id = ?`
      ).run(new Date().toISOString(), firstItemId);
    } finally {
      db.close();
    }
    const mastered = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: [{ itemId: firstItemId, result: "correct" }]
      }
    });
    assert.equal(mastered.status, 200);
    assert.equal(mastered.data.updated[0].status, "mastered");
    const afterMastery = await api(
      server,
      `/api/vocab/training-plan?textbookId=${textbookId}`
    );
    assert.equal(afterMastery.data.activeReviewCount, 4);
    assert.equal(afterMastery.data.masteredReviewCount, 1);
    const masteredPage = await api(
      server,
      "/api/vocab/items?subject=english&status=mastered&scope=textbook&learned=true&page=1&pageSize=20"
    );
    assert.equal(masteredPage.data.total, 1);
    assert.deepEqual(
      masteredPage.data.items.map((item) => item.term),
      ["review1"]
    );

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: ids.en6Id }
    });
    const switchedPlan = await api(
      server,
      `/api/vocab/training-plan?textbookId=${ids.en6Id}`
    );
    assert.equal(switchedPlan.data.activeReviewCount, 0);
    assert.equal(switchedPlan.data.masteredReviewCount, 0);
    const switchedLearned = await api(
      server,
      "/api/vocab/items?subject=english&status=active&scope=textbook&learned=true&page=1&pageSize=20"
    );
    assert.equal(switchedLearned.data.total, 0);
    assert.deepEqual(switchedLearned.data.items, []);
  });
});

test("已学查询兼容历史最后复习时间与复习事件两种事实", async () => {
  await withModuleServer(async (server) => {
    const created = await api(server, "/api/vocab/items", {
      method: "POST",
      body: { subject: "chinese", text: "甲 jiǎ\n乙 yǐ" }
    });
    assert.equal(created.status, 201);
    const [byLastReviewedAt, byEvent] = created.data.items;

    const db = new DatabaseSync(server.databasePath);
    try {
      db.prepare(
        `UPDATE vocab_items
         SET last_reviewed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        new Date().toISOString(),
        new Date().toISOString(),
        byLastReviewedAt.id
      );
      db.prepare(
        `INSERT INTO vocab_review_events
         (item_id, result, surface, reviewed_at, interval_before, interval_after)
         VALUES (?, 'incorrect', 'web', ?, 0, 0)`
      ).run(byEvent.id, new Date().toISOString());
    } finally {
      db.close();
    }

    const learned = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&learned=true&page=1&pageSize=20"
    );
    assert.equal(learned.status, 200);
    assert.equal(learned.data.total, 2);
    assert.deepEqual(
      learned.data.items.map((item) => item.term),
      ["甲", "乙"]
    );

    const unlearnedMastered = await api(server, "/api/vocab/items", {
      method: "POST",
      body: { subject: "chinese", term: "丙", pinyin: "bǐng" }
    });
    const masteredId = unlearnedMastered.data.items[0].id;
    const mastered = await api(server, `/api/vocab/items/${masteredId}`, {
      method: "PATCH",
      body: { status: "mastered" }
    });
    assert.equal(mastered.status, 200);
    const learnedMastered = await api(
      server,
      "/api/vocab/items?subject=chinese&status=mastered&learned=true&page=1&pageSize=20"
    );
    assert.equal(learnedMastered.data.total, 0);
    assert.deepEqual(learnedMastered.data.items, []);
  });
});

test("切换语文教材后目录、词表、条目与今日队列只看生效教材", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const enrolledIds = [];
    const enroll = async (body) => {
      const created = await api(server, "/api/vocab/items", {
        method: "POST",
        body: { subject: "chinese", ...body }
      });
      assert.equal(created.status, 201);
      const itemId = created.data.items[0].id;
      enrolledIds.push(itemId);
      return itemId;
    };
    await enroll({
      termId: ids.shanTermId,
      sourceOccurrenceId: ids.zh6ShanOccurrence,
      dueAt: TODAY
    });
    await enroll({
      termId: ids.shuiTermId,
      sourceOccurrenceId: ids.zh5ShuiOccurrence,
      dueAt: TODAY
    });
    await enroll({ termId: ids.moonTermId, dueAt: TODAY });
    await enroll({ termId: ids.stoneTermId, dueAt: TODAY });

    const catalog = await api(
      server,
      "/api/vocab/catalog?subject=chinese"
    );
    assert.equal(catalog.data.textbooks.length, 1);
    const [book] = catalog.data.textbooks;
    assert.equal(book.id, ids.zh5Id);
    assert.deepEqual(
      book.units[0].lessons.map((lesson) => lesson.name),
      ["课一", "课二"]
    );

    const unitOccurrences = await api(
      server,
      `/api/vocab/occurrences?subject=chinese&lessonId=${ids.zh5Lesson1}`
    );
    assert.deepEqual(
      unitOccurrences.data.items.map((item) => item.word),
      ["山", "水"]
    );
    const hiddenUnit = await api(
      server,
      `/api/vocab/occurrences?subject=chinese&unitId=${ids.zh6Unit}`
    );
    assert.deepEqual(hiddenUnit.data.items, []);

    const scoped = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&scope=textbook"
    );
    assert.equal(scoped.status, 200);
    assert.deepEqual(
      scoped.data.items.map((item) => item.term),
      ["山", "水", "月亮"]
    );
    const [shan, shui, moon] = scoped.data.items;
    assert.equal(shan.unitId, ids.zh5Unit);
    assert.equal(shan.unitName, "第一单元");
    assert.equal(shan.lessonName, "课一");
    assert.equal(shan.listType, "会写");
    assert.equal(shui.lessonName, "课一");
    assert.equal(shui.listType, "会认");
    assert.equal(moon.lessonName, "课二");
    assert.equal(moon.listType, "词语");

    const learned = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: enrolledIds.map((itemId) => ({
          itemId,
          result: "incorrect"
        }))
      }
    });
    assert.equal(learned.status, 200);
    for (const itemId of enrolledIds) {
      const moved = await api(server, `/api/vocab/items/${itemId}`, {
        method: "PATCH",
        body: { dueAt: TODAY }
      });
      assert.equal(moved.status, 200);
    }

    const today = await api(
      server,
      "/api/vocab/review/today?subject=chinese"
    );
    assert.equal(today.data.dueCount, 3);
    assert.deepEqual(
      today.data.items.map((item) => item.prompt),
      ["shān", "shuǐ", "yuè liàng"]
    );

    assert.equal(
      (
        await api(server, "/api/vocab/items?scope=textbook&status=active")
      ).status,
      400
    );
    assert.equal(
      (await api(server, "/api/vocab/items?subject=chinese&scope=all")).status,
      400
    );

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: ids.zh6Id }
    });

    const switchedCatalog = await api(
      server,
      "/api/vocab/catalog?subject=chinese"
    );
    assert.equal(switchedCatalog.data.textbooks.length, 1);
    assert.equal(switchedCatalog.data.textbooks[0].id, ids.zh6Id);
    assert.equal(
      switchedCatalog.data.textbooks[0].units[0].name,
      "第六单元"
    );

    const switchedItems = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&scope=textbook"
    );
    assert.deepEqual(
      switchedItems.data.items.map((item) => item.term),
      ["石", "山"]
    );
    const [stone, shiftedShan] = switchedItems.data.items;
    assert.equal(stone.lessonName, "课甲");
    assert.equal(shiftedShan.lessonName, "课乙");
    assert.equal(shiftedShan.listType, "会认");
    assert.equal(shiftedShan.unitName, "第六单元");

    const switchedToday = await api(
      server,
      "/api/vocab/review/today?subject=chinese"
    );
    assert.equal(switchedToday.data.dueCount, 2);
    assert.deepEqual(
      switchedToday.data.items.map((item) => item.prompt),
      ["shān", "shí"]
    );

    const reviewQueue = await api(
      server,
      "/api/vocab/dictation?subject=chinese&scope=review&status=active"
    );
    assert.equal(reviewQueue.status, 200);
    assert.equal(reviewQueue.data.status, "active");
    assert.deepEqual(
      reviewQueue.data.items.map((item) => item.answer),
      ["石", "山"]
    );
    const shanEntry = reviewQueue.data.items[1];
    assert.equal(shanEntry.termId, ids.shanTermId);
    assert.equal(shanEntry.occurrenceId, ids.zh6ShanOccurrence);
    assert.equal(shanEntry.unitId, ids.zh6Unit);
    assert.equal(shanEntry.lessonId, ids.zh6Lesson2);
    assert.equal(shanEntry.listType, "会认");
    assert.equal(shanEntry.detail, "shān");
    assert.equal(typeof shanEntry.meaning, "string");

    const legacyLesson = await api(
      server,
      `/api/vocab/dictation?subject=chinese&lessonId=${ids.zh5Lesson1}`
    );
    assert.deepEqual(legacyLesson.data.items, []);
    const switchedLesson = await api(
      server,
      `/api/vocab/dictation?subject=chinese&lessonId=${ids.zh6Lesson2}`
    );
    assert.deepEqual(
      switchedLesson.data.items.map((item) => item.prompt),
      ["shān"]
    );
  });
});

test("字词库按教材查询整册词条并带单元课名称", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const book = await api(
      server,
      `/api/vocab/occurrences?textbookId=${ids.zh6Id}`
    );
    assert.equal(book.status, 200);
    assert.equal(book.data.subject, "chinese");
    assert.equal(book.data.textbookId, ids.zh6Id);
    assert.deepEqual(
      book.data.items.map((item) => item.word),
      ["山", "石", "山"]
    );
    assert.deepEqual(
      book.data.items.map((item) => item.listType),
      ["会写", "会写", "会认"]
    );
    assert.deepEqual(
      book.data.items.map((item) => item.lessonName),
      ["课甲", "课甲", "课乙"]
    );
    assert.ok(book.data.items.every((item) => item.unitName === "第六单元"));
    assert.ok(book.data.items.every((item) => item.unitId === ids.zh6Unit));
    assert.equal(book.data.items[2].occurrenceId, ids.zh6ShanOccurrence);

    const precedence = await api(
      server,
      `/api/vocab/occurrences?textbookId=${ids.zh6Id}&subject=english&unitId=${ids.en5Unit}`
    );
    assert.equal(precedence.status, 200);
    assert.equal(precedence.data.subject, "chinese");
    assert.equal(precedence.data.textbookId, ids.zh6Id);

    const missing = await api(
      server,
      "/api/vocab/occurrences?textbookId=999999"
    );
    assert.equal(missing.status, 404);
    assert.equal(missing.data.code, "VOCAB_TEXTBOOK_NOT_FOUND");
  });
});

test("复习听写不受每日上限截断并可空队列", async () => {
  await withModuleServer(
    async (server) => {
      await api(server, "/api/vocab/settings", {
        method: "PUT",
        body: { dailyLimit: 5 }
      });
      const entries = Array.from({ length: 6 }, (_, index) => ({
        term: `字${index + 1}`,
        pinyin: `zi${index + 1}`,
        kind: "char"
      }));
      const created = await api(server, "/api/vocab/items", {
        method: "POST",
        body: { subject: "chinese", dueAt: TODAY, entries }
      });
      assert.equal(created.status, 201);

      const today = await api(
        server,
        "/api/vocab/review/today?subject=chinese"
      );
      assert.equal(today.data.dueCount, 0);
      assert.equal(today.data.deferredCount, 0);
      assert.deepEqual(today.data.items, []);

      const emptyQueue = await api(
        server,
        "/api/vocab/dictation?subject=chinese&scope=review&status=active"
      );
      assert.equal(emptyQueue.status, 200);
      assert.deepEqual(emptyQueue.data.items, []);

      const submitted = await api(server, "/api/vocab/reviews", {
        method: "POST",
        body: {
          reviews: created.data.items.map((item) => ({
            itemId: item.id,
            result: "incorrect"
          }))
        }
      });
      assert.equal(submitted.status, 200);

      const queue = await api(
        server,
        "/api/vocab/dictation?subject=chinese&scope=review&status=active"
      );
      assert.equal(queue.status, 200);
      assert.deepEqual(queue.data.items, []);
      for (const item of created.data.items) {
        const moved = await api(server, `/api/vocab/items/${item.id}`, {
          method: "PATCH",
          body: { dueAt: TODAY }
        });
        assert.equal(moved.status, 200);
      }
      const dueQueue = await api(
        server,
        "/api/vocab/dictation?subject=chinese&scope=review&status=active"
      );
      assert.equal(dueQueue.status, 200);
      assert.equal(dueQueue.data.items.length, 6);
      assert.deepEqual(
        dueQueue.data.items.map((item) => item.answer),
        ["字1", "字2", "字3", "字4", "字5", "字6"]
      );
      for (const item of dueQueue.data.items) {
        assert.equal(item.listType, null);
        assert.equal(item.unitId, null);
        assert.equal(typeof item.detail, "string");
        assert.equal(item.meaning, "");
      }

      const mastered = await api(
        server,
        "/api/vocab/dictation?subject=chinese&scope=review&status=mastered"
      );
      assert.deepEqual(mastered.data.items, []);

      assert.equal(
        (
          await api(
            server,
            "/api/vocab/dictation?subject=chinese&scope=review&status=done"
          )
        ).status,
        400
      );
      assert.equal(
        (
          await api(
            server,
            "/api/vocab/dictation?subject=chinese&scope=other"
          )
        ).status,
        400
      );
    },
    { seed: false }
  );
});

test("首页计数与墨水屏学习包按生效教材过滤", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const enroll = async (body) => {
      const created = await api(server, "/api/vocab/items", {
        method: "POST",
        body: { subject: "english", ...body }
      });
      assert.equal(created.status, 201);
      return created.data.items[0].id;
    };
    const appleId = await enroll({
      termId: ids.appleTermId,
      sourceOccurrenceId: ids.appleOccurrence,
      dueAt: TODAY
    });
    const bananaId = await enroll({
      termId: ids.bananaTermId,
      sourceOccurrenceId: ids.bananaOccurrence,
      dueAt: TODAY
    });
    const learned = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: [
          { itemId: appleId, result: "incorrect" },
          { itemId: bananaId, result: "incorrect" }
        ]
      }
    });
    assert.equal(learned.status, 200);
    for (const itemId of [appleId, bananaId]) {
      const moved = await api(server, `/api/vocab/items/${itemId}`, {
        method: "PATCH",
        body: { dueAt: TODAY }
      });
      assert.equal(moved.status, 200);
    }

    const before = await api(server, "/api/home/summary");
    assert.deepEqual(before.data.tasks.english, {
      due: 1,
      deferred: 0,
      reviewedToday: 1
    });
    const bundleBefore = await fetch(`${server.baseUrl}/api/eink/bundle`);
    assert.equal(bundleBefore.status, 200);
    const playlistBefore = (await bundleBefore.json()).playlist.find(
      (group) => group.subject === "english"
    );
    assert.equal(playlistBefore.total, 1);
    const frameBefore = await fetch(
      `${server.baseUrl}/api/eink/vocab/page?subject=english`
    );
    assert.equal(frameBefore.status, 200);
    const frameEtagBefore = frameBefore.headers.get("etag");
    assert.ok(frameEtagBefore);

    const reviewed = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: { reviews: [{ itemId: appleId, result: "correct" }] }
    });
    assert.equal(reviewed.status, 200);
    const afterReview = await api(server, "/api/home/summary");
    assert.deepEqual(afterReview.data.tasks.english, {
      due: 0,
      deferred: 0,
      reviewedToday: 1
    });

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: ids.en6Id }
    });
    const switched = await api(server, "/api/home/summary");
    assert.deepEqual(switched.data.tasks.english, {
      due: 1,
      deferred: 0,
      reviewedToday: 1
    });
    const bundleAfter = await fetch(`${server.baseUrl}/api/eink/bundle`);
    assert.equal(bundleAfter.status, 200);
    const playlistAfter = (await bundleAfter.json()).playlist.find(
      (group) => group.subject === "english"
    );
    assert.equal(playlistAfter.total, 1);
    const frameAfter = await fetch(
      `${server.baseUrl}/api/eink/vocab/page?subject=english`
    );
    assert.equal(frameAfter.status, 200);
    assert.notEqual(frameAfter.headers.get("etag"), frameEtagBefore);
    assert.equal(frameAfter.headers.get("content-length"), "48000");

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: null }
    });
    const restored = await api(server, "/api/home/summary");
    assert.deepEqual(restored.data.tasks.english, {
      due: 0,
      deferred: 0,
      reviewedToday: 1
    });
  });
});

test("修改教材词条：拼音释义与类别生效，重复词条报 400", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const patched = await api(
      server,
      `/api/vocab/occurrences/${ids.zh5ShanOccurrence}`,
      {
        method: "PATCH",
        body: {
          subject: "chinese",
          pinyin: "shàn",
          meaning: "测试释义",
          listType: "会认"
        }
      }
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.data.word, "山");
    assert.equal(patched.data.pinyin, "shàn");
    assert.equal(patched.data.meaning, "测试释义");
    assert.equal(patched.data.listType, "会认");

    const renamed = await api(
      server,
      `/api/vocab/occurrences/${ids.zh5ShanOccurrence}`,
      { method: "PATCH", body: { subject: "chinese", word: "高山" } }
    );
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.word, "高山");

    const listed = await api(
      server,
      `/api/vocab/occurrences?subject=chinese&lessonId=${ids.zh5Lesson1}`
    );
    assert.deepEqual(
      listed.data.items.map((item) => [
        item.word,
        item.pinyin,
        item.meaning,
        item.listType
      ]),
      [
        ["高山", "shàn", "测试释义", "会认"],
        ["水", "shuǐ", "", "会认"]
      ]
    );

    const duplicate = await api(
      server,
      `/api/vocab/occurrences/${ids.zh5ShanOccurrence}`,
      { method: "PATCH", body: { subject: "chinese", word: "水" } }
    );
    assert.equal(duplicate.status, 400);

    const english = await api(
      server,
      `/api/vocab/occurrences/${ids.appleOccurrence}`,
      {
        method: "PATCH",
        body: {
          subject: "english",
          phonetic: "ˈæpəl",
          meaning: "苹果（改）"
        }
      }
    );
    assert.equal(english.status, 200);
    assert.equal(english.data.phonetic, "ˈæpəl");
    assert.equal(english.data.meaning, "苹果（改）");
    assert.equal(english.data.pinyin, "");

    assert.equal(
      (
        await api(server, `/api/vocab/occurrences/${ids.appleOccurrence}`, {
          method: "PATCH",
          body: { subject: "english" }
        })
      ).status,
      400
    );
    assert.equal(
      (
        await api(server, "/api/vocab/occurrences/999999", {
          method: "PATCH",
          body: { subject: "chinese", meaning: "x" }
        })
      ).status,
      404
    );
    assert.equal(
      (
        await api(server, `/api/vocab/occurrences/${ids.appleOccurrence}`, {
          method: "PATCH",
          body: { subject: "math", meaning: "x" }
        })
      ).status,
      400
    );
  });
});

test("删除教材词条：仅删本册挂载，最后一处删除清理主词条与复习条目", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    const enrolled = await api(server, "/api/vocab/items", {
      method: "POST",
      body: {
        subject: "chinese",
        termId: ids.shanTermId,
        sourceOccurrenceId: ids.zh5ShanOccurrence,
        dueAt: TODAY
      }
    });
    assert.equal(enrolled.status, 201);

    const firstDelete = await api(
      server,
      `/api/vocab/occurrences/${ids.zh5ShanOccurrence}?subject=chinese`,
      { method: "DELETE" }
    );
    assert.equal(firstDelete.status, 200);
    assert.deepEqual(firstDelete.data, { deleted: true, removedItems: 0 });
    const remainingItems = await api(server, "/api/vocab/items?subject=chinese");
    assert.deepEqual(
      remainingItems.data.items.map((item) => item.term),
      ["山"]
    );
    const zh5Words = await api(
      server,
      `/api/vocab/occurrences?subject=chinese&lessonId=${ids.zh5Lesson1}`
    );
    assert.deepEqual(
      zh5Words.data.items.map((item) => item.word),
      ["水"]
    );

    const lastDelete = await api(
      server,
      `/api/vocab/occurrences/${ids.zh6ShanOccurrence}?subject=chinese`,
      { method: "DELETE" }
    );
    assert.equal(lastDelete.status, 200);
    assert.deepEqual(lastDelete.data, { deleted: true, removedItems: 0 });
    const stillEnrolled = await api(server, "/api/vocab/items?subject=chinese");
    assert.deepEqual(
      stillEnrolled.data.items.map((item) => item.term),
      ["山"]
    );

    const termDelete = await api(
      server,
      `/api/vocab/occurrences/${ids.zh6ShanWrittenOccurrence}?subject=chinese`,
      { method: "DELETE" }
    );
    assert.equal(termDelete.status, 200);
    assert.deepEqual(termDelete.data, { deleted: true, removedItems: 1 });
    const clearedItems = await api(server, "/api/vocab/items?subject=chinese");
    assert.deepEqual(clearedItems.data.items, []);
    assert.equal(
      (
        await api(
          server,
          `/api/vocab/occurrences/${ids.zh6ShanWrittenOccurrence}?subject=chinese`,
          { method: "DELETE" }
        )
      ).status,
      404
    );

    const appleDelete = await api(
      server,
      `/api/vocab/occurrences/${ids.appleOccurrence}?subject=english`,
      { method: "DELETE" }
    );
    assert.equal(appleDelete.status, 200);
    assert.deepEqual(appleDelete.data, { deleted: true, removedItems: 0 });
    const enWords = await api(
      server,
      `/api/vocab/occurrences?subject=english&unitId=${ids.en5Unit}`
    );
    assert.equal(enWords.status, 200);
    assert.deepEqual(enWords.data.items, []);
  });
});

test("语文训练计划、未开始分页、新词听写与今日到期复习队列", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: ids.zh5Id, dailyLimit: 5 }
    });

    const saved = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: {
        subject: "chinese",
        textbookId: ids.zh5Id,
        durationDays: 3
      }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.subject, "chinese");
    assert.equal(saved.data.totalWords, 3);
    assert.equal(saved.data.todayNewCount, 1);
    assert.deepEqual(saved.data.todayNewWords.map((item) => item.word), ["山"]);
    assert.equal(saved.data.todayNewWords[0].pinyin, "shān");
    assert.equal(saved.data.todayNewWords[0].kind, "char");

    const firstPage = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&scope=textbook&includeUnstarted=true&page=1&pageSize=2"
    );
    assert.equal(firstPage.status, 200);
    assert.equal(firstPage.data.total, 3);
    assert.equal(firstPage.data.page, 1);
    assert.equal(firstPage.data.pageSize, 2);
    assert.equal(firstPage.data.hasNext, true);
    assert.deepEqual(
      firstPage.data.items.map((item) => item.term),
      ["山", "水"]
    );
    assert.ok(firstPage.data.items.every((item) => item.itemId === null));
    assert.deepEqual(
      firstPage.data.items.map((item) => item.kind),
      ["char", "char"]
    );

    const secondPage = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&scope=textbook&includeUnstarted=true&page=2&pageSize=2"
    );
    assert.equal(secondPage.data.page, 2);
    assert.equal(secondPage.data.hasNext, false);
    assert.deepEqual(
      secondPage.data.items.map((item) => item.term),
      ["月亮"]
    );

    const legacy = await api(server, "/api/vocab/items?subject=chinese");
    assert.deepEqual(legacy.data, { items: [], count: 0 });
    assert.equal("total" in legacy.data, false);

    const newWords = await api(
      server,
      "/api/vocab/dictation?subject=chinese&scope=new"
    );
    assert.equal(newWords.status, 200);
    assert.equal(newWords.data.items.length, 1);
    assert.equal(newWords.data.items[0].prompt, "shān");
    assert.equal(newWords.data.items[0].answer, "山");

    const submitted = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: [
          { itemId: newWords.data.items[0].itemId, result: "correct" }
        ]
      }
    });
    assert.equal(submitted.status, 200);
    const refreshed = await api(
      server,
      `/api/vocab/training-plan?subject=chinese&textbookId=${ids.zh5Id}`
    );
    assert.equal(refreshed.data.todayNewCount, 0);
    assert.equal(refreshed.data.activeReviewCount, 1);
    assert.equal(refreshed.data.masteredReviewCount, 0);

    const review = await api(
      server,
      "/api/vocab/dictation?subject=chinese&scope=review&status=active"
    );
    assert.equal(review.status, 200);
    assert.deepEqual(review.data.items, []);

    const db = new DatabaseSync(server.databasePath);
    try {
      assert.equal(
        db
          .prepare(
            `SELECT COUNT(*) AS total
             FROM vocab_review_events e
             JOIN vocab_items i ON i.id = e.item_id
             WHERE i.subject = 'chinese'`
          )
          .get().total,
        1
      );
    } finally {
      db.close();
    }

    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: null }
    });
    const noExplicit = await api(
      server,
      "/api/vocab/items?subject=chinese&status=active&scope=textbook&includeUnstarted=true&page=1&pageSize=10"
    );
    assert.equal(noExplicit.data.total, 0);
    const noExplicitNew = await api(
      server,
      "/api/vocab/dictation?subject=chinese&scope=new"
    );
    assert.equal(noExplicitNew.status, 400);
    assert.equal(noExplicitNew.data.code, "VOCAB_TEXTBOOK_REQUIRED");

    assert.equal(
      (
        await api(server, "/api/vocab/training-plan", {
          method: "PUT",
          body: {
            subject: "chinese",
            textbookId: ids.en5Id,
            durationDays: 3
          }
        })
      ).status,
      404
    );
  });
});

test("语文听写计划支持按每日字词数计算天数", async () => {
  await withModuleServer(async (server) => {
    const { ids } = server;
    await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { chineseTextbookId: ids.zh5Id, dailyLimit: 5 }
    });
    const saved = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: {
        subject: "chinese",
        textbookId: ids.zh5Id,
        dailyNewCount: 2
      }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.planMode, "daily");
    assert.equal(saved.data.dailyNewCount, 2);
    assert.equal(saved.data.durationDays, 2);
    assert.equal(saved.data.daysRemaining, 2);
    assert.equal(saved.data.todayNewCount, 2);
    assert.deepEqual(
      saved.data.todayNewWords.map((item) => item.word),
      ["山", "水"]
    );
  });
});
