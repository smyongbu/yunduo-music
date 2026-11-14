"""开发入口的真实HTTP边界与中文资源验证，不启动图形界面。"""
import http.client
import json
import importlib.util
from pathlib import Path
import threading
import unittest
from unittest.mock import patch
import tempfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('dev_server', ROOT / 'tools/dev_server.py')
server_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server_module)


class DevEntryTests(unittest.TestCase):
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

    def test_formal_shell_uses_real_player(self):
        status, body = self.request('/')
        self.assertEqual(status, 200)
        text = body.decode('utf-8')
        self.assertIn('app/native-player.js', text)
        self.assertIn('previewDarkMode', text)
        self.assertNotIn('所有音频操作均为演示', text)
        self.assertNotIn('data-state="complete"', text)

    def test_shared_frontend_is_served(self):
        status, body = self.request('/app/native-player.js')
        self.assertEqual(status, 200)
        self.assertIn('播放队列', body.decode('utf-8'))

    def test_only_public_model_catalog_json_is_served(self):
        status, body = self.request('/app/separation-model.json')
        self.assertEqual(status, 200)
        catalog = json.loads(body)
        self.assertEqual({m['kind'] for m in catalog['models']}, {'spleeter', 'uvr'})
        self.assertEqual(len(catalog['models']), 2)
        self.assertEqual(self.request('/app/private.json')[0], 404)

    def test_mount_is_generated_without_scripts(self):
        status, body = self.request('/app/mount.js')
        self.assertEqual(status, 200)
        text = body.decode('utf-8')
        self.assertIn('musicPage', text)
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
