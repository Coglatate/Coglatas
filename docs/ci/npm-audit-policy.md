# npm policy admission

A trusted run evaluates the exact candidate head using the event base's lockfile
verifier, negative tests, baseline, npm configuration and install helper.
Only regular manifests and lockfiles are copied as candidate data. Added
lifecycle approvals need separate policy review. Each install scope executes
on its own disposable GitHub-hosted runner after the read-only audit.
Candidate tests run on a separate runner and cannot publish audit evidence.

Before treating this workflow as authoritative, require an independently
managed organization ruleset to run the reviewed workflow from a protected
revision on every affected pull request. Require owner review for that
definition, policy files, lifecycle approvals and baseline revisions. Restrict
bypass rights and retain the ruleset ID, revision, target branches, required
workflow reference, review outcome, candidate SHA and run URL. A same-name
candidate job alone cannot satisfy this requirement. Until these settings are
verified, ordinary pull request runs provide diagnostic evidence only.

Use `python3 tests/ci/test_npm_audit_policy.py` for isolated controls that keep
the reviewed workflow fixed while varying untrusted Git inputs. These controls
cannot attest repository settings.
