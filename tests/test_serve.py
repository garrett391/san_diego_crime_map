"""`serve` moves to the next port when the one asked for is taken."""
from __future__ import annotations

import socket
from http.server import SimpleHTTPRequestHandler

import pytest

from pipeline.serve import bind


def test_a_taken_port_moves_to_the_next_free_one():
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        port = taken.getsockname()[1]
        with bind(port, SimpleHTTPRequestHandler, tries=20) as httpd:
            assert httpd.server_address[1] > port


def test_it_gives_up_with_a_message_when_every_port_is_taken():
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        with pytest.raises(SystemExit, match="in use"):
            bind(taken.getsockname()[1], SimpleHTTPRequestHandler, tries=1)
