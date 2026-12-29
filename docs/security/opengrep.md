# OpenGrep SAST

The independent OpenGrep workflow scans C#, JavaScript and TypeScript using the upstream rules at commit `f1d2b562b414783763fd02a6ed2736eaed622efa`. The Linux x86 engine is pinned to v2.2.0 and its release asset SHA-256 is checked before execution.

Pull requests scan the merge revision in full with read-only permissions. A separate trusted workflow scans main pushes and main-only manual runs in full for consistent GitHub Code Scanning alert tracking. Findings are initially advisory; scanner failures fail the job. SARIF is not retained as an Actions artifact. Successful trusted main scans are uploaded to GitHub Code Scanning using the stable category `opengrep-sast`, and the workflow waits for processing. Only the main publication job requests `security-events: write`, explicitly scoped in the workflow trust registry. PR scans never upload SARIF. Repository settings can affect upload availability. No required check is enabled by this change.

## Local execution (Linux x86-64)

From the repository root, with Git and curl installed:

```bash
tmp=$(mktemp -d)
curl -fSL https://github.com/opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_x86 -o "$tmp/opengrep"
echo "c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74  $tmp/opengrep" | sha256sum -c
chmod +x "$tmp/opengrep"
git clone https://github.com/opengrep/opengrep-rules.git "$tmp/rules"
git -C "$tmp/rules" checkout --detach f1d2b562b414783763fd02a6ed2736eaed622efa
"$tmp/opengrep" scan --strict --timeout 20 --config "$tmp/rules/csharp" --config "$tmp/rules/javascript" --config "$tmp/rules/typescript" --sarif --output "$tmp/results.sarif" .
```

Stop if installation or checksum verification fails. Review findings and scanner errors before enabling a required check. Update engine, digest and rule revision through reviewed changes. Keep existing Trivy, Gitleaks, dependency and Qodana checks in place.

## Qualification

The [original Linux PR scan](https://github.com/Coglatate/Coglatas/actions/runs/52221053710/job/161486812499)
reported three partial files and exited 3. A Windows x86 diagnostic on the
same source and rules also exited 3. The local SARIF identified two TypeScript
timeouts and two C# syntax errors. Scanning the two affected OpenAPI source
files reproduced both syntax errors. Renaming their `required` locals
cleared both without changing the schema operations. A subsequent Windows
full scan with the 20-second per-rule, per-file timeout exited 0 in 69.59
seconds. Strict scan failure handling still applies. Verify completeness
and execution time independently on the pinned Linux runner.

A synthetic C# rule test matched the positive line and skipped the negative
line. An invalid scanner configuration failed with exit 7. The two OpenAPI
transformer edits passed 36 focused .NET tests.

The trusted SARIF upload uses the same reviewed Action pin as the existing
Qodana publication lane. The Action pin, workflow trust upper-bound and
publication-readiness validators passed locally. Trusted Main SARIF ingestion
requires a successful full scan and approval to land the workflow.
