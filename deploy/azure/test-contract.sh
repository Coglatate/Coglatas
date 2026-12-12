#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
for script in check-candidate.sh receive.sh deploy.sh test-contract.sh; do
  bash -n "$script"
done
python3 -B test-run-command.py
export AQ_RUNTIME_IMAGE=coglatas-main-runtime:0123456789012345678901234567890123456789
export AQ_SOURCE_DIR="$PWD"
export AQ_PUBLIC_HOST=aq.example.test
export DB_PASSWORD=synthetic-contract-only
docker compose --profile migration -f compose.yml config --format json | python3 -c '
import json, sys
c = json.load(sys.stdin)
assert c["name"] == "coglatas-aq"
s = c["services"]
assert set(s) == {"app", "postgres", "migrate"}
a = s["app"]
assert "build" not in a and a["pull_policy"] == "never"
assert len(a["ports"]) == 1
p = a["ports"][0]
assert p["host_ip"] == "127.0.0.1" and str(p["published"]) == "18080" and p["target"] == 8080
assert not s["postgres"].get("ports") and not s["migrate"].get("ports")
e = a["environment"]
for k, v in {"ASPNETCORE_ENVIRONMENT":"Production", "Security__CookieSecurePolicy":"Always",
             "Security__RequireHttps":"true", "Security__EnableHsts":"true",
             "Security__EnableCsrfProtection":"true", "Security__EnableRateLimiting":"true",
             "ReverseProxy__TrustForwardedHeaders":"true", "ReverseProxy__TrustedProxies__0":"172.30.51.1",
             "Tenancy__AllowTenantSwitching":"false", "COGLATAS_SEED_ADMIN_ENABLED":"false"}.items():
    assert str(e[k]).lower() == v.lower(), k
assert "SYNCFUSION_LICENSE" not in e
assert set(c["volumes"]) == {"pgdata", "uploads", "protection", "nuget"}
assert c["networks"]["default"]["ipam"]["config"][0]["gateway"] == "172.30.51.1"
assert e["ConnectionStrings__DefaultConnection"] == s["migrate"]["environment"]["ConnectionStrings__DefaultConnection"]
print("AQ Azure static deployment contract passed.")
'
