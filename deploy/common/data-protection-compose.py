#!/usr/bin/env python3
"""Render or validate a reference-only, explicitly selected certificate overlay.

This tool never reads certificate or password file contents. The application
performs its own cryptographic and runtime-file validation at startup.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import stat
import sys

PREFIX = "DataProtection__KeyEncryption__"
SECRET_PREFIX = "coglatas_dp_"
KEYS_PATH = "/app/data/protection-keys"
MAX_MANIFEST_BYTES = 64 * 1024
MAX_PFX_BYTES = 1024 * 1024
MAX_PASSWORD_BYTES = 4096


class ConfigurationError(ValueError):
    pass


def require(condition):
    if not condition:
        raise ConfigurationError()


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result)
        result[key] = value
    return result


def private_file(value, source_root, maximum):
    require(isinstance(value, str) and bool(value))
    # Compose interpolation and control characters are not permitted in
    # reference paths. Never evaluate shell or template expressions.
    require("$" not in value and not any(ord(c) < 32 or ord(c) == 127 for c in value))
    path = Path(value)
    require(path.is_absolute() and path.resolve(strict=True) == path)
    require(not path.is_relative_to(source_root))
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) in (0o400, 0o600))
    require(info.st_nlink == 1 and 0 < info.st_size <= maximum)
    return path, info


def load_manifest(path, source_root):
    file, before = private_file(path, source_root, MAX_MANIFEST_BYTES)
    # The manifest is references only, but still contains protected operator
    # configuration. Bound reading and reject symlink/nonregular substitutions.
    descriptor = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as handle:
        actual = os.fstat(handle.fileno())
        require((actual.st_dev, actual.st_ino) == (before.st_dev, before.st_ino))
        require(stat.S_ISREG(actual.st_mode) and stat.S_IMODE(actual.st_mode) in (0o400, 0o600))
        require(actual.st_nlink == 1)
        raw = handle.read(MAX_MANIFEST_BYTES + 1)
    require(0 < len(raw) <= MAX_MANIFEST_BYTES)
    document = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    require(isinstance(document, dict) and set(document) == {"schemaVersion", "current", "previous"})
    require(type(document["schemaVersion"]) is int and document["schemaVersion"] == 1)
    require(isinstance(document["previous"], list) and len(document["previous"]) <= 4)
    return document, (before.st_dev, before.st_ino)


def overlay_for(service, manifest, source_root):
    require(service in ("app", "web"))
    document, manifest_identity = load_manifest(manifest, source_root)
    environment = {PREFIX + "Mode": "Certificate"}
    sources = {}
    mounts = []
    identities = {manifest_identity}
    for index, pair in enumerate([document["current"], *document["previous"]]):
        require(isinstance(pair, dict) and set(pair) == {"pfxFile", "passwordFile"})
        label = "current" if index == 0 else "previous_" + str(index - 1)
        section = "Current" if index == 0 else "Previous__" + str(index - 1)
        for field, suffix, maximum, property_name in (
            ("pfxFile", "pfx", MAX_PFX_BYTES, "PfxFile"),
            ("passwordFile", "credential", MAX_PASSWORD_BYTES, "PasswordFile"),
        ):
            file, info = private_file(pair[field], source_root, maximum)
            identity = (info.st_dev, info.st_ino)
            require(identity not in identities)
            identities.add(identity)
            name = SECRET_PREFIX + label + "_" + suffix
            target = "/run/secrets/" + name
            environment[PREFIX + section + "__" + property_name] = target
            sources[name] = {"file": str(file)}
            mounts.append({"source": name, "target": target})
    return {"services": {service: {"environment": environment, "secrets": mounts}},
            "secrets": sources}


def dp_environment(service):
    # .NET environment configuration is case insensitive and normalizes "__".
    prefix = "dataprotection:keyencryption:"
    return {key: value for key, value in service.get("environment", {}).items()
            if key.replace("__", ":").lower().startswith(prefix)}


def dp_mount(mount):
    return (str(mount.get("source", "")).lower().startswith(SECRET_PREFIX)
            or str(mount.get("target", "")).lower().rsplit("/", 1)[-1].startswith(SECRET_PREFIX))


def validate_rendered(document, service, expected):
    require(isinstance(document, dict) and isinstance(document.get("services"), dict))
    require(service in document["services"])
    wanted = expected["services"][service] if expected else {"environment": {}, "secrets": []}
    sources = expected["secrets"] if expected else {}
    declared = {name: value for name, value in document.get("secrets", {}).items()
                if name.lower().startswith(SECRET_PREFIX)}
    require(set(declared) == set(sources))
    for name, source in sources.items():
        require(declared[name].get("file") == source["file"])
        require(not any(key in declared[name] for key in ("environment", "external", "content")))
    for name, other in document["services"].items():
        selected = name == service
        require(dp_environment(other) == (wanted["environment"] if selected else {}))
        actual = [mount for mount in other.get("secrets", []) if dp_mount(mount)]
        intended = wanted["secrets"] if selected else []
        require(len(actual) == len(intended))
        for mount in intended:
            matches = [item for item in actual if item.get("source") == mount["source"]]
            require(len(matches) == 1 and matches[0].get("target") in (mount["source"], mount["target"]))
        require(not any(dp_mount(mount if isinstance(mount, dict) else {"source": mount})
                        for mount in (other.get("build") or {}).get("secrets", [])))
        # A custom volume must not obscure the dedicated secret path.
        for mount in other.get("volumes", []):
            if isinstance(mount, dict):
                target = str(mount.get("target", ""))
                require(target not in ("/run", "/run/secrets") and
                        not target.startswith("/run/secrets/" + SECRET_PREFIX))
    if expected:
        require(document["services"][service]["environment"].get("DataProtection__KeysPath") == KEYS_PATH)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--service", choices=("app", "web"), required=True)
    parser.add_argument("--source-root", required=True)
    parser.add_argument("--manifest")
    parser.add_argument("--rendered", help="Validate existing rendered Compose JSON; emit no configuration")
    args = parser.parse_args()
    try:
        root = Path(args.source_root).resolve(strict=True)
        require(root.is_dir())
        expected = overlay_for(args.service, args.manifest, root) if args.manifest is not None else None
        if args.rendered is not None:
            with open(args.rendered, encoding="utf-8") as handle:
                document = json.load(handle, object_pairs_hook=unique_object)
            validate_rendered(document, args.service, expected)
        else:
            require(expected is not None)
            print(json.dumps(expected, sort_keys=True, indent=2))
        return 0
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError):
        # Do not print paths, manifest fields, secrets or underlying exceptions.
        print("Data Protection certificate deployment configuration is invalid.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
