"""刷新网页内嵌的试玩数据。先从 UI预览 目录生成试玩 HTML。"""
import base64
import gzip
import re
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TRIAL = ROOT.parent / 'UI预览' / '云朵音乐网页试玩.html'
GUIDE = ROOT / '云朵音乐使用说明.html'
NAVIGATION = ROOT / 'tools' / 'guide_trial_navigation.js'


def add_navigation(trial):
    script = trial.decode('utf-8')
    await_play = '        await fileAudio.play();\n        if(!song.recordingId&&!song.navidromeDemo){'
    ready = '  const browserLibraryReady = native ? null : restoreFiles();'
    if script.count(await_play) != 1 or script.count(ready) != 1:
        raise ValueError('试玩页的播放或曲库初始化接口已变化，请检查快捷入口。')
    script = script.replace(await_play, '''        if(args.autoplay !== false)await fileAudio.play();
        if(args.autoplay !== false && !song.recordingId&&!song.navidromeDemo){''', 1)
    script = script.replace(ready, ready + '\n' + NAVIGATION.read_text(encoding='utf-8').rstrip(), 1)
    return script.encode('utf-8')


def main():
    trial = TRIAL.read_bytes()
    if b'id="beginTrial"' not in trial:
        raise ValueError(f'试玩文件缺少开始入口 {TRIAL}')
    data = base64.b64encode(gzip.compress(add_navigation(trial), compresslevel=9, mtime=0)).decode('ascii')
    payload = '\n' + '\n'.join(textwrap.wrap(data, 120)) + '\n'
    guide = GUIDE.read_text(encoding='utf-8')
    pattern = r'(<script type="application/octet-stream" id="trial-payload">).*?(</script>)'
    result, count = re.subn(pattern, lambda match: match[1] + payload + match[2], guide, flags=re.S)
    if count != 1:
        raise ValueError('使用说明只应有一个试玩数据区')
    GUIDE.write_text(result, encoding='utf-8', newline='\n')
    print(f'{GUIDE.name}  {GUIDE.stat().st_size:,} 字节')


if __name__ == '__main__':
    main()
