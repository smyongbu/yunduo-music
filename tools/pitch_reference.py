"""本机开发页的原唱音准缓存，按分离人声内容和模型区分。"""
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
import hashlib
import os
import subprocess
import threading

TOOLS = Path(__file__).resolve().parent
RUNTIME = Path(os.environ.get('KARAOKE_PITCH_RUNTIME') or Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'karaoke-pitch-compare')
MODELS = ('rmvpe', 'crepe')
_jobs = {}
_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=1)


@lru_cache(maxsize=32)
def _digest(source, size, modified):
    with source.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def cache_path(source, model):
    if model not in MODELS:
        raise ValueError('未知音准模型')
    stat = source.stat()
    digest = _digest(source, stat.st_size, stat.st_mtime_ns)
    return TOOLS / 'dev-media/pitch-v1' / digest / (model + '.json')


def _generate(source, target, model):
    python = RUNTIME / 'cpu/Scripts/python.exe'
    subprocess.run([str(python), str(TOOLS / 'extract_pitch.py'), str(source), str(target), model],
                   check=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


def reference(source, model):
    target = cache_path(source, model)
    with _lock:
        if target.is_file():
            _jobs.pop(target, None)
            return target.read_bytes()
        job = _jobs.get(target)
        if job is None:
            _jobs[target] = _pool.submit(_generate, source, target, model)
        elif job.done():
            del _jobs[target]
            job.result()
    return None
