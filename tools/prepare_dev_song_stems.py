"""为开发曲库预生成《晴天》的整首人声和伴奏。"""
import argparse
import json
from pathlib import Path

import numpy as np
import soundfile as sf

from prepare_separation_comparison import ROOT, demucs_stems, sherpa_engine, sherpa_process


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-root", required=True, type=Path)
    parser.add_argument("kind", choices=("uvr", "demucs"))
    args = parser.parse_args()
    media = ROOT / "tools/dev-media/local"
    audio, rate = sf.read(media / "qingtian-source.wav", dtype="float32", always_2d=True)
    if rate != 44100 or audio.shape[1] != 2:
        raise ValueError("需要 44.1 kHz 双声道源音频")
    model_path = "tools/fixtures/uvr-comparison-model.json" if args.kind == "uvr" else "web/app/separation-model.json"
    model = json.loads((ROOT / model_path).read_text(encoding="utf-8"))
    if args.kind == "demucs":
        model = model["models"][0]
    if args.kind == "uvr":
        engine = sherpa_engine(model, args.model_root)
        vocals, accompaniment = np.zeros_like(audio), np.zeros_like(audio)
        for start in range(0, len(audio), 10 * rate):
            end = min(start + 10 * rate, len(audio))
            left, right = max(0, start - rate), min(len(audio), end + rate)
            voice, backing = sherpa_process(engine, audio[left:right], rate)
            vocals[start:end] = voice[start-left:end-left]
            accompaniment[start:end] = backing[start-left:end-left]
            print(f"UVR {end / len(audio):.0%}", flush=True)
    else:
        vocals, accompaniment = demucs_stems(args.model_root, audio)
    folder = media / "qingtian-stems" / model["id"]
    folder.mkdir(parents=True, exist_ok=True)
    for stem, data in (("vocals", vocals), ("accompaniment", accompaniment)):
        if data.shape != audio.shape or not np.isfinite(data).all() or not np.any(data):
            raise ValueError(f"{stem} 输出不完整")
        target = folder / f"{stem}.wav"
        part = target.with_suffix(".part")
        sf.write(part, data, rate, format="WAV", subtype="PCM_16")
        part.replace(target)
    print(f"{model['id']} 已生成两条 {len(audio) / rate:.2f} 秒音轨", flush=True)


if __name__ == "__main__":
    main()
