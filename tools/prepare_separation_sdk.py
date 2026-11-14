"""Prepare pinned official Android inference libraries outside Git; never downloads model weights."""
import argparse, hashlib, os, tarfile, urllib.request
from pathlib import Path
URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.1/sherpa-onnx-v2.0.1-android.tar.bz2"
SIZE=45300379
SHA="39003753ec293425ed56723ea9b972b98841a490af3311670c3060548d654330"
def digest(p):
    h=hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""): h.update(b)
    return h.hexdigest()
def main():
    a=argparse.ArgumentParser();a.add_argument("--cache",type=Path,required=True);args=a.parse_args();args.cache.mkdir(parents=True,exist_ok=True)
    archive=args.cache/"sherpa-onnx-v2.0.1-android.tar.bz2"
    if not archive.exists() or archive.stat().st_size!=SIZE or digest(archive)!=SHA:
        part=archive.with_suffix(archive.suffix+".part")
        with urllib.request.urlopen(URL,timeout=60) as response,part.open("wb") as f:
            while chunk:=response.read(1024*1024): f.write(chunk)
        if part.stat().st_size!=SIZE or digest(part)!=SHA: raise RuntimeError("运行库校验失败，原有文件保持不变")
        os.replace(part,archive)
    root=Path(__file__).resolve().parents[1]/"app/src/main/jniLibs"
    with tarfile.open(archive,"r:bz2") as tar:
        for abi in ("arm64-v8a","armeabi-v7a","x86_64"):
            for name in ("libsherpa-onnx-c-api.so","libonnxruntime.so"):
                matches=[m for m in tar.getmembers() if m.isfile() and m.name.endswith("/"+abi+"/"+name)]
                if len(matches)!=1: raise RuntimeError("运行库目录不匹配")
                target=root/abi/name;target.parent.mkdir(parents=True,exist_ok=True);part=target.with_suffix(".so.part")
                with tar.extractfile(matches[0]) as src,part.open("wb") as dest:
                    while chunk:=src.read(1024*1024): dest.write(chunk)
                os.replace(part,target)
    print("三种安卓架构运行库已校验并准备；不含模型，不操作手机。")
if __name__=="__main__":main()
