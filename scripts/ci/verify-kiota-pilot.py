"""Run the explicitly provisioned Kiota tool in an isolated read-only pilot."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

KIOTA_VERSION = "1.40.0+baf6a48ac357dd890745fd6fba110510a4f13a41"
OPERATION = "/api/auth/me"
RESPONSE_SCHEMA = "#/components/schemas/CurrentUserResponse"


def checked_input(artifact, revision):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("Expected a full lowercase source revision.")
    if (artifact / "source-sha").read_text(encoding="utf-8").strip() != revision:
        raise ValueError("OpenAPI artifact source revision differs from the expected revision.")
    spec = artifact / "openapi/coglatas-openapi.json"
    data = spec.read_bytes()
    document = json.loads(data)
    if not re.fullmatch(r"3\.1\.[0-9]+", document.get("openapi", "")):
        raise ValueError("Expected an OpenAPI 3.1 contract.")
    schema = document["paths"][OPERATION]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    if schema.get("$ref") != RESPONSE_SCHEMA:
        raise ValueError("Current-user success response schema changed.")
    return spec, hashlib.sha256(data).hexdigest()


def generate(kiota, work, source):
    work.mkdir()
    shutil.copyfile(source, work / "openapi.json")
    subprocess.run(
        [str(kiota), "generate", "--openapi", "openapi.json", "--output", "client",
         "--language", "CSharp", "--namespace-name", "Coglatas.KiotaPilot",
         "--class-name", "CoglatasClient", "--include-path", OPERATION + "#GET",
         "--clean-output"],
        cwd=work, stdout=sys.stderr, check=True, timeout=90,
    )
    client = work / "client"
    sources = [*client.rglob("*.cs"), client / "kiota-lock.json"]
    files = {file.relative_to(client).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest()
             for file in sources}
    if "kiota-lock.json" not in files or not any(name.endswith("/MeRequestBuilder.cs") for name in files):
        raise ValueError("Kiota did not generate the selected request builder and lock.")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--kiota", type=Path, required=True)
    parser.add_argument("--expected", type=Path, help="Reviewed prior manifest for this revision.")
    parser.add_argument("--client-output", type=Path, help="New directory for the verified client.")
    args = parser.parse_args()
    try:
        spec, digest = checked_input(args.artifact, args.revision)
        kiota = args.kiota.resolve(strict=True)
        version = subprocess.check_output(
            [str(kiota), "--version"], text=True, encoding="utf-8", timeout=15,
        ).strip()
        if version != KIOTA_VERSION:
            raise ValueError(f"Expected Kiota {KIOTA_VERSION}.")
        with tempfile.TemporaryDirectory(prefix="coglatas-kiota-pilot-") as temporary:
            root = Path(temporary)
            first = generate(kiota, root / "first", spec)
            second = generate(kiota, root / "second", spec)
            if first != second:
                raise ValueError("Independent Kiota generations differ.")
            manifest = {
                "revision": args.revision, "openapiSha256": digest, "kiotaVersion": KIOTA_VERSION,
                "operation": f"GET {OPERATION}", "files": first,
            }
            if args.expected is not None and json.loads(args.expected.read_bytes()) != manifest:
                raise ValueError("Generated client evidence differs from the reviewed manifest.")
            if args.client_output is not None:
                args.client_output.mkdir()
                for relative in first:
                    target = args.client_output / relative
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(root / "first/client" / relative, target)
        print(json.dumps(manifest, indent=2, sort_keys=True))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f"Kiota qualification failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
