import fs from "node:fs/promises";
import path from "node:path";

const AUDIO_BUCKETS = Object.freeze({
  chinese: "zh",
  english: "en"
});
const AUDIO_HASH_PATTERN = /^[0-9a-f]{12}$/;

function normalizeTerm(subject, value) {
  const text = String(value || "").trim();
  return subject === "english" ? text.toLowerCase() : text;
}

export class VocabAudioCatalog {
  constructor({ rootDir }) {
    this.rootDir = rootDir;
    this.manifestPath = path.join(rootDir, "manifest.json");
    this.manifestPromise = null;
    this.manifestSignature = null;
    this.cachedManifest = null;
  }

  async manifest() {
    const stats = await fs.stat(this.manifestPath);
    const signature = `${stats.mtimeMs}:${stats.size}`;
    if (this.cachedManifest && this.manifestSignature === signature) {
      return this.cachedManifest;
    }
    if (!this.manifestPromise) {
      this.manifestPromise = fs
        .readFile(this.manifestPath, "utf8")
        .then(JSON.parse)
        .then((manifest) => {
          this.cachedManifest = manifest;
          this.manifestSignature = signature;
          return manifest;
        })
        .finally(() => {
          this.manifestPromise = null;
        });
    }
    return this.manifestPromise;
  }

  async resolve(subject, term, format = "ogg") {
    const bucket = AUDIO_BUCKETS[subject];
    const key = normalizeTerm(subject, term);
    if (!bucket || !key || !["mp3", "ogg"].includes(format)) return null;
    const manifest = await this.manifest();
    const hash = manifest?.[bucket]?.[key];
    if (!AUDIO_HASH_PATTERN.test(String(hash || ""))) return null;
    const filePath = path.join(this.rootDir, bucket, `${hash}.${format}`);
    try {
      const stats = await fs.stat(filePath);
      if (!stats.isFile()) return null;
      return {
        path: filePath,
        size: stats.size,
        hash,
        bucket,
        format,
        contentType:
          format === "ogg" ? "audio/ogg; codecs=opus" : "audio/mpeg"
      };
    } catch {
      return null;
    }
  }
}
