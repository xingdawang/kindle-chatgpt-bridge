import gzip
import http.client
import socket
import threading
import unittest

from app.server import create_server


class ServerTests(unittest.TestCase):
    def test_server_moves_to_next_port_when_preferred_is_busy(self):
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        occupied_port = blocker.getsockname()[1]
        config = {"sync": {}, "chatgpt": {}, "kindle": {}}
        server = None
        try:
            server = create_server("127.0.0.1", occupied_port, 2, config)
            self.assertNotEqual(server.server_port, occupied_port)
            self.assertLessEqual(server.server_port, occupied_port + 2)
        finally:
            if server:
                server.server_close()
            blocker.close()

    def test_versioned_static_assets_are_compressed_and_cached(self):
        config = {"sync": {}, "chatgpt": {}, "kindle": {}}
        server = create_server("127.0.0.1", 0, 0, config)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        try:
            connection.request(
                "GET",
                "/static/app.js?v=test",
                headers={"Accept-Encoding": "gzip"},
            )
            response = connection.getresponse()
            packed = response.read()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Content-Encoding"), "gzip")
            self.assertIn("immutable", response.getheader("Cache-Control"))
            self.assertIn(b"function", gzip.decompress(packed))

            etag = response.getheader("ETag")
            connection.request(
                "GET",
                "/static/app.js?v=test",
                headers={"If-None-Match": etag},
            )
            cached = connection.getresponse()
            self.assertEqual(cached.status, 304)
            self.assertEqual(cached.read(), b"")
        finally:
            connection.close()
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)


if __name__ == "__main__":
    unittest.main()
