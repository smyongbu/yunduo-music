"""同一套正式前端的手机外壳浏览入口；只监听本机，不提供任意文件读取。"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit
import argparse
import json
import logging
import mimetypes
import re

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
PREVIEW = ROOT.parent / "UI预览"


def shell():
    text = (PREVIEW / "打开预览.html").read_text(encoding="utf-8")
    text = text.replace('</head>', '<link rel="stylesheet" href="app/native-player.css"><link rel="stylesheet" href="app/preview-shell.css"><script src="app/preview-shell.js"></script></head>')
    text = text.replace('</body>', '<script src="app/translations.js"></script><script src="app/native-player.js"></script></body>')
    text = text.replace('安卓 K 歌界面预览，可体验选歌与人声分离流程，所有音频操作均为演示。',
                        '听歌功能开发页，可导入真实音频播放；K歌使用两套内置分离模型，手机效果待验证。')
    text = text.replace('</h1>', '</h1><div class="preview-theme-controls"><label><input id="previewDarkMode" type="checkbox" role="switch">暗黑模式</label></div>', 1)
    text = re.sub(r'<button data-state="(?:settings|selected|processing|complete|error)">.*?</button>', '', text)
    return text.encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        route = unquote(urlsplit(self.path).path)
        try:
            if route in ("/", "/打开预览.html"):
                data, mime = shell(), "text/html"
            elif route == "/app/mount.js":
                html = (WEB / "app/index.html").read_text(encoding="utf-8")
                content = html.split('<div id="phoneApp">', 1)[1].split('</div><script src="app.js">', 1)[0]
                data = ('document.getElementById("phoneApp").innerHTML=' + json.dumps(content, ensure_ascii=False) + ';').encode('utf-8')
                mime = 'application/javascript'
            else:
                if '\\' in route or '..' in Path(route).parts:
                    self.send_error(403); return
                base = WEB if route.startswith(("/app/", "/assets/")) else PREVIEW
                target = (base / route.lstrip('/')).resolve()
                if not target.is_relative_to(base.resolve()):
                    self.send_error(403); return
                if route != '/app/separation-model.json' and target.suffix not in ('.html', '.css', '.js', '.otf', '.woff2', '.svg', '.png', '.jpg'):
                    self.send_error(404); return
                data = target.read_bytes()
                mime = mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
            self.send_response(200)
            self.send_header('Content-Type', mime + ('; charset=utf-8' if mime.startswith('text/') or 'javascript' in mime else ''))
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)
        except FileNotFoundError:
            self.send_error(404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            logging.exception('开发入口响应失败')
            self.send_error(500)

    def log_message(self, fmt, *args):
        # 不记录文件名、媒体内容或用户请求参数。
        pass


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=17897)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if args.check:
        assert b'native-player.js' in shell()
        assert (WEB / 'app/native-player.js').is_file()
        print('正式前端与预览外壳检查通过')
    else:
        ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
