"""开发入口的真实HTTP边界与中文资源验证，不启动图形界面。"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import http.client
import json
import hashlib
import importlib.util
import re
from pathlib import Path
import threading
import unittest
from unittest.mock import patch
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('dev_server', ROOT / 'tools/dev_server.py')
server_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server_module)


class DevEntryTests(unittest.TestCase):
    def test_audio_ranges_preserve_seek(self):
        payload = b'0123456789'
        with patch.object(server_module, 'completed_sample', return_value={}), patch.object(Path, 'read_bytes', return_value=payload):
            client = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
            client.request('GET', '/dev-fixtures/completed/source.wav', headers={'Range':'bytes=3-6'})
            response = client.getresponse()
            self.assertEqual(206, response.status)
            self.assertEqual('bytes 3-6/10', response.getheader('Content-Range'))
            self.assertEqual(b'3456', response.read())
            client.close()
    @classmethod
    def setUpClass(cls):
        cls.server = server_module.ThreadingHTTPServer(('127.0.0.1', 0), server_module.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def request(self, path):
        client = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        client.request('GET', path)
        response = client.getresponse()
        status, body = response.status, response.read()
        client.close()
        return status, body

    def test_diff_pitcher_reports_completed_audio_and_removes_finished_job(self):
        job = 'c2e8695d-cfa0-4d12-9ccf-8c4ca504937f'
        status_url = '/dev-local/diff-pitcher/progress/' + job
        ready, advance, advanced, finish = (threading.Event() for _ in range(4))
        audio = b'corrected wav'

        def correct(command, cancel):
            progress = Path(command[command.index('--progress-file') + 1])
            ready.set()
            if not advance.wait(5):
                raise RuntimeError('测试未允许开始修音')
            progress.write_text('0/48000\n12000/48000\n24000/', encoding='ascii')
            advanced.set()
            if not finish.wait(5):
                raise RuntimeError('测试未允许完成修音')
            Path(command[6]).write_bytes(audio)
            return server_module.subprocess.CompletedProcess(command, 0)

        def post():
            with closing(http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=8)) as client:
                client.request('POST', '/dev-local/diff-pitcher', body=b'voice', headers={
                    'X-Karaoke-Diff-Pitcher': '1',
                    'X-Karaoke-Reference': '/dev-fixtures/completed/vocals.wav',
                    'X-Karaoke-Job': job,
                })
                response = client.getresponse()
                return response.status, response.getheader('Content-Type'), response.read()

        self.assertEqual(404, self.request(status_url)[0])
        with (patch.object(server_module, 'pitcher_reference', return_value=Path('reference.wav')),
              patch.object(server_module, 'pitcher_runtime', return_value=('python', 'checkout', 'weights')),
              patch.object(server_module, 'run_pitcher', side_effect=correct),
              ThreadPoolExecutor(max_workers=1) as pool):
            response = pool.submit(post)
            try:
                self.assertTrue(ready.wait(5))
                status, body = self.request(status_url)
                self.assertEqual(200, status)
                self.assertEqual({'processed': 0, 'total': None}, json.loads(body))
                advance.set()
                self.assertTrue(advanced.wait(5))
                status, body = self.request(status_url)
                self.assertEqual(200, status)
                self.assertEqual({'processed': 0.5, 'total': 2}, json.loads(body))
            finally:
                advance.set()
                finish.set()
            self.assertEqual((200, 'audio/wav', audio), response.result(5))
            with server_module._pitcher_lock:
                self.assertEqual(404, self.request(status_url)[0])

    def test_desktop_correction_stages_voice_and_reference_separately(self):
        def correct(command, cancel):
            self.assertEqual(b'voice', Path(command[4]).read_bytes())
            self.assertEqual(b'guide', Path(command[5]).read_bytes())
            self.assertEqual('original-weights', command[8])
            Path(command[6]).write_bytes(b'corrected')
            return server_module.subprocess.CompletedProcess(command, 0)

        def post(reference_bytes):
            with closing(http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)) as client:
                client.request('POST', '/dev-local/diff-pitcher', b'voiceguide', {
                    'X-Karaoke-Diff-Pitcher': '1',
                    'X-Karaoke-Reference-Bytes': str(reference_bytes),
                })
                response = client.getresponse()
                return response.status, response.read()

        self.assertEqual(400, post(10)[0])
        with (patch.object(server_module, 'pitcher_runtime', return_value=('python', 'checkout', 'original-weights')),
              patch.object(server_module, 'run_pitcher', side_effect=correct)):
            self.assertEqual((200, b'corrected'), post(5))

    def test_cancel_only_stops_the_requested_pitcher_worker(self):
        import sys
        job = 'c2e8695d-cfa0-4d12-9ccf-8c4ca504937f'
        cancel = threading.Event()
        with tempfile.TemporaryDirectory() as folder, server_module.track_pitcher_progress(job, Path(folder), cancel):
            def stop(key):
                with closing(http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)) as client:
                    client.request('POST', '/dev-local/diff-pitcher/cancel/'+key,
                                   headers={'X-Karaoke-Diff-Pitcher':'1'})
                    return client.getresponse().status
            self.assertEqual(404, stop(job[:-1]+'0'))
            self.assertFalse(cancel.is_set())
            with ThreadPoolExecutor(max_workers=1) as pool:
                result = pool.submit(server_module.run_pitcher, [sys.executable,'-c','import time; time.sleep(5)'], cancel)
                self.assertEqual(204, stop(job))
                self.assertIsNone(result.result(2))
        self.assertEqual(404, stop(job))

    def test_default_entry_runs_the_android_html_directly(self):
        with urllib.request.urlopen(f'http://127.0.0.1:{self.server.server_port}/', timeout=3) as response:
            self.assertEqual(response.geturl(), f'http://127.0.0.1:{self.server.server_port}/app/index.html')
            self.assertEqual(response.read(), (ROOT / 'web/app/index.html').read_bytes())

    def test_archived_shell_uses_real_player(self):
        status, body = self.request('/preview-archive')
        self.assertEqual(status, 200)
        text = body.decode('utf-8')
        self.assertIn('app/native-player.js', text)
        self.assertIn('previewDarkMode', text)
        self.assertNotIn('所有音频操作均为演示', text)
        self.assertNotIn('data-state="complete"', text)
        self.assertIn('data-state="library"', text)

    def test_shared_frontend_is_served(self):
        status, body = self.request('/app/native-player.js')
        self.assertEqual(status, 200)
        self.assertIn('播放队列', body.decode('utf-8'))

    def test_shell_loads_the_same_app_styles_and_scripts_in_order(self):
        _, page = self.request('/app/index.html')
        _, shell = self.request('/preview-archive')
        resources = r'(?:<link rel="stylesheet" href|<script src)="([^"]+)"'
        app_urls = re.findall(resources, page.decode('utf-8'))
        shell_urls = re.findall(resources, shell.decode('utf-8'))
        self.assertEqual([f'app/{url}' for url in app_urls],
                         [url for url in shell_urls if url.removeprefix('app/') in app_urls])

    def test_karaoke_stage_layout_is_defined_in_the_shared_page(self):
        marker = 'id="homePage" class="page home-page scoring-stage"'
        html = (ROOT / 'web/app/index.html').read_text(encoding='utf-8')
        self.assertIn(marker, html)
        status, body = self.request('/app/mount.js')
        self.assertEqual(status, 200)
        mounted = json.loads(body.decode('utf-8').split('=', 1)[1].removesuffix(';'))
        self.assertIn(marker, mounted)

    def test_only_public_model_catalog_json_is_served(self):
        status, body = self.request('/app/separation-model.json')
        self.assertEqual(status, 200)
        catalog = json.loads(body)
        self.assertEqual({m['kind'] for m in catalog['models']}, {'demucs'})
        self.assertEqual(catalog['defaultModel'], 'demucs-htdemucs-onnx')
        self.assertEqual(self.request('/app/private.json')[0], 404)

    def test_completed_sample_requires_all_verified_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            media = root / 'media'
            media.mkdir()
            entries = []
            for name in ('source.wav', 'accompaniment.wav', 'vocals.wav'):
                data = ('test-' + name).encode()
                (media / name).write_bytes(data)
                entries.append({'name': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
            config = root / 'tools/fixtures/completed-song.json'
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps(dict(id='sample',title='示例',artist='示例',album='示例',genre='示例',duration=1,modelId='spleeter',files=entries)),encoding='utf-8')
            with patch.object(server_module, 'ROOT', root), patch.object(server_module, 'DEV_MEDIA', media):
                status, body = self.request('/dev-fixtures/completed-song.json')
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)['accompaniment']['status'], 'ready')
                (media / 'vocals.wav').write_bytes(b'x' * len(b'test-vocals.wav'))
                self.assertEqual(self.request('/dev-fixtures/completed-song.json')[0], 404)
                self.assertEqual(self.request('/dev-fixtures/completed/accompaniment.wav')[0], 404)

    def test_mount_is_generated_without_scripts(self):
        status, body = self.request('/app/mount.js')
        self.assertEqual(status, 200)
        text = body.decode('utf-8')
        self.assertIn('musicPage', text)
        self.assertIn('drawerImport', text)
        self.assertNotIn('songsPage', text)
        self.assertNotIn('<script', text)

    def test_parent_traversal_is_denied(self):
        self.assertEqual(self.request('/app/%2e%2e/README.md')[0], 403)

    def test_windows_separator_is_denied(self):
        self.assertEqual(self.request('/app/%5c..%5cREADME.md')[0], 403)

    def test_git_data_is_not_served(self):
        self.assertEqual(self.request('/.git/config')[0], 404)

    def test_startup_failure_is_written_to_error_log(self):
        spec = importlib.util.spec_from_file_location('music_start', ROOT / 'tools/start.py')
        start = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(start)
        with tempfile.TemporaryDirectory() as directory:
            start.ROOT = Path(directory)
            try:
                with patch('sys.argv', ['start.py', '--verify-only']), patch.object(start.subprocess, 'run', side_effect=RuntimeError('测试依赖检查失败')):
                    self.assertEqual(start.main(), 1)
                error = start.ROOT / 'logs/error.log'
                self.assertIn('开发入口启动失败', error.read_text(encoding='utf-8'))
            finally:
                for name in ('正常', '错误'):
                    logger = start.logging.getLogger(name)
                    for handler in list(logger.handlers):
                        handler.close()
                        logger.removeHandler(handler)


if __name__ == '__main__':
    unittest.main()
