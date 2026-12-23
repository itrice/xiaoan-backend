import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VocabAudioCatalog } from "../src/vocab/audio.js";

test("音频清单更新后无需重启即可解析新增词条", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "xiaoan-vocab-audio-")
  );
  try {
    const zhDirectory = path.join(directory, "zh");
    fs.mkdirSync(zhDirectory);
    fs.writeFileSync(path.join(zhDirectory, "abc123456789.mp3"), "audio");
    fs.writeFileSync(path.join(zhDirectory, "def123456789.mp3"), "audio");
    const manifestPath = path.join(directory, "manifest.json");
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        version: 1,
        formats: ["mp3"],
        zh: { 山: "abc123456789" },
        en: {}
      })
    );

    const catalog = new VocabAudioCatalog({ rootDir: directory });
    assert.ok(await catalog.resolve("chinese", "山", "mp3"));
    assert.equal(await catalog.resolve("chinese", "水", "mp3"), null);

    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        version: 1,
        formats: ["mp3"],
        zh: { 山: "abc123456789", 水: "def123456789" },
        en: {}
      })
    );
    const added = await catalog.resolve("chinese", "水", "mp3");
    assert.equal(added?.hash, "def123456789");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
