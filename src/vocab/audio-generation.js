import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const FORMAT_INFO = Object.freeze({
  mp3: { contentType: "audio/mpeg", extension: "mp3" },
  ogg: { contentType: "audio/ogg; codecs=opus", extension: "ogg" }
});
const MAX_PROVIDER_BYTES = 8 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const MIN_AUDIO_BYTES = 64;
const EDGE_TTS_SCRIPT_PATH = fileURLToPath(
  new URL("../../scripts/vocab-audio-edge-tts.py", import.meta.url)
);
const EDGE_VOICE_PATTERN = /^[A-Za-z0-9-]+Neural$/;
const EDGE_RATE_PATTERN = /^[+-]\d{1,3}%$/;

export class VocabAudioGenerationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "VocabAudioGenerationError";
    this.status = status;
    this.code = code;
  }
}

function fail(status, code, message) {
  throw new VocabAudioGenerationError(status, code, message);
}

function timestamp(now) {
  return now().toISOString();
}

function normalizeEnglishTerm(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function safeFamilyId(value) {
  const familyId = Number(value);
  if (!Number.isInteger(familyId) || familyId <= 0) {
    fail(401, "VOCAB_AUDIO_FAMILY_REQUIRED", "需要有效的家庭身份");
  }
  return familyId;
}

function safeTextbookId(value) {
  const textbookId = Number(value);
  if (!Number.isInteger(textbookId) || textbookId <= 0) {
    fail(404, "VOCAB_WORDBOOK_NOT_FOUND", "没有找到这本词书");
  }
  return textbookId;
}

function isMp3(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
  if (buffer.subarray(0, 3).toString("ascii") === "ID3") return true;
  return buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
}

function isOggOpus(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_AUDIO_BYTES) {
    return false;
  }
  if (buffer.subarray(0, 4).toString("ascii") !== "OggS") return false;
  return buffer
    .subarray(0, Math.min(buffer.length, 2048))
    .includes(Buffer.from("OpusHead", "ascii"));
}

function assertAudioPayload(format, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < MIN_AUDIO_BYTES) {
    fail(422, "VOCAB_AUDIO_FILE_INVALID", "音频文件无效或过短");
  }
  if (bytes.length > MAX_OUTPUT_BYTES) {
    fail(422, "VOCAB_AUDIO_FILE_TOO_LARGE", "音频文件超过大小限制");
  }
  if (format === "mp3" && !isMp3(bytes)) {
    fail(422, "VOCAB_AUDIO_MP3_INVALID", "MP3 音频格式无效");
  }
  if (format === "ogg" && !isOggOpus(bytes)) {
    fail(422, "VOCAB_AUDIO_OGG_INVALID", "OGG/Opus 音频格式无效");
  }
}

function readSecretFile(filePath) {
  const resolved = String(filePath || "").trim();
  if (!resolved) return "";
  try {
    return fs.readFileSync(resolved, "utf8").trim();
  } catch {
    throw new VocabAudioGenerationError(
      503,
      "VOCAB_AUDIO_SECRET_UNAVAILABLE",
      "音频生成凭据文件不可读"
    );
  }
}

export function createHttpVocabAudioProvider(env = process.env) {
  const url = String(env.VOCAB_AUDIO_PROVIDER_URL || "").trim();
  if (!url) return null;
  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) return null;

  const timeoutMs = Number(env.VOCAB_AUDIO_PROVIDER_TIMEOUT_MS || 20_000);
  const voices = {
    english:
      String(env.VOCAB_AUDIO_VOICE_EN || "").trim() || "en-US-AriaNeural",
    chinese:
      String(env.VOCAB_AUDIO_VOICE_ZH || "").trim() || "zh-CN-XiaoxiaoNeural"
  };
  let token = "";
  if (String(env.VOCAB_AUDIO_PROVIDER_TOKEN_FILE || "").trim()) {
    try {
      token = readSecretFile(env.VOCAB_AUDIO_PROVIDER_TOKEN_FILE);
    } catch {
      return null;
    }
  }

  return {
    name: String(env.VOCAB_AUDIO_PROVIDER_NAME || "configured-http").trim(),
    async isAvailable() {
      return true;
    },
    async synthesize({ subject, text }) {
      const voice = subject === "english" ? voices.english : voices.chinese;
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : 20_000
      );
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: JSON.stringify({
            subject,
            language: subject === "english" ? "en" : "zh",
            text,
            voice
          }),
          signal: controller.signal
        });
        if (!response.ok) {
          fail(
            502,
            "VOCAB_AUDIO_PROVIDER_FAILED",
            "音频生成服务暂不可用"
          );
        }
        const declaredSize = Number(response.headers.get("content-length"));
        if (Number.isFinite(declaredSize) && declaredSize > MAX_PROVIDER_BYTES) {
          fail(
            422,
            "VOCAB_AUDIO_PROVIDER_TOO_LARGE",
            "音频生成结果超过大小限制"
          );
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > MAX_PROVIDER_BYTES) {
          fail(
            422,
            "VOCAB_AUDIO_PROVIDER_TOO_LARGE",
            "音频生成结果无效或过大"
          );
        }
        return bytes;
      } catch (error) {
        if (error instanceof VocabAudioGenerationError) throw error;
        fail(502, "VOCAB_AUDIO_PROVIDER_FAILED", "音频生成服务暂不可用");
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

function boundedInteger(value, fallback, minimum, maximum) {
  if (String(value ?? "").trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

function edgeVoice(env, subject) {
  const key =
    subject === "english"
      ? "VOCAB_AUDIO_VOICE_EN"
      : "VOCAB_AUDIO_VOICE_ZH";
  const configured = String(env[key] || "").trim();
  if (configured && EDGE_VOICE_PATTERN.test(configured)) {
    return configured;
  }
  return subject === "english"
    ? "en-US-AriaNeural"
    : "zh-CN-XiaoxiaoNeural";
}

function edgeRate(env) {
  const configured = String(env.VOCAB_AUDIO_EDGE_RATE || "").trim();
  return EDGE_RATE_PATTERN.test(configured) ? configured : "-12%";
}

function edgePythonAvailable(command) {
  return new Promise((resolve) => {
    execFile(
      command,
      ["-c", "import edge_tts"],
      {
        timeout: 5_000,
        windowsHide: true,
        maxBuffer: 64 * 1024
      },
      (error) => resolve(!error)
    );
  });
}

function runEdgeTtsProcess(command, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, [EDGE_TTS_SCRIPT_PATH], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true
      });
    } catch {
      reject(new Error("Edge TTS process unavailable"));
      return;
    }
    const chunks = [];
    let bytesRead = 0;
    let settled = false;
    let timer = null;

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      callback(value);
    };
    child.once("error", () => {
      finish(reject, new Error("Edge TTS process unavailable"));
    });
    child.stderr.resume();
    child.stdout.on("data", (chunk) => {
      bytesRead += chunk.length;
      if (bytesRead > MAX_PROVIDER_BYTES) {
        child.kill();
        finish(reject, new Error("Edge TTS output too large"));
        return;
      }
      chunks.push(chunk);
    });
    child.once("close", (code) => {
      if (code === 0) {
        finish(resolve, Buffer.concat(chunks));
      } else {
        finish(reject, new Error("Edge TTS synthesis failed"));
      }
    });
    timer = setTimeout(() => {
      child.kill();
      finish(reject, new Error("Edge TTS synthesis timed out"));
    }, timeoutMs);
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(payload), "utf8");
  });
}

export function createEdgeVocabAudioProvider(
  env = process.env,
  {
    checkAvailability = edgePythonAvailable,
    execute = runEdgeTtsProcess
  } = {}
) {
  const configuredPython = String(
    env.VOCAB_AUDIO_PYTHON_PATH || ""
  ).trim();
  const pythonCandidates = configuredPython
    ? [configuredPython]
    : process.platform === "win32"
      ? ["python", "python3"]
      : ["python3", "python"];
  const timeoutMs = boundedInteger(
    env.VOCAB_AUDIO_PROVIDER_TIMEOUT_MS,
    20_000,
    1_000,
    120_000
  );
  const retries = boundedInteger(env.VOCAB_AUDIO_EDGE_RETRIES, 3, 1, 5);
  let pythonCommand = "";

  async function isAvailable() {
    if (!fs.existsSync(EDGE_TTS_SCRIPT_PATH)) {
      pythonCommand = "";
      return false;
    }
    for (const candidate of pythonCandidates) {
      if (await checkAvailability(candidate)) {
        pythonCommand = candidate;
        return true;
      }
    }
    pythonCommand = "";
    return false;
  }

  return {
    name: "edge-tts",
    isAvailable,
    async synthesize({ subject, text }) {
      if (!pythonCommand && !(await isAvailable())) {
        fail(503, "VOCAB_AUDIO_PROVIDER_UNAVAILABLE", "音频生成服务不可用");
      }
      const normalized = String(text || "").trim();
      if (!normalized || normalized.length > 100) {
        fail(422, "VOCAB_AUDIO_PROVIDER_TEXT_INVALID", "音频生成词条无效");
      }
      const payload = {
        subject,
        language: subject === "english" ? "en" : "zh",
        text: normalized,
        voice: edgeVoice(env, subject),
        rate: edgeRate(env)
      };

      for (let attempt = 1; attempt <= retries; attempt += 1) {
        try {
          const bytes = await execute(pythonCommand, payload, timeoutMs);
          if (!Buffer.isBuffer(bytes) || !bytes.length) {
            fail(422, "VOCAB_AUDIO_PROVIDER_INVALID", "音频生成结果无效");
          }
          if (bytes.length > MAX_PROVIDER_BYTES) {
            fail(
              422,
              "VOCAB_AUDIO_PROVIDER_TOO_LARGE",
              "音频生成结果超过大小限制"
            );
          }
          if (!isMp3(bytes)) {
            throw new Error("Edge TTS returned invalid MP3");
          }
          return bytes;
        } catch (error) {
          if (error instanceof VocabAudioGenerationError) throw error;
          if (attempt < retries) {
            await new Promise((resolve) =>
              setTimeout(resolve, 400 * attempt)
            );
          }
        }
      }
      fail(502, "VOCAB_AUDIO_PROVIDER_FAILED", "音频生成服务暂不可用");
    }
  };
}

function runExecutable(command, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
  });
}

function ffmpegAvailable(command) {
  return new Promise((resolve) => {
    execFile(
      command,
      ["-version"],
      { timeout: 5_000, windowsHide: true },
      (error) => resolve(!error)
    );
  });
}

export function createFfmpegVocabAudioTranscoder(env = process.env) {
  const command = String(env.FFMPEG_PATH || "ffmpeg").trim();
  if (!command) return null;

  return {
    command,
    async isAvailable() {
      return ffmpegAvailable(command);
    },
    async transcode(sourceBytes) {
      const directory = await fsPromises.mkdtemp(
        path.join(os.tmpdir(), "xiaoan-vocab-audio-")
      );
      const sourcePath = path.join(directory, "source.audio");
      const mp3Path = path.join(directory, "output.mp3");
      const oggPath = path.join(directory, "output.ogg");
      try {
        await fsPromises.writeFile(sourcePath, sourceBytes);
        await runExecutable(command, [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          sourcePath,
          "-vn",
          "-map_metadata",
          "-1",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "48k",
          "-ar",
          "24000",
          "-ac",
          "1",
          "-f",
          "mp3",
          mp3Path
        ]);
        await runExecutable(command, [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          sourcePath,
          "-vn",
          "-map_metadata",
          "-1",
          "-c:a",
          "libopus",
          "-b:a",
          "32k",
          "-ar",
          "16000",
          "-ac",
          "1",
          "-f",
          "ogg",
          oggPath
        ]);
        const mp3 = await fsPromises.readFile(mp3Path);
        const ogg = await fsPromises.readFile(oggPath);
        assertAudioPayload("mp3", mp3);
        assertAudioPayload("ogg", ogg);
        return { mp3, ogg };
      } catch (error) {
        if (error instanceof VocabAudioGenerationError) throw error;
        fail(422, "VOCAB_AUDIO_TRANSCODE_FAILED", "音频转码失败");
      } finally {
        await fsPromises.rm(directory, { recursive: true, force: true });
      }
    }
  };
}

export async function createVocabAudioGenerationRuntime(env = process.env) {
  const enabled =
    String(env.VOCAB_AUDIO_GENERATION_ENABLED || "").trim().toLowerCase() ===
    "true";
  if (!enabled) return { provider: null, transcoder: null };
  const requestedProvider = String(
    env.VOCAB_AUDIO_PROVIDER || "auto"
  )
    .trim()
    .toLowerCase();
  const hasHttpProvider = Boolean(
    String(env.VOCAB_AUDIO_PROVIDER_URL || "").trim()
  );
  let provider = null;
  if (
    requestedProvider === "http" ||
    (requestedProvider === "auto" && hasHttpProvider)
  ) {
    provider = createHttpVocabAudioProvider(env);
  } else if (
    requestedProvider === "edge" ||
    (requestedProvider === "auto" && !hasHttpProvider)
  ) {
    provider = createEdgeVocabAudioProvider(env);
  }
  const transcoder = createFfmpegVocabAudioTranscoder(env);
  if (
    !provider ||
    !(await provider.isAvailable()) ||
    !transcoder ||
    !(await transcoder.isAvailable())
  ) {
    return { provider: null, transcoder: null };
  }
  return { provider, transcoder };
}

export function createVocabAudioGenerationService({
  db,
  catalog,
  privateDir,
  provider = null,
  transcoder = null,
  logger = console,
  now = () => new Date(),
  idFactory = (prefix) => `${prefix}_${randomUUID().replaceAll("-", "")}`
}) {
  if (!db || !catalog || !privateDir) {
    throw new TypeError("词书音频服务缺少数据库、预置音频或私有目录");
  }
  const storageRoot = path.resolve(privateDir);
  fs.mkdirSync(storageRoot, { recursive: true });
  const generationAvailable = Boolean(provider && transcoder);
  const runningJobs = new Map();
  const cancelledJobs = new Set();

  function log(level, fields) {
    const safe = {
      component: "vocab_audio_job",
      jobId: fields.jobId || "",
      textbookId: fields.textbookId || null,
      familyId: fields.familyId || null,
      progress: fields.progress ?? null,
      total: fields.total ?? null,
      result: fields.result || ""
    };
    logger[level]?.(JSON.stringify(safe));
  }

  function bookRow(textbookId) {
    return db
      .prepare(
        `SELECT id, subject, display_name AS name, source_key
         FROM textbooks
         WHERE id = ?`
      )
      .get(textbookId);
  }

  function requireEditableWordbook(textbookIdValue) {
    const textbookId = safeTextbookId(textbookIdValue);
    const book = bookRow(textbookId);
    if (!book || book.subject !== "english") {
      fail(404, "VOCAB_WORDBOOK_NOT_FOUND", "没有找到这本英语词书");
    }
    if (!String(book.source_key || "").startsWith("vocab-wordbook:")) {
      fail(
        409,
        "VOCAB_AUDIO_WORDBOOK_ONLY",
        "公共教材不使用家庭音频生成"
      );
    }
    return book;
  }

  function wordsForBook(textbookId) {
    const rows = db
      .prepare(
        `SELECT e.term
         FROM en_occurrences o
         JOIN en_terms e ON e.id = o.term_id
         WHERE o.textbook_id = ?
         ORDER BY o.position, o.id`
      )
      .all(textbookId);
    const unique = new Map();
    for (const row of rows) {
      const term = normalizeEnglishTerm(row.term);
      if (!term || term.length > 100 || unique.has(term)) continue;
      unique.set(term, term);
    }
    return [...unique.values()];
  }

  function storagePath(key) {
    const relative = String(key || "").replaceAll("\\", "/");
    if (!relative || relative.startsWith("/") || relative.includes("..")) {
      return null;
    }
    const resolved = path.resolve(storageRoot, relative);
    return resolved.startsWith(`${storageRoot}${path.sep}`) ? resolved : null;
  }

  function fileMatches(filePath, expectedSize) {
    if (!filePath) return false;
    try {
      const stats = fs.statSync(filePath);
      return (
        stats.isFile() &&
        stats.size > 0 &&
        (!expectedSize || stats.size === Number(expectedSize))
      );
    } catch {
      return false;
    }
  }

  function assetRow({ familyId, subject, term, textbookId = null }) {
    const key = normalizeEnglishTerm(term);
    if (!key) return null;
    const parameters = [familyId, subject, key];
    let clause = "";
    if (textbookId) {
      clause = "AND textbook_id = ?";
      parameters.push(Number(textbookId));
    }
    return (
      db
        .prepare(
          `SELECT family_id, textbook_id, subject, term_key, reading_text,
                  mp3_storage_key, mp3_size, ogg_storage_key, ogg_size,
                  updated_at
           FROM vocab_audio_assets
           WHERE family_id = ? AND subject = ? AND term_key = ?
             ${clause}
           ORDER BY updated_at DESC, textbook_id DESC
           LIMIT 1`
        )
        .get(...parameters) || null
    );
  }

  function generatedAssetAvailable(row) {
    if (!row) return false;
    const mp3Path = storagePath(row.mp3_storage_key);
    const oggPath = storagePath(row.ogg_storage_key);
    return (
      fileMatches(mp3Path, row.mp3_size) &&
      fileMatches(oggPath, row.ogg_size)
    );
  }

  function resolveGeneratedAudio({
    familyId,
    subject,
    term,
    format = "mp3",
    textbookId = null
  }) {
    if (!FORMAT_INFO[format] || subject !== "english") return null;
    const row = assetRow({
      familyId: safeFamilyId(familyId),
      subject,
      term,
      textbookId
    });
    if (!generatedAssetAvailable(row)) return null;
    const key =
      format === "mp3" ? row.mp3_storage_key : row.ogg_storage_key;
    const filePath = storagePath(key);
    if (!filePath) return null;
    return {
      path: filePath,
      size: Number(
        format === "mp3" ? row.mp3_size : row.ogg_size
      ),
      contentType: FORMAT_INFO[format].contentType,
      cacheControl: "private, no-store, no-transform"
    };
  }

  function resolveAudio({
    familyId,
    subject,
    term,
    format = "mp3",
    textbookId = null
  }) {
    const generated = resolveGeneratedAudio({
      familyId,
      subject,
      term,
      format,
      textbookId
    });
    if (generated) return generated;
    return catalog.resolve(subject, term, format);
  }

  function presetReady(subject, term) {
    return Boolean(catalog.resolvePresetSync(subject, term));
  }

  function generatedReady({ familyId, textbookId, subject, term }) {
    return Boolean(
      resolveGeneratedAudio({
        familyId,
        subject,
        term,
        format: "mp3",
        textbookId
      })
    );
  }

  function jobRow(jobId) {
    return (
      db
        .prepare(
          `SELECT id, family_id, textbook_id, mode, status, total, processed,
                  succeeded, failed, error_code, created_at, started_at,
                  finished_at
           FROM vocab_audio_jobs
           WHERE id = ?`
        )
        .get(jobId) || null
    );
  }

  function jobView(row) {
    if (!row) return null;
    return {
      jobId: row.id,
      textbookId: Number(row.textbook_id),
      mode: row.mode,
      status: row.status,
      total: Number(row.total),
      processed: Number(row.processed),
      succeeded: Number(row.succeeded),
      failed: Number(row.failed),
      errorCode: row.error_code || null,
      createdAt: row.created_at,
      startedAt: row.started_at || null,
      finishedAt: row.finished_at || null
    };
  }

  function latestJob({ familyId, textbookId }) {
    return db
      .prepare(
        `SELECT id, family_id, textbook_id, mode, status, total, processed,
                succeeded, failed, error_code, created_at, started_at,
                finished_at
         FROM vocab_audio_jobs
         WHERE family_id = ? AND textbook_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`
      )
      .get(familyId, textbookId);
  }

  function activeJob({ familyId, textbookId }) {
    return db
      .prepare(
        `SELECT id, family_id, textbook_id, mode, status, total, processed,
                succeeded, failed, error_code, created_at, started_at,
                finished_at
         FROM vocab_audio_jobs
         WHERE family_id = ? AND textbook_id = ?
           AND status IN ('queued', 'running')
         LIMIT 1`
      )
      .get(familyId, textbookId);
  }

  function summary({ familyId: familyIdValue, textbookId: textbookIdValue }) {
    const familyId = safeFamilyId(familyIdValue);
    const book = requireEditableWordbook(textbookIdValue);
    const words = wordsForBook(book.id);
    let ready = 0;
    for (const term of words) {
      if (
        generatedReady({
          familyId,
          textbookId: book.id,
          subject: "english",
          term
        }) ||
        presetReady("english", term)
      ) {
        ready += 1;
      }
    }
    return {
      textbookId: book.id,
      generationAvailable,
      total: words.length,
      ready,
      missing: words.length - ready,
      job: jobView(latestJob({ familyId, textbookId: book.id }))
    };
  }

  function markInterruptedJobsFailed() {
    const result = db
      .prepare(
        `UPDATE vocab_audio_jobs
         SET status = 'failed',
             error_code = 'SERVER_RESTARTED',
             finished_at = ?
         WHERE status IN ('queued', 'running')`
      )
      .run(timestamp(now));
    return Number(result.changes || 0);
  }

  function scheduleJob(jobId) {
    const promise = Promise.resolve()
      .then(() => processJob(jobId))
      .catch((error) => {
        const result =
          error instanceof VocabAudioGenerationError
            ? error.code
            : "VOCAB_AUDIO_JOB_FAILED";
        db.prepare(
          `UPDATE vocab_audio_jobs
           SET status = 'failed', error_code = ?, finished_at = ?
           WHERE id = ? AND status IN ('queued', 'running')`
        ).run(result, timestamp(now), jobId);
        log("error", {
          jobId,
          result
        });
      })
      .finally(() => {
        runningJobs.delete(jobId);
        cancelledJobs.delete(jobId);
      });
    runningJobs.set(jobId, promise);
    return promise;
  }

  function startJob({
    familyId: familyIdValue,
    textbookId: textbookIdValue,
    mode
  }) {
    if (!generationAvailable) {
      fail(
        503,
        "VOCAB_AUDIO_GENERATION_UNAVAILABLE",
        "当前环境未开启音频生成"
      );
    }
    if (!["missing", "all"].includes(mode)) {
      fail(400, "VOCAB_AUDIO_MODE_INVALID", "生成模式只能是 missing 或 all");
    }
    const familyId = safeFamilyId(familyIdValue);
    const book = requireEditableWordbook(textbookIdValue);

    let jobId = null;
    let existing = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const active = activeJob({ familyId, textbookId: book.id });
      if (active) {
        jobId = active.id;
        existing = true;
      } else {
        let targets = wordsForBook(book.id);
        if (mode === "missing") {
          targets = targets.filter(
            (term) =>
              !generatedReady({
                familyId,
                textbookId: book.id,
                subject: "english",
                term
              }) && !presetReady("english", term)
          );
        }
        if (!targets.length) {
          fail(
            409,
            "VOCAB_AUDIO_NOTHING_TO_GENERATE",
            mode === "missing"
              ? "这本词书的音频已经齐全"
              : "这本词书还没有可生成音频的单词"
          );
        }
        db.prepare(
          `DELETE FROM vocab_audio_jobs
           WHERE family_id = ? AND textbook_id = ?
             AND status IN ('completed', 'partial_failed', 'failed')`
        ).run(familyId, book.id);
        jobId = idFactory("vaj");
        db.prepare(
          `INSERT INTO vocab_audio_jobs (
             id, family_id, textbook_id, mode, status, total, processed,
             succeeded, failed, terms_json, error_code, created_at
           ) VALUES (?, ?, ?, ?, 'queued', ?, 0, 0, 0, ?, '', ?)`
        ).run(
          jobId,
          familyId,
          book.id,
          mode,
          targets.length,
          JSON.stringify(targets),
          timestamp(now)
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    if (!existing) setImmediate(() => scheduleJob(jobId));
    return {
      ...jobView(jobRow(jobId)),
      reused: existing
    };
  }

  async function publishAsset({
    familyId,
    textbookId,
    term,
    mp3,
    ogg
  }) {
    const termKey = normalizeEnglishTerm(term);
    const fileBase = `${familyId}/${createHash("sha256")
      .update(`${textbookId}\u0000${termKey}`)
      .digest("hex")
      .slice(0, 16)}-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const mp3Key = `${fileBase}.mp3`;
    const oggKey = `${fileBase}.ogg`;
    const mp3Path = storagePath(mp3Key);
    const oggPath = storagePath(oggKey);
    if (!mp3Path || !oggPath) {
      fail(500, "VOCAB_AUDIO_STORAGE_INVALID", "音频存储路径无效");
    }
    let previous = null;
    await fsPromises.mkdir(path.dirname(mp3Path), { recursive: true });
    try {
      await fsPromises.writeFile(mp3Path, mp3, { flag: "wx" });
      await fsPromises.writeFile(oggPath, ogg, { flag: "wx" });
      const current = timestamp(now);
      db.exec("BEGIN IMMEDIATE");
      try {
        previous = db
          .prepare(
            `SELECT mp3_storage_key, ogg_storage_key
             FROM vocab_audio_assets
             WHERE family_id = ? AND textbook_id = ?
               AND subject = 'english' AND term_key = ?`
          )
          .get(familyId, textbookId, termKey);
        db.prepare(
          `INSERT INTO vocab_audio_assets (
             family_id, textbook_id, subject, term_key, reading_text,
             mp3_storage_key, mp3_size, ogg_storage_key, ogg_size,
             created_at, updated_at
           ) VALUES (?, ?, 'english', ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(family_id, textbook_id, subject, term_key)
           DO UPDATE SET
             reading_text = excluded.reading_text,
             mp3_storage_key = excluded.mp3_storage_key,
             mp3_size = excluded.mp3_size,
             ogg_storage_key = excluded.ogg_storage_key,
             ogg_size = excluded.ogg_size,
             updated_at = excluded.updated_at`
        ).run(
          familyId,
          textbookId,
          termKey,
          termKey,
          mp3Key,
          mp3.length,
          oggKey,
          ogg.length,
          current,
          current
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      await Promise.all([
        fsPromises.rm(mp3Path, { force: true }),
        fsPromises.rm(oggPath, { force: true })
      ]);
      if (error instanceof VocabAudioGenerationError) throw error;
      fail(500, "VOCAB_AUDIO_STORAGE_FAILED", "音频文件保存失败");
    }

    if (previous) {
      const previousMp3 = storagePath(previous.mp3_storage_key);
      const previousOgg = storagePath(previous.ogg_storage_key);
      await Promise.all([
        previousMp3 && previousMp3 !== mp3Path
          ? fsPromises.rm(previousMp3, { force: true }).catch(() => {})
          : Promise.resolve(),
        previousOgg && previousOgg !== oggPath
          ? fsPromises.rm(previousOgg, { force: true }).catch(() => {})
          : Promise.resolve()
      ]);
    }
  }

  async function processJob(jobId) {
    const started = db
      .prepare(
        `UPDATE vocab_audio_jobs
         SET status = 'running', started_at = ?, error_code = ''
         WHERE id = ? AND status = 'queued'`
      )
      .run(timestamp(now), jobId);
    if (!started.changes) return;

    const row = db
      .prepare(
        `SELECT id, family_id, textbook_id, mode, total, terms_json
         FROM vocab_audio_jobs WHERE id = ?`
      )
      .get(jobId);
    if (!row) return;
    let terms = [];
    try {
      const parsed = JSON.parse(row.terms_json);
      terms = Array.isArray(parsed) ? parsed : [];
    } catch {
      terms = [];
    }

    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    for (const term of terms) {
      if (cancelledJobs.has(jobId)) return;
      const stillExists = db
        .prepare("SELECT 1 AS present FROM vocab_audio_jobs WHERE id = ?")
        .get(jobId);
      if (!stillExists) return;

      try {
        if (
          row.mode === "missing" &&
          (generatedReady({
            familyId: Number(row.family_id),
            textbookId: Number(row.textbook_id),
            subject: "english",
            term
          }) ||
            presetReady("english", term))
        ) {
          succeeded += 1;
        } else {
          const source = await provider.synthesize({
            subject: "english",
            text: term
          });
          if (
            !Buffer.isBuffer(source) ||
            source.length < 1 ||
            source.length > MAX_PROVIDER_BYTES
          ) {
            fail(422, "VOCAB_AUDIO_PROVIDER_INVALID", "音频生成结果无效");
          }
          const output = await transcoder.transcode(source);
          if (!output?.mp3 || !output?.ogg) {
            fail(422, "VOCAB_AUDIO_TRANSCODE_FAILED", "音频转码失败");
          }
          assertAudioPayload("mp3", output.mp3);
          assertAudioPayload("ogg", output.ogg);
          if (cancelledJobs.has(jobId)) return;
          await publishAsset({
            familyId: Number(row.family_id),
            textbookId: Number(row.textbook_id),
            term,
            mp3: output.mp3,
            ogg: output.ogg
          });
          succeeded += 1;
        }
      } catch (error) {
        failed += 1;
        const result =
          error instanceof VocabAudioGenerationError
            ? error.code
            : "VOCAB_AUDIO_ITEM_FAILED";
        log("warn", {
          jobId,
          textbookId: Number(row.textbook_id),
          familyId: Number(row.family_id),
          progress: processed + 1,
          total: Number(row.total),
          result
        });
      }

      processed += 1;
      db.prepare(
        `UPDATE vocab_audio_jobs
         SET processed = ?, succeeded = ?, failed = ?
         WHERE id = ?`
      ).run(processed, succeeded, failed, jobId);
    }

    const status =
      failed === 0 ? "completed" : succeeded > 0 ? "partial_failed" : "failed";
    const errorCode =
      status === "completed" ? "" : "VOCAB_AUDIO_ITEM_FAILED";
    db.prepare(
      `UPDATE vocab_audio_jobs
       SET status = ?, error_code = ?, finished_at = ?
       WHERE id = ?`
    ).run(status, errorCode, timestamp(now), jobId);
    log("info", {
      jobId,
      textbookId: Number(row.textbook_id),
      familyId: Number(row.family_id),
      progress: processed,
      total: Number(row.total),
      result: status
    });
  }

  async function deleteBookAudio(textbookIdValue) {
    const textbookId = safeTextbookId(textbookIdValue);
    const active = db
      .prepare(
        `SELECT id FROM vocab_audio_jobs
         WHERE textbook_id = ? AND status IN ('queued', 'running')`
      )
      .all(textbookId);
    for (const row of active) cancelledJobs.add(row.id);
    const paths = db
      .prepare(
        `SELECT mp3_storage_key, ogg_storage_key
         FROM vocab_audio_assets WHERE textbook_id = ?`
      )
      .all(textbookId)
      .flatMap((row) => [
        storagePath(row.mp3_storage_key),
        storagePath(row.ogg_storage_key)
      ])
      .filter(Boolean);
    let deleted = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      deleted = db
        .prepare("DELETE FROM vocab_audio_jobs WHERE textbook_id = ?")
        .run(textbookId).changes;
      db.prepare("DELETE FROM vocab_audio_assets WHERE textbook_id = ?").run(
        textbookId
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    await Promise.all(
      paths.map((filePath) =>
        fsPromises.rm(filePath, { force: true }).catch(() => {})
      )
    );
    return { deletedJobs: Number(deleted || 0), deletedFiles: paths.length };
  }

  async function deleteFamilyAudio(familyIdValue) {
    const familyId = safeFamilyId(familyIdValue);
    const active = db
      .prepare(
        `SELECT id FROM vocab_audio_jobs
         WHERE family_id = ? AND status IN ('queued', 'running')`
      )
      .all(familyId);
    for (const row of active) cancelledJobs.add(row.id);
    const paths = db
      .prepare(
        `SELECT mp3_storage_key, ogg_storage_key
         FROM vocab_audio_assets WHERE family_id = ?`
      )
      .all(familyId)
      .flatMap((row) => [
        storagePath(row.mp3_storage_key),
        storagePath(row.ogg_storage_key)
      ])
      .filter(Boolean);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM vocab_audio_jobs WHERE family_id = ?").run(
        familyId
      );
      db.prepare("DELETE FROM vocab_audio_assets WHERE family_id = ?").run(
        familyId
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    await Promise.all(
      paths.map((filePath) =>
        fsPromises.rm(filePath, { force: true }).catch(() => {})
      )
    );
    return { deletedFiles: paths.length };
  }

  function getJobForBook({
    familyId: familyIdValue,
    textbookId: textbookIdValue,
    jobId: jobIdValue
  }) {
    const familyId = safeFamilyId(familyIdValue);
    const textbookId = safeTextbookId(textbookIdValue);
    const jobId = String(jobIdValue || "").trim();
    if (!jobId || jobId.length > 80) {
      fail(404, "VOCAB_AUDIO_JOB_NOT_FOUND", "没有找到这次音频任务");
    }
    const row = db
      .prepare(
        `SELECT id, family_id, textbook_id, mode, status, total, processed,
                succeeded, failed, error_code, created_at, started_at,
                finished_at
         FROM vocab_audio_jobs
         WHERE id = ? AND family_id = ? AND textbook_id = ?`
      )
      .get(jobId, familyId, textbookId);
    if (!row) {
      fail(404, "VOCAB_AUDIO_JOB_NOT_FOUND", "没有找到这次音频任务");
    }
    return jobView(row);
  }

  async function waitForJob(jobId) {
    const pending = runningJobs.get(jobId);
    if (pending) await pending;
    const row = jobRow(jobId);
    if (!row) return null;
    return jobView(row);
  }

  return {
    generationAvailable,
    summary,
    startJob,
    getJob: (jobId) => jobView(jobRow(jobId)),
    getJobForBook,
    resolveAudio,
    resolveGeneratedAudio,
    deleteBookAudio,
    deleteFamilyAudio,
    markInterruptedJobsFailed,
    waitForJob
  };
}
