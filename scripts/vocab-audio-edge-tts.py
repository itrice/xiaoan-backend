#!/usr/bin/env python3
"""Synthesize one vocabulary term to MP3 bytes using Edge TTS.

The Node backend sends one JSON object over stdin and reads raw MP3 bytes from
stdout. Errors are intentionally generic so term text never appears in logs.
"""

from __future__ import annotations

import asyncio
import json
import socket
import sys

import aiohttp
import edge_tts


def reject(message: str) -> int:
    print(message, file=sys.stderr)
    return 2


async def synthesize(request: object) -> int:
    if not isinstance(request, dict):
        return reject("invalid Edge TTS request")

    text = str(request.get("text") or "").strip()
    voice = str(request.get("voice") or "").strip()
    rate = str(request.get("rate") or "-12%").strip()
    if not text or len(text) > 100 or not voice:
        return reject("invalid Edge TTS request")

    # speech.platform.bing.com has both A and AAAA records. Some Kubernetes
    # pods have no IPv6 route, so force IPv4 and close the connector promptly.
    connector = aiohttp.TCPConnector(
        family=socket.AF_INET,
        force_close=True,
    )
    wrote_audio = False
    try:
        communicate = edge_tts.Communicate(
            text,
            voice=voice,
            rate=rate,
            connector=connector,
        )
        async for chunk in communicate.stream():
            if chunk.get("type") != "audio":
                continue
            data = chunk.get("data")
            if isinstance(data, bytes) and data:
                sys.stdout.buffer.write(data)
                wrote_audio = True
        if not wrote_audio:
            return reject("Edge TTS returned no audio")
        sys.stdout.buffer.flush()
        return 0
    except Exception:
        return reject("Edge TTS synthesis failed")
    finally:
        await connector.close()


def main() -> int:
    try:
        request = json.loads(sys.stdin.read())
    except Exception:
        return reject("invalid Edge TTS request")
    return asyncio.run(synthesize(request))


if __name__ == "__main__":
    raise SystemExit(main())
