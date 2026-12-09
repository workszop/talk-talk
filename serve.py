#!/usr/bin/env python3
"""Serve Talk Talk locally with the headers that make the page cross-origin isolated.

    python3 serve.py [port]        (default 8123), then open http://127.0.0.1:<port>/

The app also runs from any plain static host. Isolation adds two things: WebAssembly threads
(a faster CPU fallback) and the page-memory figure on the Measure tab.
"""
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "credentialless")
        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
    print(f"Talk Talk: http://127.0.0.1:{port}/")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
