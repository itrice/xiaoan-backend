#!/usr/bin/env python3
"""Generate the pre-built independent word audio pack for 字词园地.

Offline operation only; the app never invokes Python or TTS at runtime.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import sys
import subprocess
import tempfile
from pathlib import Path
from typing import Any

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
SLASH_HASH_NAMESPACE = "slash-v1:"
SLASH_PAUSE_SECONDS = 0.16
SEGMENT_EDGE_PADDING_SECONDS = 0.04
SILENCE_THRESHOLD = "-45dB"
MP3_SAMPLE_RATE = 24000
MP3_CHANNELS = 1
MP3_BITRATE = "48k"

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
    namespace = (
        SLASH_HASH_NAMESPACE if bucket == "en" and "/" in key else ""
    )
    return hashlib.sha1(
        f"{bucket}:{namespace}{key}".encode("utf-8")
    ).hexdigest()[:12]


def audio_path(bucket: str, key: str) -> Path:
    return OUTPUT_ROOT / bucket / f"{audio_hash(bucket, key)}.mp3"


def resolve_ffmpeg() -> str:
    candidate = os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg")
    if not candidate:
        raise RuntimeError("ffmpeg with libmp3lame support is required")
    return candidate


def spoken_segments(text: str) -> list[str]:
    segments = [
        segment.strip()
        for segment in text.split("/")
        if segment.strip()
    ]
    if not segments:
        raise ValueError(f"词条 {text!r} 没有可朗读片段")
    return segments


def merge_mp3_segments(
    ffmpeg: str,
    segment_paths: list[Path],
    target: Path,
    pause_seconds: float = SLASH_PAUSE_SECONDS,
) -> None:
    if len(segment_paths) < 2:
        raise ValueError("斜杠词条至少需要两个有效片段")
    inputs: list[str] = []
    filters: list[str] = []
    sequence: list[str] = []
    for index, path in enumerate(segment_paths):
        inputs.extend(["-i", str(path)])
        filters.append(
            f"[{index}:a]"
            f"silenceremove=start_periods=1:"
            f"start_threshold={SILENCE_THRESHOLD}:"
            f"start_silence={SEGMENT_EDGE_PADDING_SECONDS},"
            f"areverse,"
            f"silenceremove=start_periods=1:"
            f"start_threshold={SILENCE_THRESHOLD}:"
            f"start_silence={SEGMENT_EDGE_PADDING_SECONDS},"
            f"areverse,asetpts=PTS-STARTPTS[voice{index}]"
        )
        sequence.append(f"[voice{index}]")
        if index < len(segment_paths) - 1:
            filters.append(
                f"anullsrc=r={MP3_SAMPLE_RATE}:cl=mono,"
                f"atrim=duration={pause_seconds},"
                f"asetpts=PTS-STARTPTS[silence{index}]"
            )
            sequence.append(f"[silence{index}]")
    filters.append(
        f"{''.join(sequence)}concat=n={len(sequence)}:v=0:a=1[out]"
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        *inputs,
        "-filter_complex",
        ";".join(filters),
        "-map",
        "[out]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        MP3_BITRATE,
        "-ar",
        str(MP3_SAMPLE_RATE),
        "-ac",
        str(MP3_CHANNELS),
        "-f",
        "mp3",
        str(target),
    ]
    completed = subprocess.run(
        command,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=False,
    )
    if (
        completed.returncode != 0
        or not target.is_file()
        or target.stat().st_size == 0
    ):
        detail = completed.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(detail or "ffmpeg merge failed")


async def synthesize_text(
    bucket: str,
    text: str,
    key: str,
    path: Path,
    semaphore: asyncio.Semaphore,
) -> tuple[str, str | None]:
    async with semaphore:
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


async def synth_one(
    bucket: str,
    key: str,
    path: Path,
    semaphore: asyncio.Semaphore,
    ffmpeg: str | None,
) -> tuple[str, str | None]:
    text = OVERRIDES.get(key, key)
    if bucket != "en" or "/" not in text:
        return await synthesize_text(bucket, text, key, path, semaphore)
    try:
        if not ffmpeg:
            raise RuntimeError("ffmpeg is required for slash terms")
        segments = spoken_segments(text)
        with tempfile.TemporaryDirectory(prefix="vocab-audio-slash-") as directory:
            part_paths: list[Path] = []
            for index, segment in enumerate(segments):
                part_path = Path(directory) / f"{index}.mp3"
                status, error = await synthesize_text(
                    bucket,
                    segment,
                    f"{key}/{segment}",
                    part_path,
                    semaphore,
                )
                if status != "added":
                    return "failed", error
                part_paths.append(part_path)
            merged_tmp = path.with_suffix(".mp3.part")
            try:
                merge_mp3_segments(ffmpeg, part_paths, merged_tmp)
                merged_tmp.replace(path)
            finally:
                merged_tmp.unlink(missing_ok=True)
        return ("added", None)
    except Exception as exc:
        return ("failed", f"{bucket}:{key}: {exc}")


def load_keys_file(path: Path) -> dict[str, set[str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("keys file must be a JSON object")
    result: dict[str, set[str]] = {}
    for bucket in ("zh", "en"):
        values = data.get(bucket, [])
        if not isinstance(values, list):
            raise ValueError(f"keys file '{bucket}' must be an array")
        result[bucket] = {
            normalize_key(bucket, str(value))
            for value in values
            if str(value).strip()
        }
    return result


def load_manifest_base(path: Path) -> dict:
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("manifest base must be a JSON object")
    return data


async def run(
    force: bool,
    concurrency: int,
    skip_ogg: bool,
    keys_file: Path | None = None,
    manifest_base: Path | None = None,
) -> int:
    buckets = (
        load_keys_file(keys_file)
        if keys_file
        else {
            bucket: collect_entries(bucket, path)
            for bucket, path in CATALOGS.items()
        }
    )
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
    ffmpeg = None
    if any(
        bucket == "en" and "/" in OVERRIDES.get(key, key)
        for bucket, key, _ in jobs
    ):
        try:
            ffmpeg = resolve_ffmpeg()
        except RuntimeError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
    added = 0
    failures: list[str] = []
    if jobs:
        semaphore = asyncio.Semaphore(max(1, concurrency))
        tasks = [
            synth_one(bucket, key, path, semaphore, ffmpeg)
            for bucket, key, path in jobs
        ]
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

    base_path = manifest_base
    if base_path is None and MANIFEST_PATH.is_file():
        base_path = MANIFEST_PATH
    base_manifest = load_manifest_base(base_path) if base_path else {}
    manifest: dict[str, Any] = {
        "version": 1,
        "formats": ["mp3"] if skip_ogg else ["mp3", "ogg"],
        "zh": dict(base_manifest.get("zh") or {}),
        "en": dict(base_manifest.get("en") or {}),
    }
    for bucket, keys in buckets.items():
        for key in sorted(keys):
            path = audio_path(bucket, key)
            if path.exists() and path.stat().st_size > 0:
                manifest[bucket][key] = audio_hash(bucket, key)

    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    total_bytes = sum(
        path.stat().st_size for path in OUTPUT_ROOT.rglob("*.mp3") if path.is_file()
    )
    manifest_display = (
        MANIFEST_PATH.relative_to(ROOT)
        if MANIFEST_PATH.is_relative_to(ROOT)
        else MANIFEST_PATH
    )
    print(
        f"done: added={added} skipped={skipped} failed={len(failures)} "
        f"| mp3_total={total_bytes / 1024 / 1024:.2f} MiB "
        f"| manifest={manifest_display}",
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
                *(["--keys-file", str(keys_file)] if keys_file else []),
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
    parser.add_argument(
        "--keys-file",
        type=Path,
        help=(
            "JSON file with zh/en arrays; when provided only these keys are "
            "generated instead of scanning built-in catalogs"
        ),
    )
    parser.add_argument(
        "--manifest-base",
        type=Path,
        help=(
            "existing manifest JSON to merge into output without dropping "
            "entries generated elsewhere"
        ),
    )
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    return asyncio.run(
        run(
            args.force,
            args.concurrency,
            args.skip_ogg,
            args.keys_file.expanduser().resolve()
            if args.keys_file
            else None,
            args.manifest_base.expanduser().resolve()
            if args.manifest_base
            else None,
        )
    )


if __name__ == "__main__":
    raise SystemExit(main())
