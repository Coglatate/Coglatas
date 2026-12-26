# Preserve the legacy `ci` selector

At main `eb1753a1913d3724c747b0fddbcacd123ed996cd` on 2026-12-23,
16 workflow files use the exact expression `github.event.label.name == 'ci'`.
The label can select opt-in CI trials, so it is an operational compatibility
selector as well as an ambiguous descriptive classification. Keep it until all
consumers and active branches have been audited and a separately reviewed
replacement preserves the same event and trust semantics. Do not trigger the
workflows merely to test this mapping.

The existing validator requires `retain-compatibility` for `ci`. It does not
enforce GitHub permissions or prevent a human from deleting the label. This
record changes neither workflows nor live repository labels.

Observed consumers:

- `.github/workflows/aq-receipt-recovery-trial.yml`
- `.github/workflows/avalonia-headless-linux-trial.yml`
- `.github/workflows/backend-shard-trial.yml`
- `.github/workflows/coverage-quality.yml`
- `.github/workflows/coyote-linux-trial.yml`
- `.github/workflows/dotnet-runner-trial.yml`
- `.github/workflows/forms-openapi-linux-trial.yml`
- `.github/workflows/forms-pgtap-linux-trial.yml`
- `.github/workflows/forms-tlc-linux-trial.yml`
- `.github/workflows/forms-visual-linux-trial.yml`
- `.github/workflows/linux-native-coverage.yml`
- `.github/workflows/nuget-restore-cache-trial.yml`
- `.github/workflows/respawn-linux-trial.yml`
- `.github/workflows/toxiproxy-linux-trial.yml`
- `.github/workflows/vitest-shard-trial.yml`
- `.github/workflows/wiremock-linux-trial.yml`
