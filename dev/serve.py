"""Serve Centsible at http://127.0.0.1:8840 (or the port you pass) for local testing.

    python dev/serve.py [port]

Unlike `python -m http.server`, it refuses to start if the port is already in use.
"""
import sys

from cdp import make_server

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8840
server = make_server(port=port)
print(f"Centsible running at http://127.0.0.1:{port}/  (Ctrl+C to stop)", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
