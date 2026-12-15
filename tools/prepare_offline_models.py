"""为完整离线 APK 准备并核对四套现用模型。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
PREFIX = 'offline-models/'


def assets():
    web = ROOT / 'web/app'
    separation = json.loads((web / 'separation-model.json').read_bytes())
    lyric = json.loads((web / 'lyric-model.json').read_bytes())
    correction = json.loads((web / 'correction-model.json').read_bytes())
    for model in [*separation['models'], lyric, correction]:
        for item in model['files']:
            yield f'{model["id"]}/{model["version"]}/{item["path"]}', item['bytes'], item['sha256']
    kotlin = (ROOT / 'app/src/main/java/remix/myplayer/karaoke/RmvpeReference.kt').read_text(encoding='utf-8')
    version = re.search(r'const val EXPORT_VERSION = "([^"]+)"', kotlin)[1]
    size = int(re.search(r'const val EXPORT_SIZE = (\d+)L', kotlin)[1])
    sha = re.search(r'const val EXPORT_SHA256 = "([0-9a-f]+)"', kotlin)[1]
    yield f'rmvpe/{version}/rmvpe.onnx', size, sha


def prepare(model_root, output):
    registry = json.loads((model_root / '模型清单.json').read_bytes())['models']
    sources = {
        (item['bytes'], item['sha256']): model_root / directory / item['path']
        for model in registry if (directory := model.get('relativeDirectory') or model.get('directory'))
        for item in model.get('files', []) if 'bytes' in item and 'sha256' in item
    }
    for name, size, sha in assets():
        source = sources.get((size, sha))
        if source is None or not source.is_file() or source.stat().st_size != size:
            raise ValueError(f'共享仓库缺少匹配的资源：{name}')
        target = output / PREFIX / name
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_suffix(target.suffix + '.part')
        try:
            shutil.copyfile(source, part)
            with part.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != sha:
                    raise ValueError(f'模型校验失败：{name}')
            part.replace(target)
        finally:
            part.unlink(missing_ok=True)
        print(f'已校验 {name}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model-root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    prepare(args.model_root, args.output)
