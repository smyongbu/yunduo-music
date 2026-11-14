"""Real CPU inference check. Requires sherpa-onnx==2.0.1, numpy, soundfile in an external environment."""
import argparse,json,time
from pathlib import Path
import sherpa_onnx,numpy as np,soundfile as sf
p=argparse.ArgumentParser();p.add_argument("--model-kind",choices=["spleeter","uvr"],default="spleeter");p.add_argument("--models",type=Path,required=True);p.add_argument("--audio",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args();a.output.mkdir(parents=True,exist_ok=True)
c=sherpa_onnx.OfflineSourceSeparationConfig()
if a.model_kind=="uvr": c.model.uvr.model=str(a.models/"UVR-MDX-NET-Voc_FT.onnx")
else:
    c.model.spleeter.vocals=str(a.models/"vocals.fp16.onnx");c.model.spleeter.accompaniment=str(a.models/"accompaniment.fp16.onnx")
c.model.num_threads=2;c.model.provider="cpu";e=sherpa_onnx.OfflineSourceSeparation(c)
audio,sr=sf.read(a.audio,dtype="float32",always_2d=True);assert sr==44100 and audio.shape[1]==2
report={"platform":"Windows CPU; Android not tested","tests":[]}
for n in [len(audio),min(441000,len(audio)),min(40536,len(audio)),1]:
    padded=(max(n,44100)+1023)//1024*1024
    samples=np.ascontiguousarray(np.pad(audio[:n].T,((0,0),(0,padded-n))))
    start=time.monotonic();result=e.process(sr,samples);assert result.sample_rate==sr and len(result.stems)==2
    for i,stem in enumerate(result.stems):
        data=np.asarray(stem.data);assert data.shape[0]==2 and data.shape[1]>=n and np.isfinite(data).all()
        if n==len(audio):
            assert np.max(np.abs(data))>1e-5
            sf.write(a.output/("vocals.wav" if i==0 else "accompaniment.wav"),data[:,:n].T,sr)
    report["tests"].append({"frames":n,"padded":padded,"seconds":time.monotonic()-start})
(a.output/"verification.json").write_text(json.dumps(report,indent=2),encoding="utf-8");print(json.dumps(report))
