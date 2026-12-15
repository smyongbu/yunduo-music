"""同一套正式前端的手机外壳浏览入口；只监听本机，不提供任意文件读取。"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import unquote, urlsplit
import hashlib
import argparse
import json
import logging
import mimetypes
import re
import os
import subprocess
import threading
import tempfile
import shutil
import math
if __name__ == '__main__':
    from pitch_reference import reference
    from diff_pitcher import RATE as PITCHER_RATE, REVISION as PITCHER_REVISION
else:
    from tools.pitch_reference import reference
    from tools.diff_pitcher import RATE as PITCHER_RATE, REVISION as PITCHER_REVISION

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
PREVIEW = ROOT.parent / "UI预览"

DEEP_FILTER_ROOT = ROOT.parents[2] / "共享模型仓库" / "deepfilternet3-web" / "workadventure-0.2.0"
DEEP_FILTER_ASSETS = {
    "deepfilternet.js": (3735, "text/javascript"),
    "assets/deepfilternet-worklet-processor.js": (21759, "text/javascript"),
    "assets/deepfilternet/df_bg.wasm": (14643565, "application/wasm"),
    "assets/deepfilternet/DeepFilterNet3_onnx.tar.gz": (7983136, "application/octet-stream"),
}

DEV_MEDIA = ROOT / "tools/dev-media/completed"
PITCH_COMPARISON = ROOT / "tools/dev-media/local/pitch-comparison.json"
LOCAL_MEDIA = ROOT / "tools/dev-media/local"
QINGTIAN_MODELS = ("uvr-mdx-net-voc-ft", "demucs-htdemucs-onnx")
QINGTIAN_AUDIO = r'/dev-local/qingtian-stems/(?:' + '|'.join(QINGTIAN_MODELS) + r')/(?:vocals|accompaniment)[.]wav'
_sample_checks = {}
_lyrics_lock = threading.Lock()
_pitcher_lock = threading.Lock()
_pitcher_jobs_lock = threading.Lock()
_pitcher_jobs = {}
_PITCHER_JOB_ID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
_PITCHER_AUDIO_LIMIT = 32 * 1024 * 1024


@contextmanager
def track_pitcher_progress(job_id, folder, cancel):
    if job_id is None:
        yield None
        return
    path = folder / 'progress'
    path.touch()
    with _pitcher_jobs_lock:
        _pitcher_jobs[job_id] = (path, cancel)
    try:
        yield path
    finally:
        # End all reads before the enclosing temporary directory is removed.
        with _pitcher_jobs_lock:
            _pitcher_jobs.pop(job_id, None)


def pitcher_progress(job_id):
    with _pitcher_jobs_lock:
        job = _pitcher_jobs.get(job_id)
        if job is None:
            return None
        path, _ = job
        lines = path.read_text(encoding='ascii').split('\n')
    # Ignore an unfinished line while the worker is publishing its latest block.
    if len(lines) == 1:
        return {'processed': 0, 'total': None}
    processed, total = map(int, lines[-2].split('/'))
    return {'processed': processed / PITCHER_RATE, 'total': total / PITCHER_RATE}


def run_pitcher(command, cancel):
    if cancel.is_set():
        return None
    with subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as worker:
        try:
            for _ in range(14400):
                if cancel.is_set():
                    worker.kill()
                    worker.communicate()
                    return None
                try:
                    _, errors = worker.communicate(timeout=.25)
                    return subprocess.CompletedProcess(command, worker.returncode, stderr=errors)
                except subprocess.TimeoutExpired:
                    continue
            raise subprocess.TimeoutExpired(command, 3600)
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.communicate()


def pitcher_runtime():
    local = Path(os.environ.get('LOCALAPPDATA', Path.home()))
    checkout = local / 'karaoke-diffpitcher'
    python = local / 'karaoke-pitch-compare/cpu/Scripts/python.exe'
    models = Path(os.environ.get('SHARED_MODEL_ROOT', ROOT.parents[2] / '共享模型仓库'))
    weights = models / 'diff-pitcher' / PITCHER_REVISION
    return python, checkout, weights


def pitcher_reference(stem):
    if stem == '/dev-fixtures/completed/vocals.wav':
        completed_sample()
        return DEV_MEDIA / 'vocals.wav'
    if not re.fullmatch(r'/dev-local/[0-9]+[.](?:mp3|wav)|' + QINGTIAN_AUDIO, stem):
        raise ValueError('参考人声音轨无效')
    if not any(result.get('vocalsUrl') == stem for song in development_songs()
               for result in song.get('accompanimentByModel', {'default': song.get('accompaniment') or {}}).values()):
        raise ValueError('参考人声音轨不存在')
    return LOCAL_MEDIA / stem.removeprefix('/dev-local/')



def development_songs():
    songs = json.loads((LOCAL_MEDIA / "songs.json").read_text(encoding="utf-8"))
    for song in songs:
        if song["id"] != "dev-local-3":
            continue
        existing = song["accompaniment"]
        variants = {existing["modelId"]: existing}
        for model_id in QINGTIAN_MODELS:
            folder = LOCAL_MEDIA / "qingtian-stems" / model_id
            if all((folder / f"{stem}.wav").is_file() for stem in ("vocals", "accompaniment")):
                url = f"/dev-local/qingtian-stems/{model_id}"
                variants[model_id] = dict(status="ready", modelId=model_id,
                                          url=f"{url}/accompaniment.wav", vocalsUrl=f"{url}/vocals.wav")
        song["accompanimentByModel"] = variants
    return songs

def completed_sample():
    manifest = json.loads((ROOT / 'tools/fixtures/completed-song.json').read_text(encoding='utf-8'))
    for entry in manifest['files']:
        file = DEV_MEDIA / entry['name']
        stat = file.stat()
        signature = (stat.st_size, stat.st_mtime_ns)
        if stat.st_size != entry['bytes']:
            raise FileNotFoundError('示例音轨不完整')
        key = (str(file), entry['sha256'])
        if _sample_checks.get(key) != signature:
            digest = hashlib.sha256()
            with file.open('rb') as stream:
                for chunk in iter(lambda: stream.read(131072), b''):
                    digest.update(chunk)
            if digest.hexdigest() != entry['sha256']:
                raise FileNotFoundError('示例音轨校验失败')
            _sample_checks[key] = signature
    return manifest


def shell():
    text = (PREVIEW / "打开预览.html").read_text(encoding="utf-8")
    app = (WEB / "app/index.html").read_text(encoding="utf-8")
    styles = re.findall(r'<link rel="stylesheet" href="([^"]+)">', app)
    scripts = re.findall(r'<script src="([^"]+)"></script>', app)
    text = re.sub(r'\s*<link rel="stylesheet" href="app/style[.]css[^"]*">', '', text)
    text = re.sub(r'\s*<script src="app/app[.]js[^"]*"></script>', '', text)
    if PITCH_COMPARISON.is_file():
        text = text.replace('</head>', '<meta name="waveform-comparison" content="/dev-local/waveform-comparison.html"></head>', 1)
        text = text.replace('</head>', '<meta name="pitch-comparison" content="/dev-local/pitch-comparison.html"></head>', 1)
    text = text.replace('</head>', ''.join(f'<link rel="stylesheet" href="app/{name}">' for name in styles)
        + '<link rel="stylesheet" href="app/preview-shell.css"><script src="app/preview-shell.js"></script></head>')
    text = text.replace('</body>', ''.join(f'<script src="app/{name}"></script>' for name in scripts) + '</body>')
    text = text.replace('<p>安卓 K 歌界面预览，可体验选歌与人声分离流程，所有音频操作均为演示。</p>', '')
    text = text.replace('</h1>', '</h1><div class="preview-theme-controls"><label><input id="previewDarkMode" type="checkbox" role="switch">暗黑模式</label></div>', 1)
    text = re.sub(r'<button data-state="(?:settings|selected|processing|complete|error)">.*?</button>', '', text)
    return text.encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        match = re.fullmatch(r'/dev-local/diff-pitcher/cancel/(' + _PITCHER_JOB_ID + r')', urlsplit(self.path).path)
        if match:
            if self.headers.get('X-Karaoke-Diff-Pitcher') != '1':
                self.send_error(403)
                return
            with _pitcher_jobs_lock:
                job = _pitcher_jobs.get(match.group(1))
                if job:
                    job[1].set()
            self.send_response(204 if job else 404)
            self.end_headers()
            return
        if urlsplit(self.path).path == '/dev-local/export-audio':
            self.export_audio()
            return
        if urlsplit(self.path).path == '/dev-local/diff-pitcher':
            self.correct_recording()
            return
        if urlsplit(self.path).path != '/dev-local/lyrics':
            self.send_error(404)
            return
        if self.headers.get('X-Karaoke-Lyrics') != '1':
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= 100000:
                raise ValueError()
            request = json.loads(self.rfile.read(length))
            stem, lines, language = request['stem'], request['lines'], request['language']
            if (not isinstance(lines, list) or len(lines) > 500 or
                    (language not in ('zh', 'en', 'ja', 'ko') and (language is not None or lines))):
                raise ValueError()
            for row in lines:
                if not 0 <= float(row['time']) < 7200 or not isinstance(row['text'], str) or len(row['text']) > 300:
                    raise ValueError()
            lines.sort(key=lambda row: float(row['time']))
            allowed = any(result.get('vocalsUrl') == stem for song in development_songs()
                          for result in song.get('accompanimentByModel', {'default': song.get('accompaniment') or {}}).values())
            if not allowed or not re.fullmatch(r'/dev-local/[0-9]+[.](?:mp3|wav)|' + QINGTIAN_AUDIO, stem):
                self.send_error(404)
                return
        except (ValueError, TypeError, KeyError, AttributeError):
            self.send_error(400)
            return
        if not _lyrics_lock.acquire(blocking=False):
            self.send_error(409)
            return
        try:
            python = os.environ.get('KARAOKE_LYRIC_PYTHON') or Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'karaoke-lyrics/Scripts/python.exe'
            result = subprocess.run([str(python), str(ROOT / 'tools/lyric_transcription.py'),
                                     str(LOCAL_MEDIA / stem.removeprefix('/dev-local/'))],
                                    input=json.dumps({'lines': lines, 'language': language}).encode('utf-8'),
                                    capture_output=True, timeout=600, check=True)
            data = result.stdout
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, subprocess.SubprocessError):
            logging.exception('本机歌词识别失败')
            self.send_error(503)
        finally:
            _lyrics_lock.release()

    def export_audio(self):
        formats = {'mp3': ('libmp3lame', 'audio/mpeg'), 'flac': ('flac', 'audio/flac')}
        target = self.headers.get('X-Karaoke-Export')
        if target not in formats:
            self.send_error(400)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 44 <= length <= 128 * 1024 * 1024:
                raise ValueError()
        except ValueError:
            self.send_error(413)
            return
        codec, mime = formats[target]
        try:
            with tempfile.TemporaryDirectory() as directory:
                source = Path(directory) / 'source.wav'
                output = Path(directory) / f'export.{target}'
                with source.open('wb') as stream:
                    for offset in range(0, length, 65536):
                        block = self.rfile.read(min(65536, length - offset))
                        if not block:
                            raise ValueError('录音上传中断')
                        stream.write(block)
                subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'wav', '-i', str(source),
                                '-map', '0:a:0', '-map', '0:v?', '-c:a', codec, '-c:v', 'copy',
                                str(output)], check=True, timeout=120, capture_output=True)
                self.send_response(200)
                self.send_header('Content-Type', mime)
                self.send_header('Content-Length', str(output.stat().st_size))
                self.end_headers()
                with output.open('rb') as stream:
                    shutil.copyfileobj(stream, self.wfile)
        except (OSError, ValueError, subprocess.SubprocessError):
            logging.exception('录音格式转换失败')
            self.send_error(503)

    def correct_recording(self):
        if self.headers.get('X-Karaoke-Diff-Pitcher') != '1':
            self.send_error(403)
            return
        try:
            length = int(self.headers.get('Content-Length', 0))
            reference_bytes = int(self.headers.get('X-Karaoke-Reference-Bytes', 0))
            offset = float(self.headers.get('X-Karaoke-Offset', 0))
            rate = float(self.headers.get('X-Karaoke-Rate', 1))
            job_id = self.headers.get('X-Karaoke-Job')
            if job_id is not None and not re.fullmatch(_PITCHER_JOB_ID, job_id):
                raise ValueError()
            if (not 0 <= reference_bytes <= _PITCHER_AUDIO_LIMIT
                    or not 0 < length - reference_bytes <= _PITCHER_AUDIO_LIMIT
                    or not math.isfinite(offset) or not 0 <= offset < 7200 or not 0.5 <= rate <= 2):
                raise ValueError()
            stem = None if reference_bytes else pitcher_reference(self.headers.get('X-Karaoke-Reference', ''))
        except (ValueError, OSError):
            self.send_error(400)
            return
        if not _pitcher_lock.acquire(blocking=False):
            self.send_error(409)
            return
        try:
            cancel = threading.Event()
            python, checkout, weights = pitcher_runtime()
            with (tempfile.TemporaryDirectory(prefix='karaoke-diff-pitcher-') as tmp,
                  track_pitcher_progress(job_id, Path(tmp), cancel) as progress):
                folder = Path(tmp)
                voice, output = folder / 'voice', folder / 'corrected.wav'
                self.read_pitcher_audio(voice, length - reference_bytes)
                if reference_bytes:
                    stem = folder / 'reference'
                    self.read_pitcher_audio(stem, reference_bytes)
                command = [str(python), '-X', 'utf8', str(ROOT / 'tools/diff_pitcher.py'),
                           str(voice), str(stem), str(output), str(checkout),
                           str(weights), '--offset', str(offset), '--rate', str(rate)]
                if progress is not None:
                    command += ['--progress-file', str(progress)]
                result = run_pitcher(command, cancel)
                if result is None or cancel.is_set():
                    self.send_response(204)
                    self.end_headers()
                    return
                if result.returncode:
                    logging.error('Diff-Pitcher 运行失败：%s',
                                  result.stderr.decode('utf-8', errors='replace')[-5000:])
                    self.send_error(422 if reference_bytes and result.returncode == 2 else 503)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'audio/wav')
                self.send_header('Content-Length', str(output.stat().st_size))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                with output.open('rb') as source:
                    shutil.copyfileobj(source, self.wfile)
        except (ValueError, OSError, subprocess.SubprocessError):
            logging.exception('本机修音未完成')
            try:
                self.send_error(503)
            except OSError:
                pass
        finally:
            _pitcher_lock.release()

    def read_pitcher_audio(self, path, remaining):
        with path.open('wb') as target:
            while remaining:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    raise ValueError('音频上传不完整')
                target.write(chunk)
                remaining -= len(chunk)

    def do_GET(self):
        route = unquote(urlsplit(self.path).path)
        try:
            if route == "/":
                self.send_response(302)
                self.send_header("Location", "/app/index.html")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if route in ("/preview-archive", "/打开预览.html"):
                data, mime = shell(), "text/html"
            elif route in ('/pitch-lab', '/pitch-lab.css', '/pitch-lab.js'):
                asset = 'pitch-lab.html' if route == '/pitch-lab' else route[1:]
                data, mime = (ROOT / 'tools' / asset).read_bytes(), mimetypes.guess_type(asset)[0]
            elif route == '/pitch-lab/comparison':
                report = ROOT / 'tools/dev-media/local/pitch-lab-comparison.html'
                mime = 'text/html'
                try:
                    data = report.read_bytes()
                except FileNotFoundError:
                    data = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                            '<title>清唱修音对比</title><style>:root{color-scheme:dark}'
                            'body{margin:0;padding:16px;font-family:system-ui}</style>'
                            '<p>这台电脑暂无清唱修音对比报告。</p></html>').encode('utf-8')
            elif match := re.fullmatch(r'/dev-local/diff-pitcher/progress/(' + _PITCHER_JOB_ID + r')', route):
                progress = pitcher_progress(match[1])
                if progress is None:
                    self.send_error(404)
                    return
                data, mime = json.dumps(progress).encode('utf-8'), 'application/json'
            elif route.startswith('/dev-local/deep-filter/'):
                asset = route.removeprefix('/dev-local/deep-filter/')
                if asset not in DEEP_FILTER_ASSETS:
                    self.send_error(404)
                    return
                size, mime = DEEP_FILTER_ASSETS[asset]
                path = DEEP_FILTER_ROOT / asset
                if path.stat().st_size != size:
                    self.send_error(404)
                    return
                data = path.read_bytes()
            elif route == '/dev-local/separation-comparison.html':
                data, mime = (ROOT / 'tools/separation-comparison.html').read_bytes(), 'text/html'
            elif re.fullmatch(r'/dev-local/separation-comparison/(?:original|(?:spleeter|uvr|demucs)-(?:vocals|accompaniment))[.]wav', route):
                data, mime = (ROOT / 'tools/dev-media/local/separation-comparison' / Path(route).name).read_bytes(), 'audio/wav'
            elif route == '/dev-local/songs.json':
                data, mime = json.dumps(development_songs(), ensure_ascii=False).encode("utf-8"), 'application/json'
            elif re.fullmatch(QINGTIAN_AUDIO, route):
                data, mime = (LOCAL_MEDIA / route.removeprefix('/dev-local/')).read_bytes(), 'audio/wav'
            elif route in ('/dev-local/pitch-comparison.html', '/dev-local/waveform-comparison.html'):
                data, mime = (ROOT / 'tools' / Path(route).name).read_bytes(), 'text/html'
            elif route in ('/dev-local/waveform/clip.wav', '/dev-local/waveform/bbc.png', '/dev-local/waveform/render.js'):
                asset = ROOT / 'tools/dev-media/local/waveform' / Path(route).name
                data, mime = asset.read_bytes(), mimetypes.guess_type(asset.name)[0]
            elif route == '/dev-local/pitch-comparison.json':
                data, mime = PITCH_COMPARISON.read_bytes(), 'application/json'
            elif match := re.fullmatch(r'(/dev-local/[0-9]+[.](?:mp3|wav)|/dev-fixtures/completed/vocals.wav|' + QINGTIAN_AUDIO + r')/pitch/(rmvpe|crepe)[.]json', route):
                if self.headers.get('X-Karaoke-Pitch') != '1':
                    self.send_error(403)
                    return
                stem, model = match.groups()
                if stem.startswith('/dev-local/'):
                    if not any(result.get('vocalsUrl') == stem for s in development_songs()
                               for result in s.get('accompanimentByModel', {'default': s.get('accompaniment') or {}}).values()):
                        self.send_error(404)
                        return
                    source = LOCAL_MEDIA / stem.removeprefix('/dev-local/')
                else:
                    completed_sample()
                    source = DEV_MEDIA / 'vocals.wav'
                data, mime = reference(source, model), 'application/json'
                if data is None:
                    self.send_response(202)
                    self.send_header('Cache-Control', 'no-store')
                    self.end_headers()
                    return
            elif re.fullmatch(r'/dev-local/[0-9]+[.](?:mp3|wav)', route):
                data, mime = (ROOT / 'tools/dev-media/local' / route.rsplit('/',1)[1]).read_bytes(), ('audio/wav' if route.endswith('.wav') else 'audio/mpeg')
            elif route == '/dev-fixtures/completed-song.json':
                manifest = completed_sample()
                song = {k:manifest[k] for k in ('id','title','artist','album','genre','duration')}
                song.update(url='/dev-fixtures/completed/source.wav', path='开发示例/source.wav', folder='开发示例', modified=0,
                            accompaniment={'status':'ready','modelId':manifest['modelId'],'url':'/dev-fixtures/completed/accompaniment.wav','vocalsUrl':'/dev-fixtures/completed/vocals.wav'})
                data, mime = json.dumps(song,ensure_ascii=False).encode('utf-8'), 'application/json'
            elif route in ('/dev-fixtures/completed/source.wav','/dev-fixtures/completed/accompaniment.wav','/dev-fixtures/completed/vocals.wav'):
                completed_sample()
                data, mime = (DEV_MEDIA / route.rsplit('/',1)[1]).read_bytes(), 'audio/wav'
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
            byte_range = self.headers.get('Range') if mime.startswith('audio/') else None
            total = len(data)
            if byte_range:
                match = re.fullmatch(r'bytes=(\d*)-(\d*)', byte_range)
                if not match or not any(match.groups()):
                    self.send_error(416); return
                start = int(match[1]) if match[1] else max(0, total-int(match[2]))
                end = min(total-1, int(match[2])) if match[1] and match[2] else total-1
                if start >= total or end < start:
                    self.send_response(416); self.send_header('Content-Range', f'bytes */{total}'); self.end_headers(); return
                data = data[start:end+1]
                self.send_response(206)
                self.send_header('Content-Range', f'bytes {start}-{end}/{total}')
            else:
                self.send_response(200)
            if mime.startswith('audio/'):
                self.send_header('Accept-Ranges', 'bytes')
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
        assert b'id="phoneApp"' in (WEB / 'app/index.html').read_bytes()
        assert (WEB / 'app/native-player.js').is_file()
        print('正式前端与预览外壳检查通过')
    else:
        ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()
