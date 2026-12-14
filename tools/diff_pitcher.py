"""在 Windows 开发服务的独立进程中运行 Diff-Pitcher。"""
from pathlib import Path
import argparse
import json
import os
import subprocess
import sys

RATE = 24000
HOP = 256
REVISION = '704569e1c55d472c0c2e2410c916dcabae278b9c'


class InputAudioError(ValueError):
    pass


def input_format(path):
    with path.open('rb') as stream:
        header = stream.read(12)
    if header.startswith(b'RIFF') and header[8:] == b'WAVE':
        return 'wav'
    if header.startswith(bytes.fromhex('1a45dfa3')):
        return 'webm'
    if header.startswith(b'OggS'):
        return 'ogg'
    if header[4:8] == b'ftyp':
        return 'mov'
    if header.startswith(b'fLaC'):
        return 'flac'
    if header.startswith(b'ID3') or (len(header) >= 2 and header[0] == 0xff and header[1] & 0xe0 == 0xe0):
        return 'mp3'
    raise InputAudioError('无法识别音频格式')


def correct(voice, reference, output, checkout, weights, offset=0.0, rate=1.0, progress_file=None):
    import librosa
    import numpy as np
    import pyworld
    import soundfile
    import torch
    import yaml
    from diffusers import DDIMScheduler

    sys.path.insert(0, str(checkout))
    from pitch_controller.models.unet import UNetPitcher
    from pitch_controller.modules.BigVGAN.env import AttrDict
    from pitch_controller.modules.BigVGAN.models import BigVGAN

    def decode(path, start=0, duration=None, speed=1, audio_format=None):
        args = ['ffmpeg', '-nostdin', '-v', 'error', '-ss', str(start)]
        if audio_format:
            args += ['-f', audio_format]
        args += ['-i', str(path)]
        if speed != 1:
            args += ['-af', f'atempo={speed}']
        if duration is not None:
            args += ['-t', str(duration)]
        try:
            data = subprocess.run(args + ['-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'],
                                  capture_output=True, check=True, timeout=90).stdout
        except subprocess.CalledProcessError as error:
            raise InputAudioError('无法解码音频') from error
        return np.frombuffer(data, dtype='<f4').astype(np.float64)

    singing = decode(voice, duration=601, audio_format=input_format(voice))
    if not RATE // 2 <= len(singing) <= 600 * RATE or not np.isfinite(singing).all():
        raise InputAudioError('录音时长须在 0.5 秒到 10 分钟之间')

    def report_progress(written):
        line = f'{written}/{len(singing)}'
        if progress_file is not None:
            with progress_file.open('a', encoding='ascii') as progress:
                progress.write(line + '\n')
        print(line, flush=True)

    if progress_file is not None:
        report_progress(0)
    guide = decode(reference, offset, len(singing) / RATE, rate, audio_format=input_format(reference))
    if len(guide) < RATE // 2 or not np.isfinite(guide).all():
        raise InputAudioError('本次演唱缺少可用的参考人声')
    guide = guide[:len(singing)]
    guide = np.pad(guide, (0, len(singing) - len(guide)))
    torch.set_num_threads(min(8, os.cpu_count() or 1))
    config = yaml.safe_load((checkout / 'pitch_controller/config/DiffWorld_24k.yaml').read_text())
    model = UNetPitcher(**config['unet'])
    state = torch.load(weights / 'ckpts/world_fixed_40.pt', map_location='cpu', weights_only=True)
    model.load_state_dict({key.removeprefix('_orig_mod.'): value for key, value in state.items()})
    del state
    model.eval()
    vocoder_files = weights / 'ckpts/bigvgan_24khz_100band'
    vocoder = BigVGAN(AttrDict(json.loads((vocoder_files / 'config.json').read_text())))
    state = torch.load(vocoder_files / 'g_05000000.pt', map_location='cpu', weights_only=True)
    vocoder.load_state_dict(state['generator'])
    del state
    vocoder.eval()
    vocoder.remove_weight_norm()
    limits = librosa.note_to_hz(['C2', 'C6', 'C#6'])
    mel_basis = librosa.filters.mel(sr=RATE, n_fft=1024, n_mels=100, fmin=0, fmax=12000)
    chunk_length = 768 * HOP
    context = 48 * HOP
    generator = torch.Generator().manual_seed(2024)
    minimum = np.log(1e-5)

    def analyse(audio, period=5.0):
        pitch, frames = pyworld.dio(audio, RATE, f0_floor=limits[0], f0_ceil=limits[1], frame_period=period)
        return pyworld.stonemask(audio, pitch, frames, RATE), frames

    written = 0
    with torch.inference_mode(), soundfile.SoundFile(output, 'w', RATE, 1, subtype='PCM_16') as target:
        for start in range(0, len(singing), chunk_length):
            end = min(start + chunk_length, len(singing))
            left, right = max(0, start - context), min(len(singing), end + context)
            wave = singing[left:right]
            padded = np.pad(wave, (0, (-len(wave)) % (8 * HOP)))
            pitch, frames = analyse(padded)
            spectrum = pyworld.cheaptrick(padded, pitch, frames, RATE)
            aperiodicity = pyworld.d4c(padded, pitch, frames, RATE)
            unpitched = pyworld.synthesize(np.zeros_like(pitch), spectrum, aperiodicity, RATE)[:len(padded)]
            stft = librosa.stft(np.pad(unpitched.astype(np.float32), 384, mode='reflect'),
                               n_fft=1024, hop_length=HOP, center=False)
            mel = np.log(np.maximum(1e-5, mel_basis @ np.sqrt(np.abs(stft)**2 + 1e-9)))
            period = 1000 * HOP / RATE
            original, _ = analyse(padded, period)
            ref = np.pad(guide[left:right], (0, len(padded) - (right - left)))
            f0, _ = analyse(ref, period)
            f0, original = f0[:mel.shape[-1]], original[:mel.shape[-1]]
            # 沿录音时间轴选参考音高，保留原声中的清辅音及无参考音高的区域。
            f0 = np.where(original > 0, np.where(f0 > 0, f0, original), 0)
            bins = np.zeros_like(f0)
            voiced = f0 > 0
            bins[voiced] = np.clip(np.rint(1 + 343 * np.log2(f0[voiced] / limits[0]) /
                                           np.log2(limits[2] / limits[0])), 1, 344)
            condition = torch.from_numpy(bins).float()[None, :]
            source = torch.from_numpy(mel).float()[None, :]
            source = 2 * (source.clamp(minimum, 2.5) - minimum) / (2.5 - minimum) - 1
            guess = torch.randn(source.shape, generator=generator)
            scheduler = DDIMScheduler(num_train_timesteps=1000)
            scheduler.set_timesteps(12)
            for step in scheduler.timesteps:
                prediction = model(x=scheduler.scale_model_input(guess, step), mean=source,
                                   f0=condition, t=step, ref=None, embed=None)
                guess = scheduler.step(prediction, step, guess, eta=1, generator=generator).prev_sample
            rendered = vocoder((guess.clamp(-1, 1) + 1) * .5 * (2.5 - minimum) + minimum).flatten().numpy()
            clip = rendered[start-left:end-left]
            if len(clip) != end-start or not np.isfinite(clip).all():
                raise ValueError('修音结果无效')
            target.write(np.clip(clip, -1, 1))
            written += len(clip)
            report_progress(written)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('voice', 'reference', 'output', 'checkout', 'weights'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--offset', type=float, default=0)
    parser.add_argument('--rate', type=float, default=1)
    parser.add_argument('--progress-file', type=Path)
    try:
        correct(**vars(parser.parse_args()))
    except InputAudioError as error:
        parser.exit(2, f'{error}\n')
