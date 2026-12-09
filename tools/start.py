"""正式网页开发入口；不构建APK、不安装依赖。"""
from pathlib import Path
import argparse
import logging
import subprocess
import sys
import time
import urllib.request
import webbrowser

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    logs = ROOT / 'logs'
    logs.mkdir(exist_ok=True)
    normal = logging.getLogger('正常')
    normal.setLevel(logging.INFO)
    normal.addHandler(logging.FileHandler(logs / 'normal.log', encoding='utf-8'))
    errors = logging.getLogger('错误')
    errors.setLevel(logging.ERROR)
    errors.addHandler(logging.FileHandler(logs / 'error.log', encoding='utf-8'))
    try:
        normal.info('检查正式前端和手机预览外壳')
        subprocess.run([sys.executable, str(ROOT / 'tools/dev_server.py'), '--check'], check=True, cwd=ROOT)
        if args.verify_only:
            normal.info('入口静态检查通过')
            return 0
        url = 'http://127.0.0.1:17897/'
        def available():
            try:
                with urllib.request.urlopen(url, timeout=2) as response:
                    return (response.geturl() == url + 'app/index.html'
                            and b'native-player.js' in response.read())
            except Exception:
                return False
        if not available():
            with (logs / 'error.log').open('a', encoding='utf-8') as err:
                subprocess.Popen([sys.executable, str(ROOT / 'tools/dev_server.py'), '--port', '17897'], cwd=ROOT,
                                 stdout=subprocess.DEVNULL, stderr=err,
                                 creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            for _ in range(20):
                if available():
                    break
                time.sleep(.25)
            else:
                raise RuntimeError('开发页未就绪，请检查17897端口是否被其他程序占用')
        webbrowser.open(url)
        normal.info('正式开发页面已打开')
        return 0
    except Exception:
        errors.exception('开发入口启动失败')
        print('启动失败，请查看源码目录下 logs/error.log')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
