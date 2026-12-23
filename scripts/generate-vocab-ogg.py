#!/usr/bin/env python3
"""Convert the pre-generated vocabulary MP3 pack to mono Ogg Opus."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUTPUT_ROOT = Path(
    os.environ.get("VOCAB_AUDIO_DIR", ROOT / "data" / "vocab-audio")
).expanduser().resolve()
MANIFEST_PATH = OUTPUT_ROOT / "manifest.json"
FORMATS = ["mp3", "ogg"]


def convert_one(
    ffmpeg: str,
    bucket: str,
    audio_hash: str,
    sample_rate: int,
) -> tuple[str, str]:
    source = OUTPUT_ROOT / bucket / f"{audio_hash}.mp3"
    target = OUTPUT_ROOT / bucket / f"{audio_hash}.ogg"
    if not source.is_file() or source.stat().st_size == 0:
        return "failed", f"{bucket}/{audio_hash}: source MP3 missing"
    tmp = target.with_suffix(".ogg.part")
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-c:a",
        "libopus",
        "-b:a",
        "16k",
        "-ar",
        str(sample_rate),
        "-ac",
        "1",
        "-frame_duration",
        "60",
        "-f",
        "ogg",
        str(tmp),
    ]
    try:
        completed = subprocess.run(
            command,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            check=False,
        )
        if completed.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
            detail = completed.stderr.decode("utf-8", errors="replace").strip()
            return "failed", f"{bucket}/{audio_hash}: {detail or 'ffmpeg failed'}"
        data = tmp.read_bytes()
        if not data.startswith(b"OggS"):
            return "failed", f"{bucket}/{audio_hash}: output is not Ogg"
        head_offset = 27 + data[26]
        if not data[head_offset : head_offset + 8] == b"OpusHead":
            return "failed", f"{bucket}/{audio_hash}: output is not Ogg Opus"
        if data[head_offset + 9] != 1:
            return "failed", f"{bucket}/{audio_hash}: output is not mono"
        tmp.replace(target)
        return "converted", f"{bucket}/{audio_hash}"
    except Exception as exc:
        return "failed", f"{bucket}/{audio_hash}: {exc}"
    finally:
        tmp.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--bucket", choices=["zh", "en"])
    parser.add_argument("--sample-rate", type=int, default=16000)
    parser.add_argument("--ffmpeg")
    parser.add_argument(
        "--only-slash",
        action="store_true",
        help="only convert manifest entries whose term contains '/'",
    )
    parser.add_argument(
        "--keys-file",
        type=Path,
        help="only convert manifest entries listed in a zh/en JSON keys file",
    )
    args = parser.parse_args()

    key_filter: dict[str, set[str]] | None = None
    if args.keys_file:
        raw_keys = json.loads(args.keys_file.read_text(encoding="utf-8"))
        if not isinstance(raw_keys, dict):
            print("ERROR: keys file must be a JSON object", file=sys.stderr)
            return 2
        key_filter = {
            bucket: {
                str(value).strip()
                if bucket == "zh"
                else str(value).strip().lower()
                for value in raw_keys.get(bucket, [])
                if str(value).strip()
            }
            for bucket in ("zh", "en")
        }

    ffmpeg = (
        args.ffmpeg
        or os.environ.get("FFMPEG_PATH")
        or shutil.which("ffmpeg")
    )
    if not ffmpeg:
        print("ERROR: ffmpeg with libopus support is required", file=sys.stderr)
        return 2
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    jobs: list[tuple[str, str]] = []
    skipped = 0
    buckets = [args.bucket] if args.bucket else ["zh", "en"]
    for bucket in buckets:
        for term, audio_hash in manifest.get(bucket, {}).items():
            if key_filter is not None and term not in key_filter[bucket]:
                continue
            if args.only_slash and "/" not in term:
                continue
            target = OUTPUT_ROOT / bucket / f"{audio_hash}.ogg"
            if not args.force and target.is_file() and target.stat().st_size > 0:
                skipped += 1
                continue
            jobs.append((bucket, audio_hash))

    converted = 0
    failures: list[str] = []
    with ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
        futures = [
            pool.submit(
                convert_one,
                ffmpeg,
                bucket,
                audio_hash,
                args.sample_rate,
            )
            for bucket, audio_hash in jobs
        ]
        for index, future in enumerate(as_completed(futures), start=1):
            status, detail = future.result()
            if status == "converted":
                converted += 1
            else:
                failures.append(detail)
            if index % 25 == 0 or index == len(futures):
                print(
                    f"progress: {index}/{len(futures)} "
                    f"(converted={converted} failed={len(failures)})",
                    flush=True,
                )

    manifest["version"] = 1
    manifest["formats"] = FORMATS
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    ogg_files = list(OUTPUT_ROOT.rglob("*.ogg"))
    total_bytes = sum(path.stat().st_size for path in ogg_files if path.is_file())
    print(
        f"done: converted={converted} skipped={skipped} failed={len(failures)} "
        f"files={len(ogg_files)} total={total_bytes / 1024 / 1024:.2f} MiB",
        flush=True,
    )
    for failure in failures[:20]:
        print(f"FAILED {failure}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
