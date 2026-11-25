"""使用共享 Whisper 权重为开发曲库生成歌词或对齐已有歌词。"""
import json
import os
from pathlib import Path
import re
import sys
import subprocess
import numpy as np

from faster_whisper import WhisperModel
from faster_whisper.audio import pad_or_trim
from faster_whisper.tokenizer import Tokenizer

RATE = 16000


def timed_characters(text, start, end):
    if not text:
        return []
    step = max(0, end - start) / len(text)
    return [{"text": char, "time": start+i*step, "end": start+(i+1)*step}
            for i, char in enumerate(text)]


def align(model, audio, lines, language):
    tokenizer = Tokenizer(model.hf_tokenizer, model.model.is_multilingual, task="transcribe", language=language)
    output = []
    for index, row in enumerate(lines):
        text, time = row["text"], float(row["time"])
        next_time = float(lines[index+1]["time"]) if index+1 < len(lines) else len(audio)/RATE
        # 曲库中可能有演职员表等非演唱行。保留原样。
        if not text.strip() or re.match(r"^[^：:]{1,12}[：:]", text):
            output.append(row)
            continue
        start = max(0, time - 0.20)
        end = min(len(audio)/RATE, next_time + 0.18, start+30)
        excerpt = audio[round(start*RATE):round(end*RATE)]
        tokens = tokenizer.encode(text)
        if len(excerpt) < RATE/10 or len(tokens) > 200:
            output.append(row)
            continue
        features = model.feature_extractor(excerpt)
        frames = min(features.shape[-1], len(excerpt)//model.feature_extractor.hop_length)
        padded = pad_or_trim(features, model.feature_extractor.nb_max_frames, axis=-1)
        aligned, = model.find_alignment(tokenizer, [tokens], model.encode(padded), frames)
        if not aligned or "".join(word["word"] for word in aligned) != text:
            output.append(row)
            continue
        words = [char for word in aligned for char in timed_characters(
            word["word"], min(end, start+float(word["start"])), min(end, start+float(word["end"])))]
        output.append({**row, "words": words})
    return output


def main():
    root = Path(os.environ.get("KARAOKE_MODEL_ROOT") or Path(__file__).resolve().parents[4] / "共享模型仓库")
    model = WhisperModel(str(root / "faster-whisper-small"), device="cpu", compute_type="int8",
                         cpu_threads=4, local_files_only=True)
    pcm = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", sys.argv[1],
                                   "-vn", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"])
    audio = np.frombuffer(pcm, dtype="<f4")
    request = json.load(sys.stdin)
    lines = request["lines"]
    language = request["language"]
    if lines:
        result = align(model, audio, lines, language)
    else:
        segments, _ = model.transcribe(audio, language=language, word_timestamps=True,
                                       vad_filter=False, condition_on_previous_text=False)
        result = []
        for segment in segments:
            if not segment.text.strip():
                continue
            words = [char for word in segment.words or [] for char in timed_characters(word.word, word.start, word.end)]
            result.append({"time": segment.start, "text": segment.text, "words": words})
    print(json.dumps(result, ensure_ascii=True, allow_nan=False))


if __name__ == "__main__":
    main()
