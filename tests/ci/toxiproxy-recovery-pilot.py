"""Exercise a disposable loopback proxy against a synthetic HTTP service."""

import argparse
import http.client
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import socket
import subprocess
from threading import Thread
from time import monotonic, sleep


def request(port, path, payload=None):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        method = "GET" if payload is None else "POST"
        body = None if payload is None else json.dumps(payload)
        connection.request(method, path, body, {"Content-Type": "application/json"})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def expect(actual, expected):
    if actual != expected:
        raise AssertionError(f"Expected {expected!r}, received {actual!r}")


class ReadyHandler(BaseHTTPRequestHandler):
    hits = 0

    def do_GET(self):
        ReadyHandler.hits += 1
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ready")

    def log_message(self, *_args):
        pass


def exercise(api_port, upstream_port, process, leave_enabled):
    deadline = monotonic() + 5
    while True:
        if process.poll() is not None:
            raise RuntimeError(f"Toxiproxy exited with code {process.returncode}")
        try:
            expect(request(api_port, "/version")[0], 200)
            break
        except ConnectionRefusedError:
            if monotonic() >= deadline:
                raise
            sleep(0.05)

    config = {
        "name": "readiness",
        "listen": "127.0.0.1:0",
        "upstream": f"127.0.0.1:{upstream_port}",
        "enabled": True,
    }
    status, body = request(api_port, "/proxies", config)
    expect(status, 201)
    address, port = json.loads(body)["listen"].rsplit(":", 1)
    expect(address, "127.0.0.1")
    config["listen"] = f"127.0.0.1:{port}"
    expect(request(int(port), "/ready"), (200, b"ready"))
    expect(ReadyHandler.hits, 1)

    if not leave_enabled:
        config["enabled"] = False
        status, body = request(api_port, "/proxies/readiness", config)
        expect(status, 200)
        expect(json.loads(body)["enabled"], False)
    try:
        request(int(port), "/ready")
    except (ConnectionRefusedError, TimeoutError):
        expect(ReadyHandler.hits, 1)
    else:
        raise AssertionError("The proxy accepted traffic during the expected outage")

    config["enabled"] = True
    expect(request(api_port, "/proxies/readiness", config)[0], 200)
    expect(request(int(port), "/ready"), (200, b"ready"))
    expect(ReadyHandler.hits, 2)


def main(binary, leave_enabled):
    started = monotonic()
    with HTTPServer(("127.0.0.1", 0), ReadyHandler) as upstream:
        thread = Thread(target=upstream.serve_forever, kwargs={"poll_interval": 0.05})
        thread.start()
        try:
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                api_port = reservation.getsockname()[1]
            with subprocess.Popen(
                [str(binary.resolve()), "-host", "127.0.0.1", "-port", str(api_port)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            ) as process:
                try:
                    exercise(api_port, upstream.server_port, process, leave_enabled)
                finally:
                    process.kill()
        finally:
            upstream.shutdown()
            thread.join()
    print(f"Toxiproxy loopback recovery passed in {monotonic() - started:.3f}s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--leave-enabled", action="store_true", help="Run the negative control.")
    args = parser.parse_args()
    main(args.binary, args.leave_enabled)
