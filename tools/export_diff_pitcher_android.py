"""导出安卓使用的固定 64 帧网络，并对照原始 PyTorch 输出。"""
import argparse
import hashlib
import json
from pathlib import Path
import sys
from types import MethodType

import numpy as np
import onnxruntime as ort
import torch
import torch.nn.functional as F
import yaml


def lowpass(layer, x):
    batch, channels, length = x.shape
    signal = x.reshape(-1, 1, length)
    if layer.padding:
        signal = F.pad(signal, (layer.pad_left, layer.pad_right), mode=layer.padding_mode)
    return F.conv1d(signal, layer.filter, stride=layer.stride).reshape(batch, channels, -1)


def upsample(layer, x):
    batch, channels, length = x.shape
    signal = F.pad(x.reshape(-1, 1, length), (layer.pad, layer.pad), mode='replicate')
    signal = layer.ratio * F.conv_transpose1d(signal, layer.filter, stride=layer.stride)
    return signal[..., layer.pad_left:-layer.pad_right].reshape(batch, channels, -1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-root', required=True, type=Path)
    parser.add_argument('--checkout', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.checkout))
    from pitch_controller.models.unet import UNetPitcher
    from pitch_controller.modules.BigVGAN.env import AttrDict
    from pitch_controller.modules.BigVGAN.models import BigVGAN

    registry = json.loads((args.model_root / '模型清单.json').read_bytes())
    source = next(m for m in registry['models'] if m['id'] == 'diff-pitcher')
    folder = args.model_root / source['relativeDirectory']
    for entry in source['files']:
        path = folder / entry['path']
        with path.open('rb') as stream:
            if path.stat().st_size != entry['bytes'] or hashlib.file_digest(stream, 'sha256').hexdigest() != entry['sha256']:
                raise ValueError('修音原始权重校验失败')
    args.output.mkdir(parents=True, exist_ok=False)
    torch.set_num_threads(3)
    torch.manual_seed(123)
    with torch.inference_mode():
        for name in ('pitcher', 'bigvgan'):
            if name == 'pitcher':
                config = yaml.safe_load((args.checkout / 'pitch_controller/config/DiffWorld_24k.yaml').read_text())
                model = UNetPitcher(**config['unet'])
                weights = torch.load(folder / 'ckpts/world_fixed_40.pt', map_location='cpu', weights_only=True)
                model.load_state_dict({k.removeprefix('_orig_mod.'): v for k, v in weights.items()})
                inputs = (torch.randn(1, 100, 64), torch.randn(1, 100, 64), torch.full((1, 64), 130.), torch.tensor([83]))
                names = ['x', 'mean', 'pitch', 'time']
            else:
                base = folder / 'ckpts/bigvgan_24khz_100band'
                model = BigVGAN(AttrDict(json.loads((base / 'config.json').read_text())))
                weights = torch.load(base / 'g_05000000.pt', map_location='cpu', weights_only=True)
                model.load_state_dict(weights['generator'])
                model.remove_weight_norm()
                inputs = (torch.randn(1, 100, 64),)
                names = ['mel']
            del weights
            model.eval()
            expected = model(*inputs).numpy()
            # 同一滤波器逐通道执行，避免导出器无法确定动态分组卷积核的形状。
            for layer in model.modules():
                method = {'LowPassFilter1d': lowpass, 'UpSample1d': upsample}.get(type(layer).__name__)
                if method:
                    layer.forward = MethodType(method, layer)
            part = args.output / (name + '.onnx.part')
            try:
                torch.onnx.export(model, inputs, str(part), opset_version=17, input_names=names, output_names=['output'])
                opts = ort.SessionOptions()
                opts.intra_op_num_threads = 2
                session = ort.InferenceSession(str(part), sess_options=opts, providers=['CPUExecutionProvider'])
                output = session.run(None, {n: x.numpy() for n, x in zip(names, inputs)})[0]
                np.testing.assert_allclose(output, expected, atol=1e-4, rtol=1e-4)
                del session
                with part.open('rb') as stream:
                    print(name, part.stat().st_size, hashlib.file_digest(stream, 'sha256').hexdigest())
                part.rename(args.output / (name + '.onnx'))
            finally:
                part.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
