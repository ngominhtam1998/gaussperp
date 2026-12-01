"""
GaussPerp Voiceover Synthesizer & Mandatory Faster-Whisper ASR Audit
- 100% FREE Microsoft Edge TTS (`en-US-BrianMultilingualNeural`)
- Measures exact beat duration via ffprobe
- Runs local faster-whisper ASR audit decoding audio via FFmpeg raw float32 pipe (bypasses PyAV bug)
- Saves timing manifests (`timing_pitch.json`, `timing_tech.json`) for build_videos.mjs
"""
import asyncio
import json
import os
import re
import subprocess
import sys
from pathlib import Path
import numpy as np
import edge_tts

ROOT = Path(__file__).resolve().parent
AUDIO_DIR = ROOT / "audio"


def ffprobe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    return float(out)


def decode_audio_16k_f32(path: Path) -> np.ndarray:
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ]
    )
    return np.frombuffer(raw, dtype=np.float32)


async def synth_one(text: str, voice: str, rate: str, out_mp3: Path) -> None:
    comm = edge_tts.Communicate(text=text, voice=voice, rate=rate)
    await comm.save(str(out_mp3))


async def process_script(script_path: Path, run_asr: bool = True) -> dict:
    spec = json.loads(script_path.read_text(encoding="utf-8"))
    vid_id = spec["id"]
    voice = spec.get("voice", "en-US-BrianMultilingualNeural")
    rate = spec.get("rate", "+3%")
    out_dir = AUDIO_DIR / vid_id
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"\n=== Synthesizing {vid_id} ({len(spec['beats'])} beats, voice={voice}, rate={rate}) ===")
    beats_meta = []
    cursor = 0.0
    pad_between = 0.45

    for idx, beat in enumerate(spec["beats"]):
        mp3_path = out_dir / f"{beat['id']}.mp3"
        await synth_one(beat["narration"], voice, rate, mp3_path)
        dur = ffprobe_duration(mp3_path)
        # Add clean visual breathing room (slightly more on first/last beats)
        tail_pad = 0.85 if idx == len(spec["beats"]) - 1 else pad_between
        slot_dur = round(dur + tail_pad, 3)
        beats_meta.append(
            {
                "id": beat["id"],
                "chapter": beat["chapter"],
                "audioFile": str(mp3_path),
                "audioDuration": round(dur, 3),
                "slotDuration": slot_dur,
                "startSec": round(cursor, 3),
                "endSec": round(cursor + slot_dur, 3),
                "wordCount": len(beat["narration"].split()),
            }
        )
        cursor += slot_dur
        print(f"  [{beat['id']}] audio={dur:.2f}s | slot={slot_dur:.2f}s | words={len(beat['narration'].split())}")

    total_sec = round(cursor, 2)
    max_sec = spec.get("targetMaxSeconds", 180)
    status = "PASS" if total_sec <= max_sec else "OVER_BUDGET"
    print(f"  TOTAL {vid_id}: {total_sec:.2f}s / {max_sec}s limit -> {status}")

    # Mandatory faster-whisper ASR audit on every beat
    asr_report = []
    if run_asr:
        from faster_whisper import WhisperModel

        print(f"  [ASR] Running faster-whisper base.en audit on {vid_id}...")
        model = WhisperModel("base.en", device="cpu", compute_type="int8")
        for b_meta, b_spec in zip(beats_meta, spec["beats"]):
            pcm = decode_audio_16k_f32(Path(b_meta["audioFile"]))
            segs, _ = model.transcribe(pcm, language="en", beam_size=1)
            heard = " ".join(s.text.strip() for s in segs).strip()
            ref_words = re.findall(r"[a-z0-9]+", b_spec["narration"].lower())
            hyp_words = re.findall(r"[a-z0-9]+", heard.lower())
            overlap = len(set(ref_words) & set(hyp_words)) / max(len(set(ref_words)), 1)
            asr_report.append(
                {
                    "id": b_meta["id"],
                    "lexicalOverlap": round(overlap, 3),
                    "heard": heard,
                }
            )
            print(f"    ASR [{b_meta['id']}] overlap={overlap*100:.1f}% | \"{heard[:95]}...\"")

    manifest = {
        "id": vid_id,
        "voice": voice,
        "rate": rate,
        "totalDurationSec": total_sec,
        "targetMaxSeconds": max_sec,
        "withinLimit": total_sec <= max_sec,
        "beats": beats_meta,
        "asrAudit": asr_report,
    }
    out_json = ROOT / f"timing_{vid_id}.json"
    out_json.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"  Saved {out_json}")
    return manifest


async def main():
    targets = sys.argv[1:] or ["pitch", "tech"]
    for t in targets:
        p = ROOT / f"{t}_script.json"
        if not p.exists():
            raise FileNotFoundError(f"Missing script: {p}")
        await process_script(p, run_asr=True)


if __name__ == "__main__":
    asyncio.run(main())
