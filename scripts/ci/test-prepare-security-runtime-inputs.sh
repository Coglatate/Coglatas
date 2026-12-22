#!/usr/bin/env bash
set -Eeuo pipefail

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/coglatas-security-prep-test.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/repo/scripts/ci" "$work/repo/infra/docker" "$work/bin"
cp scripts/ci/{prepare-security-runtime-inputs,parallel-lane-lib}.sh "$work/repo/scripts/ci/"
cd "$work/repo"
printf 'FROM scratch\n' > infra/docker/security-runtime.Dockerfile
cat > scripts/ci/generate-security-openapi-contract.sh <<'SH'
printf 'generated\n' > openapi.generated
test "${FAIL_OPENAPI:-0}" = 0
SH
cat > "$work/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
test "$1" = build
test "$2" = --file
test -s "$3"
test "$4" = --tag
test "$5" = "coglatas-security-runtime:$GITHUB_SHA"
test ! -e "$6/openapi.generated"
test ! -e "$6/untracked"
test "${FAIL_IMAGE:-0}" = 0
SH
chmod +x "$work/bin/docker"
git init -q
git -c core.autocrlf=false add .
git -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -qm fixture
touch untracked

export GITHUB_SHA
GITHUB_SHA="$(git rev-parse HEAD)"
export GITHUB_ENV="$work/github-env" PATH="$work/bin:$PATH"
script=scripts/ci/prepare-security-runtime-inputs.sh

bash "$script" true true > "$work/preparation.log"
grep -Ex 'Security preparation openapi: elapsed_seconds=[0-9]+ exit_code=0' "$work/preparation.log"
grep -Ex 'Security preparation image: elapsed_seconds=[0-9]+ exit_code=0' "$work/preparation.log"
grep -Fx "COGLATAS_SECURITY_RUNTIME_IMAGE=coglatas-security-runtime:$GITHUB_SHA" "$GITHUB_ENV"
test -f openapi.generated
rm -- "$GITHUB_ENV" openapi.generated

bash "$script" true false
test -f openapi.generated
test ! -e "$GITHUB_ENV"
rm -- openapi.generated
bash "$script" false true
test ! -e openapi.generated
test -s "$GITHUB_ENV"
rm -- "$GITHUB_ENV"

for lane in OPENAPI IMAGE; do
  if env "FAIL_$lane=1" bash "$script" true true > "$work/preparation.log"; then
    echo 'Failed preparation must reject image admission.' >&2
    exit 1
  fi
  grep -Ex "Security preparation ${lane,,}: elapsed_seconds=[0-9]+ exit_code=1" "$work/preparation.log"
  test ! -e "$GITHUB_ENV"
done
if GITHUB_SHA=0000000000000000000000000000000000000000 bash "$script" true true; then
  echo 'Wrong candidate must fail before preparation.' >&2
  exit 1
fi
