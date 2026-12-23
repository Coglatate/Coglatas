# Preserve legacy Renovate labels

At main `aa70ae441901858b86033c831f8d5d7684c531b0`,
`.github/renovate.json` assigns `dependencies` to dependency pull requests and
assigns both `dependencies` and `security` to vulnerability-alert pull requests.
`scripts/ci/test-dependency-update-policy.rb` explicitly requires the
`security` alert label. These are active automation dependencies, not evidence
that every manually labeled historical item has the same meaning.

The proposed migration dispositions and registry validator retain both legacy
labels as compatibility labels until the bot configuration, tests, active
branches, downstream consumers, and migration are reviewed and verified. This
change does not modify Renovate, trigger dependency updates, change live labels,
or authorize deletion. The validator is not a GitHub permission control.
