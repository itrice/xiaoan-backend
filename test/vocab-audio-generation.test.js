import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { LearningRepository } from "../src/database.js";
import { VocabAudioCatalog } from "../src/vocab/audio.js";
import {
  createEdgeVocabAudioProvider,
  createVocabAudioGenerationService,
  VocabAudioGenerationError
} from "../src/vocab/audio-generation.js";
import { createVocabStore } from "../src/vocab/store.js";
import {
  jsonBody,
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const MP3_BYTES = Buffer.concat([
  Buffer.from("ID3"),
  Buffer.alloc(96, 1)
]);
const OGG_BYTES = Buffer.concat([
  Buffer.from("OggS"),
  Buffer.alloc(16, 2),
  Buffer.from("OpusHead"),
  Buffer.alloc(96, 3)
]);

test("内置 EdgeTTS 提供方只接收词条与固定声音配置", async () => {
  const executed = [];
  const provider = createEdgeVocabAudioProvider(
    {
      VOCAB_AUDIO_VOICE_EN: "en-US-AriaNeural",
      VOCAB_AUDIO_EDGE_RATE: "-12%",
      VOCAB_AUDIO_PYTHON_PATH: "python"
    },
    {
      checkAvailability: async (command) => command === "python",
      execute: async (command, payload) => {
        executed.push({ command, payload });
        return MP3_BYTES;
      }
    }
  );
  assert.equal(provider.name, "edge-tts");
  assert.equal(await provider.isAvailable(), true);
  const bytes = await provider.synthesize({
    subject: "english",
    text: "apple"
  });
  assert.deepEqual(bytes, MP3_BYTES);
  assert.deepEqual(executed, [
    {
      command: "python",
      payload: {
        subject: "english",
        language: "en",
        text: "apple",
        voice: "en-US-AriaNeural",
        rate: "-12%"
      }
    }
  ]);
});

test("内置 EdgeTTS 对无效音频重试并在重试耗尽后返回有限错误码", async () => {
  let attempts = 0;
  const provider = createEdgeVocabAudioProvider(
    {
      VOCAB_AUDIO_PYTHON_PATH: "python",
      VOCAB_AUDIO_EDGE_RETRIES: "2",
      VOCAB_AUDIO_PROVIDER_TIMEOUT_MS: "1000"
    },
    {
      checkAvailability: async () => true,
      execute: async () => {
        attempts += 1;
        return Buffer.from("not-mp3");
      }
    }
  );
  assert.equal(await provider.isAvailable(), true);
  await assert.rejects(
    () => provider.synthesize({ subject: "english", text: "apple" }),
    (error) =>
      error instanceof VocabAudioGenerationError &&
      error.status === 502 &&
      error.code === "VOCAB_AUDIO_PROVIDER_FAILED"
  );
  assert.equal(attempts, 2);
});

test("EdgeTTS 辅助进程强制 IPv4、只输出音频且不回显词条", (t) => {
  const python = process.platform === "win32" ? "python" : "python3";
  const probe = spawnSync(python, ["--version"], {
    windowsHide: true,
    timeout: 5_000
  });
  if (probe.error || probe.status !== 0) {
    t.skip("当前测试环境没有 Python，跳过 Python 辅助进程契约测试");
    return;
  }

  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-edge-tts-helper-")
  );
  try {
    fs.writeFileSync(
      path.join(directory, "aiohttp.py"),
      [
        "import socket",
        "class TCPConnector:",
        "    def __init__(self, **kwargs):",
        "        if kwargs.get('family') != socket.AF_INET:",
        "            raise RuntimeError('IPv4 required')",
        "        if kwargs.get('force_close') is not True:",
        "            raise RuntimeError('force_close required')",
        "    async def close(self):",
        "        return None"
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(directory, "edge_tts.py"),
      [
        "class Communicate:",
        "    def __init__(self, text, **kwargs):",
        "        if text != 'apple':",
        "            raise RuntimeError('unexpected text')",
        "        if kwargs.get('voice') != 'en-US-AriaNeural':",
        "            raise RuntimeError('unexpected voice')",
        "        if kwargs.get('rate') != '-12%':",
        "            raise RuntimeError('unexpected rate')",
        "        if kwargs.get('connector') is None:",
        "            raise RuntimeError('connector required')",
        "    async def stream(self):",
        "        yield {'type': 'metadata'}",
        "        yield {'type': 'audio', 'data': b'ID3' + (b'a' * 128)}"
      ].join("\n")
    );
    const result = spawnSync(
      python,
      [
        path.resolve("scripts/vocab-audio-edge-tts.py")
      ],
      {
        input: JSON.stringify({
          subject: "english",
          language: "en",
          text: "apple",
          voice: "en-US-AriaNeural",
          rate: "-12%"
        }),
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          PYTHONPATH: directory
        },
        timeout: 10_000,
        windowsHide: true
      }
    );
    assert.equal(result.status, 0, result.stderr?.toString());
    assert.equal(Buffer.from(result.stdout).subarray(0, 3).toString(), "ID3");
    assert.equal(result.stderr.length, 0);
    assert.equal(result.stdout.includes(Buffer.from("apple")), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function writePreset(root, bucket, hash) {
  const directory = path.join(root, bucket);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${hash}.mp3`), MP3_BYTES);
  fs.writeFileSync(path.join(directory, `${hash}.ogg`), OGG_BYTES);
}

function createFixture({
  words = ["apple", "banana"],
  presetTerms = {},
  provider = {
    async synthesize({ text }) {
      return Buffer.from(`source:${text}`);
    }
  },
  transcoder = {
    async transcode() {
      return { mp3: MP3_BYTES, ogg: OGG_BYTES };
    }
  },
  logger = { info() {}, warn() {}, error() {} },
  generationEnabled = true
} = {}) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-vocab-audio-generation-")
  );
  const presetDirectory = path.join(directory, "preset-audio");
  const privateDirectory = path.join(directory, "private-audio");
  fs.mkdirSync(presetDirectory, { recursive: true });

  const hashes = new Map();
  let presetIndex = 0;
  for (const term of Object.keys(presetTerms)) {
    const hash =
      String(presetTerms[term] || "").trim() ||
      (++presetIndex).toString(16).padStart(12, "0");
    hashes.set(term.trim().toLowerCase(), hash);
    writePreset(presetDirectory, "en", hash);
  }
  fs.writeFileSync(
    path.join(presetDirectory, "manifest.json"),
    JSON.stringify({
      version: 1,
      formats: ["mp3", "ogg"],
      zh: {},
      en: Object.fromEntries(hashes)
    })
  );

  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  const vocabStore = createVocabStore(repository.db);
  const family = repository.getDefaultFamily();
  const book = vocabStore.createEnglishWordbook({ name: "测试词书" });
  const unit = vocabStore.ensureTextbookUnit({ textbookId: book.id });
  words.forEach((word, index) => {
    const termId = vocabStore.findOrCreateEnTerm({ term: word });
    vocabStore.upsertEnOccurrence({
      termId,
      textbookId: book.id,
      unitId: unit.id,
      listType: "单词",
      position: index + 1
    });
  });

  const catalog = new VocabAudioCatalog({ rootDir: presetDirectory });
  const service = createVocabAudioGenerationService({
    db: repository.db,
    catalog,
    privateDir: privateDirectory,
    provider: generationEnabled ? provider : null,
    transcoder: generationEnabled ? transcoder : null,
    logger
  });

  return {
    directory,
    privateDirectory,
    repository,
    vocabStore,
    family,
    book,
    catalog,
    service,
    async close() {
      repository.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

async function waitForTerminalJob(service, jobId) {
  await new Promise((resolve) => setImmediate(resolve));
  const job = await service.waitForJob(jobId);
  assert.ok(job, "任务应存在");
  assert.ok(
    ["completed", "partial_failed", "failed"].includes(job.status),
    `任务应已结束，实际为 ${job.status}`
  );
  return job;
}

test("生成功能关闭时仍可读取摘要，但任务明确返回不可用", async () => {
  const fixture = createFixture({ generationEnabled: false });
  try {
    const summary = fixture.service.summary({
      familyId: fixture.family.id,
      textbookId: fixture.book.id
    });
    assert.equal(summary.generationAvailable, false);
    assert.equal(summary.total, 2);
    assert.equal(summary.ready, 0);
    assert.equal(summary.missing, 2);
    assert.throws(
      () =>
        fixture.service.startJob({
          familyId: fixture.family.id,
          textbookId: fixture.book.id,
          mode: "missing"
        }),
      (error) =>
        error instanceof VocabAudioGenerationError &&
        error.status === 503 &&
        error.code === "VOCAB_AUDIO_GENERATION_UNAVAILABLE"
    );
  } finally {
    await fixture.close();
  }
});

test("整本缺失生成跳过高可用预置音频，并保留双格式当前文件", async () => {
  const synthesized = [];
  const fixture = createFixture({
    presetTerms: { apple: "aaaaaaaaaaaa" },
    provider: {
      async synthesize({ text }) {
        synthesized.push(text);
        return Buffer.from(`source:${text}`);
      }
    }
  });
  try {
    const summary = fixture.service.summary({
      familyId: fixture.family.id,
      textbookId: fixture.book.id
    });
    assert.deepEqual(
      {
        total: summary.total,
        ready: summary.ready,
        missing: summary.missing
      },
      { total: 2, ready: 1, missing: 1 }
    );

    const job = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "missing"
    });
    assert.equal(job.total, 1);
    const completed = await waitForTerminalJob(fixture.service, job.jobId);
    assert.equal(completed.status, "completed");
    assert.equal(completed.succeeded, 1);
    assert.deepEqual(synthesized, ["banana"]);

    const apple = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    const bananaMp3 = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "banana",
      format: "mp3"
    });
    const bananaOgg = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "banana",
      format: "ogg"
    });
    assert.equal(apple?.path, path.join(
      fixture.directory,
      "preset-audio",
      "en",
      "aaaaaaaaaaaa.mp3"
    ));
    assert.equal(bananaMp3?.contentType, "audio/mpeg");
    assert.equal(bananaOgg?.contentType, "audio/ogg; codecs=opus");
    assert.equal(bananaMp3?.cacheControl, "private, no-store, no-transform");
    assert.ok(fs.existsSync(bananaMp3.path));
    assert.ok(fs.existsSync(bananaOgg.path));

    const after = fixture.service.summary({
      familyId: fixture.family.id,
      textbookId: fixture.book.id
    });
    assert.equal(after.ready, 2);
    assert.equal(after.missing, 0);
  } finally {
    await fixture.close();
  }
});

test("重新生成整本音频会原子替换当前文件并删除旧文件", async () => {
  let sequence = 0;
  const fixture = createFixture({
    provider: {
      async synthesize({ text }) {
        sequence += 1;
        return Buffer.from(`source:${text}:${sequence}`);
      }
    }
  });
  try {
    const first = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, first.jobId);
    const before = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    assert.ok(before);

    const second = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    const completed = await waitForTerminalJob(
      fixture.service,
      second.jobId
    );
    assert.equal(completed.status, "completed");
    assert.equal(completed.succeeded, 2);
    const after = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    assert.ok(after);
    assert.notEqual(after.path, before.path);
    assert.equal(fs.existsSync(before.path), false);
    assert.equal(fs.existsSync(after.path), true);
  } finally {
    await fixture.close();
  }
});

test("同一单词出现在多本词书时按当前词书读取和重新生成", async () => {
  const fixture = createFixture({ words: ["apple"] });
  try {
    const secondBook = fixture.vocabStore.createEnglishWordbook({
      name: "第二本词书"
    });
    const secondUnit = fixture.vocabStore.ensureTextbookUnit({
      textbookId: secondBook.id
    });
    const appleTermId = fixture.vocabStore.findOrCreateEnTerm({
      term: "apple"
    });
    fixture.vocabStore.upsertEnOccurrence({
      termId: appleTermId,
      textbookId: secondBook.id,
      unitId: secondUnit.id,
      listType: "单词",
      position: 1
    });

    const firstJob = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, firstJob.jobId);
    const secondJob = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: secondBook.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, secondJob.jobId);

    const firstBookBefore = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    const secondBookBefore = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      textbookId: secondBook.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    assert.ok(firstBookBefore);
    assert.ok(secondBookBefore);
    assert.notEqual(firstBookBefore.path, secondBookBefore.path);

    const regenerateFirst = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, regenerateFirst.jobId);
    const firstBookAfter = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    const secondBookAfter = await fixture.service.resolveAudio({
      familyId: fixture.family.id,
      textbookId: secondBook.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    assert.notEqual(firstBookAfter.path, firstBookBefore.path);
    assert.equal(secondBookAfter.path, secondBookBefore.path);
    assert.equal(fs.existsSync(secondBookAfter.path), true);
  } finally {
    await fixture.close();
  }
});

test("同一词书存在活动任务时复用原任务，不会并行再生成", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const provider = {
    async synthesize() {
      await gate;
      return Buffer.from("source");
    }
  };
  const fixture = createFixture({ provider });
  try {
    const first = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await new Promise((resolve) => setImmediate(resolve));
    const second = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "missing"
    });
    assert.equal(second.jobId, first.jobId);
    assert.equal(second.reused, true);
    assert.equal(second.mode, "all");
    release();
    const completed = await waitForTerminalJob(fixture.service, first.jobId);
    assert.equal(completed.status, "completed");
  } finally {
    release?.();
    await fixture.close();
  }
});

test("部分词合成失败时保留成功项，任务只报告有限结果码", async () => {
  const logs = [];
  const fixture = createFixture({
    words: ["apple", "banana", "cherry"],
    provider: {
      async synthesize({ text }) {
        if (text === "banana") throw new Error("provider said 正文不可记录");
        return Buffer.from(`source:${text}`);
      }
    },
    logger: {
      info: (line) => logs.push(line),
      warn: (line) => logs.push(line),
      error: (line) => logs.push(line)
    }
  });
  try {
    const job = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    const completed = await waitForTerminalJob(
      fixture.service,
      job.jobId
    );
    assert.equal(completed.status, "partial_failed");
    assert.equal(completed.succeeded, 2);
    assert.equal(completed.failed, 1);
    assert.equal(completed.errorCode, "VOCAB_AUDIO_ITEM_FAILED");

    assert.ok(
      await fixture.service.resolveGeneratedAudio({
        familyId: fixture.family.id,
        textbookId: fixture.book.id,
        subject: "english",
        term: "apple",
        format: "mp3"
      })
    );
    assert.equal(
      await fixture.service.resolveGeneratedAudio({
        familyId: fixture.family.id,
        textbookId: fixture.book.id,
        subject: "english",
        term: "banana",
        format: "mp3"
      }),
      null
    );
    assert.equal(logs.join("\n").includes("banana"), false);
    assert.equal(logs.join("\n").includes("正文不可记录"), false);
  } finally {
    await fixture.close();
  }
});

test("家庭音频彼此隔离，跨家庭任务查询不泄露存在性", async () => {
  const fixture = createFixture();
  try {
    const secondFamily = fixture.repository.createFamily({
      name: "第二个家庭"
    });
    const job = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, job.jobId);

    assert.ok(
      await fixture.service.resolveGeneratedAudio({
        familyId: fixture.family.id,
        subject: "english",
        term: "apple",
        format: "mp3"
      })
    );
    assert.equal(
      await fixture.service.resolveGeneratedAudio({
        familyId: secondFamily.id,
        subject: "english",
        term: "apple",
        format: "mp3"
      }),
      null
    );
    assert.throws(
      () =>
        fixture.service.getJobForBook({
          familyId: secondFamily.id,
          textbookId: fixture.book.id,
          jobId: job.jobId
        }),
      (error) =>
        error instanceof VocabAudioGenerationError &&
        error.status === 404
    );
  } finally {
    await fixture.close();
  }
});

test("删除词书和家庭会同时清理任务、当前资产与私有文件", async () => {
  const fixture = createFixture();
  try {
    const bookJob = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, bookJob.jobId);
    const asset = await fixture.service.resolveGeneratedAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    assert.ok(asset);

    await fixture.service.deleteBookAudio(fixture.book.id);
    assert.equal(fs.existsSync(asset.path), false);
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM vocab_audio_assets")
        .get().count,
      0
    );
    assert.equal(
      fixture.repository.db
        .prepare("SELECT COUNT(*) AS count FROM vocab_audio_jobs")
        .get().count,
      0
    );

    const familyJob = fixture.service.startJob({
      familyId: fixture.family.id,
      textbookId: fixture.book.id,
      mode: "all"
    });
    await waitForTerminalJob(fixture.service, familyJob.jobId);
    const familyAsset = await fixture.service.resolveGeneratedAudio({
      familyId: fixture.family.id,
      subject: "english",
      term: "apple",
      format: "mp3"
    });
    await fixture.service.deleteFamilyAudio(fixture.family.id);
    assert.equal(fs.existsSync(familyAsset.path), false);
  } finally {
    await fixture.close();
  }
});

test("服务重启后遗留活动任务显式失败，公共教材拒绝家庭生成", async () => {
  const fixture = createFixture();
  try {
    const timestamp = new Date().toISOString();
    fixture.repository.db
      .prepare(
        `INSERT INTO vocab_audio_jobs (
           id, family_id, textbook_id, mode, status, total, processed,
           succeeded, failed, terms_json, error_code, created_at
         ) VALUES (?, ?, ?, 'all', 'running', 2, 1, 1, 0, ?, '', ?)`
      )
      .run(
        "vaj_interrupted",
        fixture.family.id,
        fixture.book.id,
        JSON.stringify(["apple", "banana"]),
        timestamp
      );
    assert.equal(fixture.service.markInterruptedJobsFailed(), 1);
    assert.equal(
      fixture.service.getJobForBook({
        familyId: fixture.family.id,
        textbookId: fixture.book.id,
        jobId: "vaj_interrupted"
      }).status,
      "failed"
    );

    const publicTimestamp = new Date().toISOString();
    const publicBookId = Number(
      fixture.repository.db
        .prepare(
          `INSERT INTO textbooks (
             textbook_key, edition_key, publisher, edition, grade, semester,
             display_name, selectable, review_status, source_key, subject,
             created_at, updated_at
           ) VALUES (?, ?, '测试出版社', '测试版', 6, 'upper', ?, 1,
                     'unreviewed', ?, 'english', ?, ?)`
        )
        .run(
          "public-audio-test",
          "public-audio-test-edition",
          "公共英语教材",
          "public-audio-test",
          publicTimestamp,
          publicTimestamp
        ).lastInsertRowid
    );
    assert.throws(
      () =>
        fixture.service.summary({
          familyId: fixture.family.id,
          textbookId: publicBookId
        }),
      (error) =>
        error instanceof VocabAudioGenerationError &&
        error.status === 409 &&
        error.code === "VOCAB_AUDIO_WORDBOOK_ONLY"
    );
  } finally {
    await fixture.close();
  }
});

test("浏览器接口提供摘要和私有播放，并在未开启生成时明确拒绝任务", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-vocab-audio-http-")
  );
  const presetDirectory = path.join(directory, "preset-audio");
  writePreset(presetDirectory, "en", "bbbbbbbbbbbb");
  fs.writeFileSync(
    path.join(presetDirectory, "manifest.json"),
    JSON.stringify({
      version: 1,
      formats: ["mp3", "ogg"],
      zh: {},
      en: { apple: "bbbbbbbbbbbb" }
    })
  );
  const server = await startServer({
    directory,
    prefix: "xiaoan-vocab-audio-http-",
    env: {
      VOCAB_AUDIO_DIR: presetDirectory,
      VOCAB_AUDIO_PRIVATE_DIR: path.join(directory, "private-audio"),
      VOCAB_AUDIO_GENERATION_ENABLED: "false"
    }
  });
  try {
    const created = await fetch(`${server.baseUrl}/api/vocab/textbooks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "HTTP 音频词书",
        grade: 6,
        semester: "upper"
      })
    });
    assert.equal(created.status, 201);
    const book = await jsonBody(created);

    const imported = await fetch(
      `${server.baseUrl}/api/vocab/textbooks/${book.id}/import`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: [
            "单词,音标,中文含义",
            "apple,/ˈæpəl/,苹果",
            "onlygenerated,/ˈoʊnli/,仅生成"
          ].join("\n")
        })
      }
    );
    assert.equal(imported.status, 200);
    assert.equal((await jsonBody(imported)).failed, 0);

    const summaryResponse = await fetch(
      `${server.baseUrl}/api/vocab/textbooks/${book.id}/audio-summary`
    );
    assert.equal(summaryResponse.status, 200);
    const summary = await jsonBody(summaryResponse);
    assert.equal(summary.generationAvailable, false);
    assert.equal(summary.total, 2);
    assert.equal(summary.ready, 1);
    assert.equal(summary.missing, 1);

    const startResponse = await fetch(
      `${server.baseUrl}/api/vocab/textbooks/${book.id}/audio-jobs`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "missing" })
      }
    );
    assert.equal(startResponse.status, 503);
    assert.equal(
      (await jsonBody(startResponse)).code,
      "VOCAB_AUDIO_GENERATION_UNAVAILABLE"
    );

    const audioResponse = await fetch(
      `${server.baseUrl}/api/vocab/audio?subject=english&term=apple&format=mp3&textbookId=${book.id}`
    );
    assert.equal(audioResponse.status, 200);
    assert.equal(
      audioResponse.headers.get("cache-control"),
      "private, no-store, no-transform"
    );
    assert.deepEqual(Buffer.from(await audioResponse.arrayBuffer()), MP3_BYTES);

    const missingResponse = await fetch(
      `${server.baseUrl}/api/vocab/audio?subject=english&term=onlygenerated&format=mp3`
    );
    assert.equal(missingResponse.status, 404);
    const invalidBookResponse = await fetch(
      `${server.baseUrl}/api/vocab/audio?subject=english&term=apple&textbookId=invalid`
    );
    assert.equal(invalidBookResponse.status, 400);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
