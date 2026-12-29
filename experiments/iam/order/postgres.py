"""Run only inside a freshly initialized PostgreSQL cluster. No application data."""
import os
from contextlib import contextmanager
from pathlib import Path
import secrets
import subprocess
import tempfile
import time

PORT = "56143"


@contextmanager
def cluster():
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("PG")}
    with tempfile.TemporaryDirectory(prefix="iam-order-") as root:
        data = Path(root, "data")
        password = Path(root, "password")
        password.write_text(secrets.token_hex(32), encoding="ascii")
        subprocess.run(["initdb", "-D", data, "-U", "lab", "-A", "scram-sha-256",
                        "--no-sync", "--no-locale", "-E", "UTF8", "--pwfile", password], check=True, env=env)
        ctl = ["pg_ctl", "-D", data, "-w"]
        subprocess.run([*ctl, "-l", Path(root, "server.log"), "-o",
                        f"-h 127.0.0.1 -p {PORT}", "start"],
                       check=True, env=env)
        try:
            yield dict(env, PGPASSWORD=password.read_text(), PGCONNECT_TIMEOUT="5",
                       PGOPTIONS="-c statement_timeout=10000")
        finally:
            subprocess.run([*ctl, "-m", "fast", "stop"], check=True, env=env)


@contextmanager
def session(env):
    with subprocess.Popen(["psql", "-XqAtw", "-h", "127.0.0.1", "-p", PORT, "-U", "lab",
                           "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
                          text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as p:
        def query(sql="", wait=True):
            if sql:
                p.stdin.write(sql + ";\n\\echo done\n")
                p.stdin.flush()
            if wait:
                rows = []
                for line in p.stdout:
                    if line.strip() == "done":
                        return ",".join(rows)
                    rows.append(line.strip())
                raise RuntimeError("psql session failed")
        try:
            yield query
        finally:
            p.stdin.close()


def check(result, expected):
    if result != expected:
        raise AssertionError((result, expected))


READ = "SELECT member AND active AND (owner OR manager OR (delegated AND deadline > tick)) FROM facts"
LOCK = "SELECT revision FROM fence FOR UPDATE"
STAGE = "INSERT INTO effects VALUES ('project'),('audit'),('outbox')"
EFFECTS = "SELECT kind FROM effects ORDER BY kind"
FULL = "audit,outbox,project"


def replay(a, b):
    print(a("SHOW server_version"))
    a("""CREATE TABLE fence (revision bigint);
         INSERT INTO fence VALUES (0);
         CREATE TABLE facts (member bool, active bool, owner bool, manager bool,
                             delegated bool, deadline int, tick int);
         CREATE TABLE effects (kind text PRIMARY KEY)""")
    pid = b("SELECT pg_backend_pid()")

    def await_block():
        end = time.monotonic() + 5
        while a(f"SELECT pg_backend_pid() = ANY(pg_blocking_pids({pid}))") != "t":
            if time.monotonic() > end:
                raise TimeoutError("writer did not reach the fence")

    for name, initial, change in [
        ("membership", "true,false,true", "member=false"),
        ("archive", "true,false,false", "active=false"),
        ("revocation", "false,false,true", "delegated=false"),
        ("role", "false,true,false", "manager=false"),
        ("ownership", "true,false,false", "owner=false"),
        ("expiry", "false,false,true", "tick=2"),
        ("survivor", "true,false,true", "delegated=false"),
    ]:
        reset = f"TRUNCATE facts, effects; INSERT INTO facts VALUES (true,true,{initial},2,1)"
        writer = f"BEGIN; UPDATE fence SET revision=revision+1; UPDATE facts SET {change}; COMMIT"
        a(reset)
        check(a("BEGIN ISOLATION LEVEL READ COMMITTED; " + READ), "t")
        b(writer)
        a(LOCK)
        expected = name == "survivor"
        check(a(READ), "t" if expected else "f")
        a(STAGE + "; COMMIT" if expected else "ROLLBACK")
        check(b(EFFECTS), FULL if expected else "")

        a(reset)
        a("BEGIN; " + LOCK)
        check(a(READ), "t")
        a(STAGE)
        b(writer, wait=False)
        await_block()
        a("COMMIT")
        b()
        check(b(EFFECTS), FULL)
        check(b(READ), "t" if expected else "f")
        print(name, "writer first and mutation first passed")

    a(reset)
    a("BEGIN; " + LOCK)
    a(STAGE)
    check(b(EFFECTS), "")
    a("ROLLBACK")
    check(b(EFFECTS), "")
    a("BEGIN; " + LOCK)
    check(a(READ), "t")
    a(STAGE + "; COMMIT")
    check(b(EFFECTS), FULL)
    print("rollback and retry after confirmed rollback passed")

    a(reset)
    a("BEGIN; " + LOCK)
    b("BEGIN")
    b("\\set ON_ERROR_STOP off\n" + LOCK + ";\n\\echo :SQLSTATE\nROLLBACK", wait=False)
    await_block()
    check(a(f"SELECT pg_cancel_backend({pid})"), "t")
    check(b(), "57014")
    b("\\set ON_ERROR_STOP on\nSELECT 1")
    a("COMMIT")
    check(b(EFFECTS), "")
    print("blocked command cancelled with SQLSTATE 57014, no effects")


if __name__ == "__main__":
    with cluster() as settings, session(settings) as first, session(settings) as second:
        replay(first, second)
