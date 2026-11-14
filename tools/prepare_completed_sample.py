"""Copy previously generated, pinned sample audio for local development only."""
from pathlib import Path
import argparse,hashlib,json,os,shutil,wave
root=Path(__file__).resolve().parents[1]
p=argparse.ArgumentParser();p.add_argument("--source",type=Path,required=True);p.add_argument("--stems",type=Path,required=True);args=p.parse_args()
manifest=json.loads((root/"tools/fixtures/completed-song.json").read_text(encoding="utf-8"))
inputs={"source.wav":args.source,"accompaniment.wav":args.stems/"accompaniment.wav","vocals.wav":args.stems/"vocals.wav"}
for entry in manifest["files"]:
    source=inputs[entry["name"]];digest=hashlib.sha256(source.read_bytes()).hexdigest()
    if source.stat().st_size!=entry["bytes"] or digest!=entry["sha256"]:raise ValueError("示例音频大小或SHA-256不匹配")
    with wave.open(str(source)) as audio:
        if audio.getnchannels()!=2 or audio.getframerate()!=44100:raise ValueError("示例音轨格式不匹配")
for name,source in inputs.items():
    target=root/"tools/dev-media/completed"/name;target.parent.mkdir(parents=True,exist_ok=True)
    part=target.with_suffix(".wav.part");shutil.copyfile(source,part);os.replace(part,target)
print("开发试听示例已准备，不修改歌曲数据库，不打入安装包。")
