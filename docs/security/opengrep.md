# OpenGrep SAST

The independent OpenGrep workflow scans C#, JavaScript and TypeScript using the upstream rules at commit `f1d2b562b414783763fd02a6ed2736eaed622efa`. The Linux x86 engine is pinned to v2.2.0 and its release asset SHA-256 is checked before execution.

Pull requests scan the merge revision in full, as do main pushes and manual runs. Full reports are used for consistent GitHub Code Scanning alert tracking. Findings are initially advisory; scanner failures fail the job. SARIF is retained as an Actions artifact for seven days. Successful scans are also uploaded to GitHub Code Scanning using the stable category `opengrep-sast`, and the workflow waits for processing. The scan job requests `security-events: write`; repository settings and restricted PR token permissions can affect upload availability. No required check is enabled by this change.

## Local execution (Linux x86-64)

From the repository root, with Git and curl installed:

```bash
tmp=$(mktemp -d)
curl -fSL https://github.com/opengrep/opengrep/releases/download/v2.2.0/opengrep_linux_x86 -o "$tmp/opengrep"
echo "c5c4eaa125fb86348107e90faedee4fb8dfcd69b02eede3d035a7dd798e73a74  $tmp/opengrep" | sha256sum -c
chmod +x "$tmp/opengrep"
git clone https://github.com/opengrep/opengrep-rules.git "$tmp/rules"
git -C "$tmp/rules" checkout --detach f1d2b562b414783763fd02a6ed2736eaed622efa
"$tmp/opengrep" scan --strict --config "$tmp/rules/csharp" --config "$tmp/rules/javascript" --config "$tmp/rules/typescript" --sarif --output "$tmp/results.sarif" .
```

Stop if installation or checksum verification fails. Review findings and scanner errors before enabling a required check. Update engine, digest and rule revision through reviewed changes. Keep existing Trivy, Gitleaks, dependency and Qodana checks in place.
