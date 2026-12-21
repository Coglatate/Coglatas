set -euo pipefail
node --version
dotnet --version
git rev-parse HEAD
sha256sum tests/ci/pact-forms-{consumer.mjs,provider.cs}
npm install --global npm@11.17.0 --ignore-scripts --no-audit --no-fund
npm --version
npm --prefix pact-trial ci --ignore-scripts --no-audit --no-fund
cp tests/ci/pact-forms-consumer.mjs pact-trial/
echo 'a17690e7cb7bd352f4463281138a54143f9414e067ad0e371ded7f4deaeb1afd  pact-trial/node_modules/@pact-foundation/pact-core-linux-x64-glibc/prebuilds/linux-x64/libpact_ffi.so' | sha256sum -c
export TMPDIR="$RUNNER_TEMP"
contract=$(/usr/bin/time -f 'consumer elapsed=%e peak_kib=%M' node pact-trial/pact-forms-consumer.mjs | tail -1)
test -f "$contract"
wc -c "$contract"
sha256sum "$contract"
for variant in original extended missing-instructions; do
    code=0
    /usr/bin/time -f "$variant elapsed=%e peak_kib=%M"       dotnet run --file tests/ci/pact-forms-provider.cs -- "$contract" "$variant"       > "$RUNNER_TEMP/pact-$variant.log" 2>&1 || code=$?
    grep "elapsed=" "$RUNNER_TEMP/pact-$variant.log"
    echo "$variant exit=$code"
    if [[ "$variant" == missing-instructions ]]; then
        test "$code" -eq 2
        grep -F '$.data.description' "$RUNNER_TEMP/pact-$variant.log"
    else
        test "$code" -eq 0
    fi
done
ffi=$(find "$HOME/.nuget/packages/pactnet/5.1.0" -path '*/linux-x64/*' -name libpact_ffi.so)
echo "5402d903f54f41f20f7a4ca5d34f7d004a3dbea21a31d59eabeb3d8568130459  $ffi" | sha256sum -c
