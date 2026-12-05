import asyncio
import json
import sys

import edge_tts


async def main() -> None:
    text_path, mp3_path, words_path, voice, rate = sys.argv[1:6]

    with open(text_path, encoding="utf-8") as f:
        text = f.read()

    communicate = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")

    words = []
    with open(mp3_path, "wb") as audio:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                start = chunk["offset"] / 10_000_000
                end = (chunk["offset"] + chunk["duration"]) / 10_000_000
                words.append({"text": chunk["text"], "start": start, "end": end})

    with open(words_path, "w", encoding="utf-8") as f:
        json.dump(words, f, ensure_ascii=False)


if __name__ == "__main__":
    asyncio.run(main())
