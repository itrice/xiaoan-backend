#!/usr/bin/env python3
"""Generate the pre-built neural TTS pack for 字词园地.

Dev-time only; the app never invokes Python or edge-tts at runtime.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import sys
import subprocess
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
CATALOGS = {
    "zh": ROOT / "data" / "vocab" / "pep-zh-6-upper.json",
    "en": ROOT / "data" / "vocab" / "pep-en-6-upper.json",
}
OUTPUT_ROOT = Path(
    os.environ.get("VOCAB_AUDIO_DIR", ROOT / "data" / "vocab-audio")
).expanduser().resolve()
MANIFEST_PATH = OUTPUT_ROOT / "manifest.json"
VOICES = {
    "zh": "zh-CN-XiaoxiaoNeural",
    "en": "en-US-AriaNeural",
}
RATE = "-12%"
SIZE_LIMIT_BYTES = 20 * 1024 * 1024

# Polyphone fixes can be added as {"original-key": "spoken text"}.
OVERRIDES: dict[str, str] = {}


def normalize_key(bucket: str, value: str) -> str:
    text = str(value or "").strip()
    return text.lower() if bucket == "en" else text


def collect_entries(bucket: str, path: Path) -> set[str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    keys: set[str] = set()
    for textbook in data.get("textbooks", []):
        for unit in textbook.get("units", []):
            for entry in unit.get("entries", []):
                raw = entry.get("term") or entry.get("word") or ""
                key = normalize_key(bucket, raw)
                if key:
                    keys.add(key)
                if bucket == "zh":
                    group_word = entry.get("dictationWord") or entry.get(
                        "dictation_word"
                    )
                    group_key = normalize_key(bucket, group_word or "")
                    if group_key:
                        keys.add(group_key)
    return keys


def audio_hash(bucket: str, key: str) -> str:
    return hashlib.sha1(f"{bucket}:{key}".encode("utf-8")).hexdigest()[:12]


def audio_path(bucket: str, key: str) -> Path:
    return OUTPUT_ROOT / bucket / f"{audio_hash(bucket, key)}.mp3"


async def synth_one(
    bucket: str,
    key: str,
    path: Path,
    semaphore: asyncio.Semaphore,
) -> tuple[str, str | None]:
    async with semaphore:
        text = OVERRIDES.get(key, key)
        tmp = path.with_suffix(".mp3.part")
        for attempt in range(1, 5):
            try:
                communicate = edge_tts.Communicate(text, VOICES[bucket], rate=RATE)
                await communicate.save(str(tmp))
                if not tmp.exists() or tmp.stat().st_size == 0:
                    raise RuntimeError("edge-tts produced an empty file")
                tmp.replace(path)
                return ("added", None)
            except Exception as exc:  # network/HTTP failures are retried
                tmp.unlink(missing_ok=True)
                if attempt == 4:
                    return ("failed", f"{bucket}:{key}: {exc}")
                await asyncio.sleep(1.5 * attempt)
        return ("failed", f"{bucket}:{key}: unknown error")


async def run(force: bool, concurrency: int, skip_ogg: bool) -> int:
    buckets = {bucket: collect_entries(bucket, path) for bucket, path in CATALOGS.items()}
    for bucket in buckets:
        (OUTPUT_ROOT / bucket).mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, str, Path]] = []
    skipped = 0
    for bucket, keys in buckets.items():
        for key in sorted(keys):
            path = audio_path(bucket, key)
            if not force and path.exists() and path.stat().st_size > 0:
                skipped += 1
                continue
            jobs.append((bucket, key, path))

    print(
        f"entries: zh={len(buckets['zh'])} en={len(buckets['en'])} "
        f"| existing={skipped} to_generate={len(jobs)}",
        flush=True,
    )
    added = 0
    failures: list[str] = []
    if jobs:
        semaphore = asyncio.Semaphore(max(1, concurrency))
        tasks = [synth_one(bucket, key, path, semaphore) for bucket, key, path in jobs]
        for index, task in enumerate(asyncio.as_completed(tasks), start=1):
            status, error = await task
            if status == "added":
                added += 1
            else:
                failures.append(error or "unknown failure")
            if index % 25 == 0 or index == len(tasks):
                print(
                    f"progress: {index}/{len(tasks)} "
                    f"(added={added} failed={len(failures)})",
                    flush=True,
                )

    manifest: dict[str, object] = {
        "version": 1,
        "formats": ["mp3"] if skip_ogg else ["mp3", "ogg"],
    }
    for bucket, keys in buckets.items():
        rows: dict[str, str] = {}
        for key in sorted(keys):
            path = audio_path(bucket, key)
            if path.exists() and path.stat().st_size > 0:
                rows[key] = audio_hash(bucket, key)
        manifest[bucket] = rows

    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    total_bytes = sum(
        path.stat().st_size for path in OUTPUT_ROOT.rglob("*.mp3") if path.is_file()
    )
    print(
        f"done: added={added} skipped={skipped} failed={len(failures)} "
        f"| mp3_total={total_bytes / 1024 / 1024:.2f} MiB "
        f"| manifest={MANIFEST_PATH.relative_to(ROOT)}",
        flush=True,
    )
    for failure in failures[:20]:
        print(f"FAILED {failure}", file=sys.stderr)
    if total_bytes > SIZE_LIMIT_BYTES:
        print(
            f"ERROR: mp3 pack exceeds {SIZE_LIMIT_BYTES // 1024 // 1024} MiB; stop before commit.",
            file=sys.stderr,
        )
        return 2
    if not skip_ogg:
        ogg_script = ROOT / "scripts" / "generate-vocab-ogg.py"
        converted = subprocess.run(
            [
                sys.executable,
                str(ogg_script),
                "--concurrency",
                str(max(1, concurrency)),
            ],
            check=False,
        )
        if converted.returncode != 0:
            return converted.returncode
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--force",
        action="store_true",
        help="regenerate files even when the target mp3 already exists",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=4,
        help="parallel edge-tts requests (default: 4)",
    )
    parser.add_argument(
        "--skip-ogg",
        action="store_true",
        help="only generate MP3 files; do not create the Ogg Opus pack",
    )
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    return asyncio.run(run(args.force, args.concurrency, args.skip_ogg))


if __name__ == "__main__":
    raise SystemExit(main())
