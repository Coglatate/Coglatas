#!/usr/bin/env python3
"""Validate rendered AQ deployment configuration without emitting secrets."""

import json
import re
import sys


def validate(config):
    env = config["services"]["app"]["environment"]
    hosts = env["AllowedHosts"]
    if not isinstance(hosts, str) or not hosts.startswith("localhost;"):
        raise ValueError("AQ_PUBLIC_HOST must be a bare DNS hostname.")
    host = hosts.removeprefix("localhost;")
    if not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?", host) or "." not in host:
        raise ValueError("AQ_PUBLIC_HOST must be a bare DNS hostname.")
    slug = env["Tenancy__DefaultTenantSlug"]
    if not isinstance(slug, str) or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", slug):
        raise ValueError("AQ_TENANT_SLUG must be a canonical lowercase tenant slug.")
    if env.get("AQ__EnablePublicSurveys") not in ("true", "false"):
        raise ValueError("AQ_ENABLE_PUBLIC_SURVEYS must be true or false.")
    if env.get("AQ__EnableWorkspaceSurveyExports") not in ("true", "false"):
        raise ValueError("AQ_ENABLE_WORKSPACE_SURVEY_EXPORTS must be true or false.")
    return host, slug


def main():
    try:
        config = json.load(sys.stdin)
    except (ValueError, UnicodeError):
        print("Invalid rendered AQ deployment configuration.", file=sys.stderr)
        return 1
    try:
        host, slug = validate(config)
    except (KeyError, TypeError, AttributeError):
        print("Missing required AQ deployment configuration.", file=sys.stderr)
        return 1
    except ValueError as error:
        # All validation errors above are constant messages; no environment dump.
        print(error, file=sys.stderr)
        return 1
    if sys.argv[1:] == ["--include-public-surveys"]:
        print(host, slug, config["services"]["app"]["environment"]["AQ__EnablePublicSurveys"])
    elif not sys.argv[1:]:
        print(host, slug)
    else:
        print("Invalid AQ configuration validation arguments.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
