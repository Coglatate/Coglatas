"""Windows loopback memory trials. Pass the verified installation directory."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compare
import graph
import sync


def trial(name, port, args):
    exe = Path(sys.argv[1]) / name / (name + ".exe")
    start = time.perf_counter()
    with subprocess.Popen([exe, *args], stdout=sys.stderr) as process:
        try:
            for _ in range(200):
                if process.poll() is not None:
                    raise RuntimeError(name)
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=.2):
                        break
                except OSError:
                    time.sleep(.05)
            else:
                raise TimeoutError(name)
            check = getattr(graph, name)()
            setup = time.perf_counter() - start
            expected = {}
            for i in range(100):
                key = uuid.uuid4().hex
                expected[key] = i % 7 == 0
                facts = ["eligible", "standard"] + (["delegated"] if expected[key] else [])
                if check(key, facts)[0] != expected[key]:
                    raise ValueError("single")
            keys = list(expected)
            for offset in range(0, 100, 20):
                chunk = keys[offset:offset+20]
                if check.batch(chunk) != {k: expected[k] for k in chunk}:
                    raise ValueError("batch")
            if sorted(check.lookup()) != sorted(k for k in keys if expected[k]):
                raise ValueError("lookup")
            times = []
            for epoch in range(6):
                rows = []
                for key, patch, _ in compare.CASES:
                    resource = uuid.uuid4().hex
                    facts = list(graph.project(compare.BASE | patch))
                    t = time.perf_counter()
                    allowed, revision = check(resource, facts)
                    if epoch:
                        times.append((time.perf_counter() - t) * 1000)
                    if type(allowed) is not bool or not revision:
                        raise ValueError(key)
                    rows.append(dict(id=key, outcome="allow" if allowed else "deny"))
                compare.check(rows)
            key = uuid.uuid4().hex
            if not check(key, ["eligible", "delegated", "standard"])[0]:
                raise AssertionError("initial")
            if not check(key, [])[0]:
                raise AssertionError("delayed deletion")
            if check(key, [], remove="delegated")[0]:
                raise AssertionError("revocation")
            ordering = sync.exercise(check, uuid.uuid4().hex)
            times.sort()
            print(json.dumps(dict(engine=name, setupSeconds=setup, cases=len(rows),
                                  ordering=ordering, queryRows=100, samples=len(times), opsSecond=len(times)*1000/sum(times),
                                  ms=[times[int(p*len(times))] for p in (.5,.95,.99)],
                                  delayed="allow", synchronized="deny")), flush=True)
        finally:
            process.terminate()
            process.wait(timeout=10)
    try:
        check(key, [])
    except ConnectionRefusedError:
        print(json.dumps(dict(engine=name, stopped="connection refused")))
    else:
        raise RuntimeError("unexpected responder")


if __name__ == "__main__":
    os.environ["IAM_KEY"] = uuid.uuid4().hex
    trial("openfga", 18580, "run --datastore-engine=memory --http-addr=127.0.0.1:18580 --grpc-addr=127.0.0.1:18582 --playground-enabled=false --metrics-enabled=false".split())
    trial("spicedb", 18581, ("serve --datastore-engine=memory --http-enabled --http-addr=127.0.0.1:18581 --grpc-addr=127.0.0.1:18583 --metrics-addr=127.0.0.1:18584 --telemetry-endpoint= --grpc-preshared-key=" + os.environ["IAM_KEY"]).split())
