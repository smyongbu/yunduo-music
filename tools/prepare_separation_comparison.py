"""从同一份 44.1 kHz 双声道输入生成分离试听。"""
import argparse
import json
from pathlib import Path

import numpy as np
import sherpa_onnx
import soundfile as sf
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model

ROOT = Path(__file__).resolve().parents[1]


def sherpa_engine(model, model_root):
    config = sherpa_onnx.OfflineSourceSeparationConfig()
    directory = model_root / model["relativeDirectory"]
    if model["kind"] == "spleeter":
        config.model.spleeter.vocals = str(directory / "vocals.fp16.onnx")
        config.model.spleeter.accompaniment = str(directory / "accompaniment.fp16.onnx")
    else:
        config.model.uvr.model = str(directory / model["files"][0]["path"])
    config.model.num_threads = 4
    config.model.provider = "cpu"
    return sherpa_onnx.OfflineSourceSeparation(config)


def sherpa_stems(model, model_root, audio, rate):
    return sherpa_process(sherpa_engine(model, model_root), audio, rate)


def sherpa_process(engine, audio, rate):
    padding = -len(audio) % 1024
    result = engine.process(rate, np.ascontiguousarray(np.pad(audio.T, ((0, 0), (0, padding)))))
    return [np.asarray(stem.data).T[:len(audio)] for stem in result.stems]


def demucs_stems(model_root, audio):
    torch.set_num_threads(4)
    model = get_model("htdemucs", repo=model_root / "demucs-htdemucs/official")
    model.eval()
    tensor = torch.from_numpy(audio.T)
    mono = tensor.mean(0)
    mean, std = mono.mean(), mono.std()
    with torch.inference_mode():
        stems = apply_model(model, ((tensor - mean) / std)[None], shifts=0, device="cpu")[0]
    stems = (stems * std + mean).numpy()
    vocals = model.sources.index("vocals")
    return stems[vocals].T, np.delete(stems, vocals, axis=0).sum(axis=0).T


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-root", required=True, type=Path)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    audio, rate = sf.read(args.input, dtype="float32", always_2d=True)
    if rate != 44100 or audio.shape != (26 * rate, 2):
        raise ValueError("试听输入需为 26 秒、44.1 kHz 双声道")
    catalog = json.loads((ROOT / "web/app/separation-model.json").read_text(encoding="utf-8"))
    tracks = {"original": audio}
    spleeter = {"kind": "spleeter", "relativeDirectory": "spleeter-2stems-fp16/sherpa-release"}
    uvr = next(model for model in catalog["models"] if model["kind"] == "uvr")
    for key, model in (("spleeter", spleeter), ("uvr", uvr)):
        print("正在分离", key, flush=True)
        vocals, accompaniment = sherpa_stems(model, args.model_root, audio, rate)
        tracks.update({f"{key}-vocals": vocals, f"{key}-accompaniment": accompaniment})
    print("正在分离 Demucs", flush=True)
    vocals, accompaniment = demucs_stems(args.model_root, audio)
    tracks.update({"demucs-vocals": vocals, "demucs-accompaniment": accompaniment})

    clips = {key: track[5 * rate:21 * rate] for key, track in tracks.items()}
    for key, clip in clips.items():
        if clip.shape != (16 * rate, 2) or not np.isfinite(clip).all() or np.max(np.abs(clip)) < 1e-5:
            raise ValueError(f"{key} 的试听音频无效")
    gain = min(1, .99 / max(float(np.max(np.abs(clip))) for clip in clips.values()))
    args.output.mkdir(parents=True, exist_ok=True)
    for key, clip in clips.items():
        target = args.output / f"{key}.wav"
        part = target.with_suffix(".wav.part")
        sf.write(part, clip * gain, rate, format="WAV", subtype="PCM_16")
        part.replace(target)
    print(f"已输出 {len(clips)} 条 16 秒双声道音轨，共用增益 {gain:.3f}", flush=True)


if __name__ == "__main__":
    main()
