#!/usr/bin/env bash
set -Eeuo pipefail

if [[ "${1:-}" != success || "${2:-}" != complete ]]; then
  echo "The synthetic producer did not complete successfully." >&2
  exit 1
fi
echo "The synthetic producer completed successfully."
