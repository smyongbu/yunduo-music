"""从共享仓库的 RVC 权重导出并验证安卓所需的 RMVPE ONNX 文件。"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
import torch
from torch.nn.functional import pad


class AudioRmvpe(torch.nn.Module):
    def __init__(self, model, mel):
        super().__init__()
        self.model = model
        self.register_buffer('mel_basis', mel)
        self.register_buffer('window', torch.hann_window(1024))

    def forward(self, audio):
        # ONNX 的 STFT 接收实部和虚部分量，保留原模型的反射填充和帧时钟。
        audio = pad(audio.unsqueeze(1), (512, 512), mode='reflect').squeeze(1)
        stft = torch.stft(audio, 1024, 160, window=self.window, center=False, return_complex=False)
        magnitude = stft.square().sum(dim=-1).sqrt()
        mel = (self.mel_basis @ magnitude).clamp_min(1e-5).log()
        frames = mel.size(-1)
        return self.model(pad(mel, (0, (32 - frames % 32) % 32)))[:, :frames, :]


def sha256(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-root', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--rmvpe-source', required=True, type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.rmvpe_source))
    from rmvpe import E2E, MelSpectrogram

    models = json.loads((args.model_root / '模型清单.json').read_bytes())['models']
    spec = next(model for model in models if model['id'] == 'rmvpe-rvc')
    file = next(file for file in spec['files'] if file['path'] == 'rmvpe.pt')
    weights = args.model_root / spec['relativeDirectory'] / file['path']
    if weights.stat().st_size != file['bytes'] or sha256(weights) != file['sha256']:
        raise ValueError('共享仓库的 RMVPE 原权重校验失败')
    if args.output.exists():
        raise FileExistsError(args.output)

    torch.set_num_threads(4)
    model = E2E(4, 1, (2, 2)).eval()
    model.load_state_dict(torch.load(weights, map_location='cpu', weights_only=True))
    mel = MelSpectrogram(False, 128, 16000, 1024, 160, mel_fmin=30, mel_fmax=8000)
    engine = AudioRmvpe(model, mel.mel_basis).eval()
    part = args.output.with_name(args.output.name + '.part')
    error = 0.
    try:
        with torch.inference_mode():
            torch.onnx.export(engine, torch.zeros(1, 16320), str(part), opset_version=17,
                              input_names=['audio'], output_names=['salience'],
                              dynamic_axes={'audio': {1: 'samples'}, 'salience': {1: 'frames'}})
            options = ort.SessionOptions()
            options.intra_op_num_threads = 2
            session = ort.InferenceSession(str(part), sess_options=options, providers=['CPUExecutionProvider'])
            rng = np.random.default_rng(42)
            for length, pitch in ((1024, 0), (26719, 440), (160000, 190)):
                time = np.arange(length, dtype=np.float64) / 16000
                audio = (np.sin(2 * np.pi * pitch * time) * .2 + rng.normal(0, .0001, length)).astype(np.float32)[None, :]
                features = mel(torch.from_numpy(audio))
                frames = features.shape[-1]
                expected = model(pad(features, (0, (-frames) % 32)))[:, :frames].numpy()
                actual = session.run(['salience'], {'audio': audio})[0]
                assert actual.shape == (1, length // 160 + 1, 360), actual.shape
                np.testing.assert_allclose(actual, expected, rtol=1e-3, atol=2e-4)
                error = max(error, float(np.abs(actual - expected).max()))
        part.rename(args.output)
    finally:
        part.unlink(missing_ok=True)
    print(json.dumps({'bytes': args.output.stat().st_size, 'sha256': sha256(args.output), 'maxSalienceError': error}))


if __name__ == '__main__':
    main()
