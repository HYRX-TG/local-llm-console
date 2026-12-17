#!/usr/bin/env python3
"""
Local LLM Console server.

Serves the single-file dashboard and a same-origin CORS proxy so the page can
read metrics from local inference engines (Basalt / Strata / Ollama / any
OpenAI-compatible server) that do not send CORS headers.

Usage:
    python server.py [--port 8788]

Then open http://127.0.0.1:8788/
"""
import argparse
import os
import sys
import urllib.parse
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1"}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):  # quieter logs
        sys.stderr.write("[console] " + (fmt % args) + "\n")

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type,Authorization")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _is_proxy(self):
        return urllib.parse.urlparse(self.path).path == "/proxy"

    def _proxy(self, method="GET"):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)
        target = qs.get("url", [""])[0]
        if not target:
            self.send_response(400)
            self.end_headers()
            return
        u = urllib.parse.urlparse(target)
        if u.scheme not in ("http", "https") or u.hostname not in ALLOWED_HOSTS:
            self.send_response(403)
            self.end_headers()
            self.wfile.write(b"only http://127.0.0.1 / localhost targets allowed")
            return

        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        req = urllib.request.Request(target, data=body, method=method)
        ctype = self.headers.get("Content-Type")
        if ctype:
            req.add_header("Content-Type", ctype)
        accept = self.headers.get("Accept")
        if accept:
            req.add_header("Accept", accept)

        try:
            resp = urllib.request.urlopen(req, timeout=600)
        except urllib.error.HTTPError as e:
            self.send_response(e.code)
            self.send_header("Content-Type", e.headers.get("Content-Type", "text/plain"))
            self._cors()
            self.end_headers()
            self.wfile.write(e.read() or b"")
            return
        except Exception as e:
            self.send_response(502)
            self.send_header("Content-Type", "text/plain")
            self._cors()
            self.end_headers()
            self.wfile.write(str(e).encode())
            return

        self.send_response(resp.status)
        self.send_header("Content-Type", resp.headers.get("Content-Type", "application/octet-stream"))
        self.send_header("Cache-Control", "no-cache")
        self._cors()
        # stream body; close connection at end (HTTP/1.0 default)
        self.end_headers()
        # read1 returns as soon as any bytes are available (SSE friendly); read(n) blocks for n bytes
        read = getattr(resp, "read1", None) or resp.read
        try:
            while True:
                chunk = read(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except Exception:
            pass

    def do_GET(self):
        if self._is_proxy():
            self._proxy("GET")
        else:
            super().do_GET()

    def do_POST(self):
        if self._is_proxy():
            self._proxy("POST")
        else:
            self.send_response(405)
            self.end_headers()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8788)
    args = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Local LLM Console:  http://127.0.0.1:{args.port}/")
    print("Press Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
