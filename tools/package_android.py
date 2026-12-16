"""用已有固定开发签名制作含SMB的单文件APK；不创建或更换密钥。"""
import argparse
import hashlib
import json
import shutil

from prepare_offline_models import PREFIX, assets
from pathlib import Path
import re
import subprocess
import struct
import tempfile
import zipfile


def run(arguments):
    result = subprocess.run([str(x) for x in arguments], capture_output=True)
    if result.returncode:
        # 签名过程不把命令、凭据或子进程正文写入日志。
        raise RuntimeError(f'{Path(arguments[0]).name} 执行失败（{result.returncode}）')
    return result.stdout.decode('utf-8', errors='replace')


def verify_offline_launcher(build_tools, apk, badging):
    manifest = run([build_tools / 'aapt2.exe', 'dump', 'xmltree', '--file', 'AndroidManifest.xml', apk])
    launchers = re.findall(r'android:name(?:\([^)]*\))?="android\.intent\.category\.LAUNCHER"', manifest)
    if len(launchers) != 1 or "launchable-activity: name='remix.myplayer.ui.activity.ComposeActivity'" not in badging:
        raise ValueError('离线 APK 应仅包含云朵音乐的桌面入口')
    if 'leakcanary' in manifest.lower():
        raise ValueError('离线 APK 仍包含 LeakCanary 诊断组件')


def verify_web_assets(apk, web_root):
    changed = []
    for path in sorted(web_root.rglob('*')):
        if not path.is_file():
            continue
        relative = path.relative_to(web_root).as_posix()
        try:
            packaged = apk.read('assets/' + relative)
        except KeyError:
            changed.append(relative + '（缺失）')
            continue
        if packaged != path.read_bytes():
            changed.append(relative + '（内容不一致）')
    if changed:
        raise ValueError('APK 的网页资源与当前源码不一致：' + '、'.join(changed))


def dex_defines(data, expected):
    """用 DEX 类定义表核对实际定义，排除只有引用没有打包的情况。"""
    _, strings = struct.unpack_from('<II', data, 0x38)
    _, types = struct.unpack_from('<II', data, 0x40)
    count, classes = struct.unpack_from('<II', data, 0x60)
    for entry in range(classes, classes + count * 32, 32):
        type_id = struct.unpack_from('<I', data, entry)[0]
        string_id = struct.unpack_from('<I', data, types + type_id * 4)[0]
        offset = struct.unpack_from('<I', data, strings + string_id * 4)[0]
        while data[offset] & 0x80:
            offset += 1
        offset += 1
        descriptor = data[offset:data.index(0, offset)]
        if descriptor in expected:
            yield descriptor


def verify_startup_classes(apk):
    expected = {
        b'Lremix/myplayer/App_GeneratedInjector;',
        b'Lremix/myplayer/ui/activity/ComposeActivity_GeneratedInjector;',
        b'Lremix/myplayer/service/MusicService_GeneratedInjector;',
    }
    found = set()
    for name in apk.namelist():
        if re.fullmatch(r'classes\d*\.dex', name):
            found.update(dex_defines(apk.read(name), expected))
    if missing := expected - found:
        names = ', '.join(name.decode('ascii') for name in sorted(missing))
        raise ValueError('APK 缺少 Hilt 启动类：' + names)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--bundletool', type=Path, required=True)
    parser.add_argument('--java', type=Path, required=True)
    parser.add_argument('--build-tools', type=Path, required=True)
    parser.add_argument('--key-dir', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    config = json.loads((args.key_dir / 'signing.json').read_text(encoding='utf-8'))
    key = args.key_dir / config['keystore']
    password = args.key_dir / config['passwordFile']
    assert key.is_file() and password.is_file(), '固定签名尚未配置'
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='karaoke-package-', dir=args.output.parent) as work:
        archive = Path(work) / 'universal.apks'
        run([args.java, '-jar', args.bundletool, 'build-apks', f'--bundle={args.bundle}',
             f'--output={archive}', '--mode=universal', f'--ks={key}',
             f'--ks-key-alias={config["alias"]}', f'--ks-pass=file:{password}',
             f'--key-pass=file:{password}'])
        with zipfile.ZipFile(archive) as apk_set:
            part = Path(work) / 'universal.apk'
            with apk_set.open('universal.apk') as source, part.open('wb') as output:
                shutil.copyfileobj(source, output, 1024 * 1024)
        badging = run([args.build_tools / 'aapt2.exe', 'dump', 'badging', part])
        assert "name='xyz.karaoke.music.debug'" in badging, '包名不匹配'
        if args.offline:
            verify_offline_launcher(args.build_tools, part, badging)
        root = Path(__file__).resolve().parents[1]
        source = (root / 'app/build.gradle.kts').read_text(encoding='utf-8')
        code = int(re.search(r'versionCode\s*=\s*(\d+)', source)[1])
        version = re.search(r'versionName\s*=\s*"([^"]+)"', source)[1]+'-DEBUG'
        assert f"versionCode='{code}'" in badging and f"versionName='{version}'" in badging, '版本不匹配'
        certificate = run([args.java, '-jar', args.build_tools / 'lib/apksigner.jar', 'verify', '--print-certs', part])
        digest = re.search(r'certificate SHA-256 digest: ([0-9a-f]+)', certificate)
        assert digest, '签名校验失败'
        expected = config.get('certificateSha256')
        if expected:
            assert digest[1] == expected, '开发签名身份发生变化，拒绝覆盖产物'
        run([args.build_tools / 'zipalign.exe', '-c', '-P', '16', '4', part])
        with zipfile.ZipFile(part) as apk:
            assert apk.testzip() is None, 'APK损坏'
            verify_startup_classes(apk)
            verify_web_assets(apk, root / 'web')
            required_native = {
                'libblur.so', 'libc++_shared.so', 'libkaraoke_separation.so', 'libkaraoke_work.so',
                'libonnxruntime.so', 'libsherpa-onnx-c-api.so', 'libtaglib.so',
            }
            missing_native = sorted(
                f'lib/{abi}/{name}'
                for abi in ('arm64-v8a', 'armeabi-v7a', 'x86_64')
                for name in required_native
                if f'lib/{abi}/{name}' not in apk.namelist()
            )
            if missing_native:
                raise ValueError('APK 缺少原生库：' + '、'.join(missing_native))
            catalog = json.loads(apk.read('assets/app/separation-model.json'))
            if any(model.get('bundled', True) for model in catalog['models']):
                raise ValueError('Android developer packages must use external model weights')
            model_files = [
                name for name in apk.namelist()
                if (name.startswith('assets/separation-models/') and not name.endswith('/'))
                or Path(name).suffix.lower() in {'.onnx', '.ort', '.pt', '.pth', '.safetensors', '.gguf', '.tflite', '.ckpt'}
            ]
            if args.offline:
                expected_models = set()
                for name, size, sha in assets():
                    entry = 'assets/' + PREFIX + name
                    expected_models.add(entry)
                    with apk.open(entry) as stream:
                        if apk.getinfo(entry).file_size != size or hashlib.file_digest(stream, 'sha256').hexdigest() != sha:
                            raise ValueError(f'内置模型不匹配：{name}')
                packaged_models = {name for name in apk.namelist()
                                   if name.startswith('assets/' + PREFIX) and not name.endswith('/')}
                if packaged_models != expected_models or set(model_files) - expected_models:
                    raise ValueError('离线 APK 的模型文件与清单不一致')
            elif model_files:
                raise ValueError(f'APK contains model weights: {model_files}')
            # 通用包必须合入可选SMB实现，不能只交付有入口的基础包。
            assert any(b'SmbClientDelegateImpl' in apk.read(n) for n in apk.namelist() if n.endswith('.dex')), '缺少SMB模块'
            for name in apk.namelist():
                if not name.startswith(('lib/arm64-v8a/', 'lib/x86_64/')) or not name.endswith('.so'):
                    continue
                data = apk.read(name)
                assert data[:5] == b'\x7fELF\x02', '64位原生库格式错误'
                offset = struct.unpack_from('<Q', data, 32)[0]
                size, count = struct.unpack_from('<HH', data, 54)
                for index in range(count):
                    entry = offset+index*size
                    if struct.unpack_from('<I', data, entry)[0] == 1:
                        assert struct.unpack_from('<Q', data, entry+48)[0] >= 16384, '64位原生库不支持16KB内存页'
        part.replace(args.output)
    with args.output.open('rb') as stream:
        checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
    args.output.with_suffix('.apk.sha256').write_text(checksum+'  '+args.output.name+'\n', encoding='utf-8')
    info = {'package':'xyz.karaoke.music.debug', 'versionName':version, 'versionCode':code,
            'bytes':args.output.stat().st_size, 'sha256':checksum, 'certificateSha256':digest[1],
            'models':4 if args.offline else len(catalog['models']), 'offline':args.offline, 'smbIncluded':True, 'pageAlignment':16384}
    args.output.with_suffix('.json').write_text(json.dumps(info, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(info, ensure_ascii=False))


if __name__ == '__main__':
    main()
