#!/usr/bin/env bash
set -euo pipefail
[[ $# -ge 2 ]]
slug="$1"
shift
[[ "$slug" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]]
compose=("$@")
psql=("${compose[@]}" exec -T postgres psql -X -qAt -U coglatas -d coglatas -v ON_ERROR_STOP=1)
has_tenants="$("${psql[@]}" -c "SELECT to_regclass('public.tenants') IS NOT NULL")"
case "$has_tenants" in
  f)
    # The checked-in MultiTenantFoundation migration inserts 'default'.
    if [[ "$slug" != default ]]; then
      echo "Fresh AQ databases require AQ_TENANT_SLUG=default." >&2
      exit 1
    fi
    ;;
  t)
    tenant_ok="$("${psql[@]}" -v "tenant_slug=$slug" <<'SQL'
SELECT EXISTS (
    SELECT 1 FROM public.tenants
    WHERE "Slug" = :'tenant_slug' AND "Status" = 'Active' AND "DeletedAt" IS NULL
);
SQL
)"
    if [[ "$tenant_ok" != t ]]; then
      echo "Configured AQ tenant is missing or inactive. No tenant was modified." >&2
      exit 1
    fi
    ;;
  *)
    echo "AQ tenant inventory could not be verified." >&2
    exit 1
    ;;
esac
echo "AQ tenant preflight passed."
