"""Serve the dashboard locally. It is plain static files, so any web server works; this one just
saves typing and stops the browser from caching the data between rebuilds."""
from __future__ import annotations

import errno
import functools
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from . import config


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript",
                      ".json": "application/json", ".geojson": "application/geo+json"}

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format: str, *args) -> None:  # noqa: A002 - quiet unless something fails
        if args and str(args[1])[:1] in "45":
            super().log_message(format, *args)


# How many ports after the one asked for are tried when it is taken (another copy still running, say).
PORT_TRIES = 10


def bind(port: int, handler, tries: int = PORT_TRIES) -> ThreadingHTTPServer:
    """A server on `port`, or on the next free port after it when that one is in use."""
    for candidate in range(port, port + tries):
        try:
            return ThreadingHTTPServer(("127.0.0.1", candidate), handler)
        except OSError as e:
            if e.errno not in (errno.EADDRINUSE, errno.EACCES):
                raise
    raise SystemExit(f"Ports {port} to {port + tries - 1} are all in use. Try:  python -m pipeline serve --port 9000")


def serve(port: int = 8000, open_browser: bool = True) -> None:
    if not (config.OUT_DIR / "meta.json").exists():
        raise SystemExit("No data yet. Run:  python -m pipeline refresh")
    handler = functools.partial(Handler, directory=str(config.SITE_DIR))
    with bind(port, handler) as httpd:
        url = f"http://localhost:{httpd.server_address[1]}"
        if httpd.server_address[1] != port:
            print(f"Port {port} is in use, so using {httpd.server_address[1]} instead.")
        print(f"Dashboard at {url}   (Ctrl+C to stop)")
        if open_browser:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print()
