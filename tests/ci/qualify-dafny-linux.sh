set -euo pipefail
tool="$RUNNER_TEMP/dafny-qualification"
mkdir "$tool"
cd "$tool"
curl --fail --silent --show-error --location --max-time 120   --output dafny.zip   https://github.com/dafny-lang/dafny/releases/download/v4.11.0/dafny-4.11.0-x64-ubuntu-22.04.zip
echo 'a46a9ff7cdd720f7955854c78e95df13f4cfe6b80691b05f8654fe19e8267179  dafny.zip' | sha256sum --check
wc -c dafny.zip
unzip -q dafny.zip
du -sk dafny
dafny/dafny --version
find dafny -maxdepth 3 -iname '*license*' -o -iname '*notice*' | sort
for version in 4.12.1 4.14.1; do
  solver="$tool/dafny/z3/bin/z3-$version"
  "$solver" --version
  sha256sum "$solver"
git -C "$GITHUB_WORKSPACE" rev-parse HEAD
  for mode in single multiple; do
    source="$GITHUB_WORKSPACE/tests/ci/forms-$mode-choice-tally.dfy"
    sha256sum "$source"
    for pass in first repeat; do
      /usr/bin/time -f "$version $mode $pass elapsed_seconds=%e peak_kib=%M"       dafny/dafny verify --solver-path "$solver" --verification-time-limit 20 "$source" > "$mode-$pass.log" 2>&1
      grep -E 'verified, 0 errors' "$mode-$pass.log"
      grep 'elapsed_seconds=' "$mode-$pass.log"
    done
    python3 - "$source" "$mode" <<'PY'
from pathlib import Path
import sys
source, mode = sys.argv[1:]
text = Path(source).read_text()
old, new = ("a := a + 1;", "a := a;") if mode == "single" else (
    "answered := answered + 1;", "answered := answered;")
assert text.count(old) == 1
Path(f"{mode}-omission.dfy").write_text(text.replace(old, new))
PY
    code=0
    /usr/bin/time -f "$version $mode omission elapsed_seconds=%e peak_kib=%M"     dafny/dafny verify --solver-path "$solver" --verification-time-limit 20 "$mode-omission.dfy" > "$mode-omission.log" 2>&1 || code=$?
    test "$code" -eq 4
    grep -F 'this invariant could not be proved to be maintained by the loop' "$mode-omission.log"
    grep 'elapsed_seconds=' "$mode-omission.log"
  done
done
