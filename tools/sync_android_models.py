"""同步共享仓库里的安卓模型，保留手机已校验的文件。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shlex
import subprocess
import uuid


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = 'xyz.karaoke.music.debug'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adb', required=True, type=Path)
    parser.add_argument('--serial', required=True)
    parser.add_argument('--model-root', required=True, type=Path)
    args = parser.parse_args()
    adb = [str(args.adb), '-s', args.serial]
    registry = json.loads((args.model_root / '模型清单.json').read_bytes())['models']
    catalog = json.loads((ROOT / 'web/app/separation-model.json').read_bytes())
    lyric_model = json.loads((ROOT / 'web/app/lyric-model.json').read_bytes())
    whisper_model = json.loads((ROOT / 'web/app/whisper-model.json').read_bytes())
    correction_model = json.loads((ROOT / 'web/app/correction-model.json').read_bytes())
    assets = [
        (f'{model["id"]}/{model["version"]}/{item["path"]}', item['bytes'], item['sha256'])
        for model in [*catalog['models'], lyric_model, whisper_model, correction_model] for item in model['files']
    ]
    kotlin = (ROOT / 'app/src/main/java/remix/myplayer/karaoke/RmvpeReference.kt').read_text(encoding='utf-8')

    def rmvpe(prefix=''):
        version = re.search(rf'const val {prefix}VERSION = "([^"]+)"', kotlin)[1]
        size = int(re.search(rf'const val {prefix}SIZE = (\d+)L', kotlin)[1])
        sha = re.search(rf'const val {prefix}SHA256 = "([0-9a-f]+)"', kotlin)[1]
        return f'rmvpe/{version}/rmvpe.onnx', size, sha

    pitch_variants = [rmvpe(), rmvpe('EXPORT_')]
    sources = {
        (file['bytes'], file['sha256']): args.model_root / folder / file['path']
        for model in registry if (folder := model.get('relativeDirectory') or model.get('directory'))
        for file in model.get('files', [])
        if 'bytes' in file and 'sha256' in file
    }

    def shell(command):
        return subprocess.check_output(adb + ['shell', command], text=True).strip()

    def private(command):
        return shell(f'run-as {PACKAGE} sh -c {shlex.quote(command)}')

    def valid(remote, size, sha):
        result = private(f'if test -f {remote}; then stat -c %s {remote} && sha256sum {remote}; fi')
        return result.split()[:2] == [str(size), sha]

    private('true')
    for variant in pitch_variants:
        path, size, sha = variant
        if valid(shlex.quote('no_backup/resource-packs/' + path), size, sha):
            assets.append(variant)
            break
    else:
        assets.append(next((variant for variant in pitch_variants if variant[1:] in sources), pitch_variants[0]))
    missing = []
    for path, size, sha in assets:
        remote = shlex.quote('no_backup/resource-packs/' + path)
        if valid(remote, size, sha):
            print(f'已校验，跳过 {path}')
            continue
        source = sources.get((size, sha))
        if source is None or not source.is_file():
            missing.append(path)
            continue
        with source.open('rb') as file:
            if source.stat().st_size != size or hashlib.file_digest(file, 'sha256').hexdigest() != sha:
                raise ValueError(f'共享仓库文件校验失败：{path}')
        folder = shlex.quote('no_backup/resource-packs/' + path.rsplit('/', 1)[0])
        part = remote + '.sync.part'
        staging = f'/data/local/tmp/karaoke-model-{uuid.uuid4().hex}.part'
        try:
            subprocess.run(adb + ['push', str(source), staging], check=True)
            shell(f'chmod 644 {staging}')
            private(f'mkdir -p {folder} && cat {staging} > {part}')
            if not valid(part, size, sha):
                raise ValueError(f'手机暂存文件校验失败：{path}')
            private(f'mv -f {part} {remote}')
            print(f'已同步并校验 {path}')
        finally:
            shell(f'rm -f {staging}')
    if missing:
        raise SystemExit('共享仓库缺少与安卓版本匹配的权重：' + '、'.join(missing))


if __name__ == '__main__':
    main()

