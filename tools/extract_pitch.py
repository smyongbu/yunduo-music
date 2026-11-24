"""用本机已准备的推理环境分析分离人声并发布缓存。"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile

import numpy as np
import torch

from pitch_reference import RUNTIME


def extract(source, target, model):
    sys.path.insert(0, str(RUNTIME / 'pitch-libs'))
    models = Path(os.environ.get('SHARED_MODEL_ROOT') or Path(__file__).resolve().parents[4] / '共享模型仓库')
    catalog = json.loads((models / '模型清单.json').read_text(encoding='utf-8-sig'))
    model_id = {'rmvpe': 'rmvpe-rvc', 'crepe': 'torchcrepe-full'}[model]
    entry = next(item for item in catalog['models'] if item['id'] == model_id)
    filename = 'rmvpe.pt' if model == 'rmvpe' else 'full.pth'
    weights = models / entry['relativeDirectory'] / filename
    rate = 16000
    raw = subprocess.check_output(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', str(source),
                                   '-ac', '1', '-ar', str(rate), '-f', 'f32le', 'pipe:1'])
    pcm = np.frombuffer(raw, np.float32).copy()
    torch.set_num_threads(4)
    torch.manual_seed(42)
    np.random.seed(42)
    if model == 'rmvpe':
        from rmvpe import RMVPE
        engine = RMVPE(str(weights), False, 'cpu')
        chunks = []
        for begin in range(0, len(pcm), 12 * rate):
            end = min(len(pcm), begin + 12 * rate)
            left = max(0, begin - rate)
            pitches = engine.infer_from_audio(pcm[left:end + rate], thred=.03)
            chunks.append(pitches[(begin-left)//160:(end-left+159)//160])
        hop, hz = .01, np.concatenate(chunks)
    else:
        import torchcrepe
        network = torchcrepe.Crepe('full')
        network.load_state_dict(torch.load(weights, map_location='cpu', weights_only=True))
        torchcrepe.infer.model = network.eval()
        torchcrepe.infer.capacity = 'full'
        wave = torch.from_numpy(pcm)[None]
        with torch.inference_mode():
            pitch, confidence = torchcrepe.predict(wave, rate, 320, 65, 1100, 'full',
                                                   batch_size=256, device='cpu', return_periodicity=True)
            confidence = torchcrepe.filter.median(confidence, 3)
            confidence = torchcrepe.threshold.Silence(-60.)(confidence, wave, rate, 320)
            hop, hz = .02, torch.where(confidence >= .21, pitch, 0)[0].numpy()
    write_reference(target, model, hop, hz, pcm)


def write_reference(target, model, hop, hz, pcm):
    # 音量包络和跟唱评分共用 50 毫秒时钟，音高绘图保留模型原始间隔。
    padded = np.pad(pcm, (512, 512))
    windows = np.lib.stride_tricks.sliding_window_view(padded, 1024)[::800]
    rms = np.sqrt(np.einsum('ij,ij->i', windows, windows) / windows.shape[1])
    payload = dict(model=model, hop=hop, samples=np.round(hz.astype(float), 1).tolist(),
                   rms=np.round(rms.astype(float), 5).tolist())
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, suffix='.part', delete=False,
                                     mode='w', encoding='utf-8') as stream:
        part = Path(stream.name)
    try:
        part.write_text(json.dumps(payload, separators=(',', ':'), allow_nan=False), encoding='utf-8')
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


if __name__ == '__main__':
    extract(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
