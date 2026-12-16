"""刷新四屏说明内嵌的试玩数据。先从 UI预览 目录生成试玩 HTML。"""
import base64
import gzip
import re
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TRIAL = ROOT.parent / 'UI预览' / '云朵音乐网页试玩.html'
GUIDE = ROOT / '云朵音乐使用说明.html'


def main():
    trial = TRIAL.read_bytes()
    if b'id="beginTrial"' not in trial:
        raise ValueError(f'试玩文件缺少开始入口 {TRIAL}')
    data = base64.b64encode(gzip.compress(trial, compresslevel=9, mtime=0)).decode('ascii')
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
