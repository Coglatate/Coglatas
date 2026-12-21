# AQ deployment evidence reconciliation

Run `python3 scripts/ci/reconcile-azure-deployment.py < capture.json` to
summarize an offline evidence capture for one deployment attempt. Keep native
run, job, attempt and artifact links alongside the capture. Use the admitted
source `sha`, the transfer `bundleDigest` without a prefix, and the local
Docker `imageId` with its `sha256:` prefix. Use `asOf` and
`acknowledgementDeadline` as UTC timestamps ending in `Z`.

- Set `request` to `recorded`, `not-sent`, or `unknown` based on delivery
  evidence. A failed gate with a skipped deployment job is `not-sent`. For a
  recorded delivery, transcribe the native `runId` and `attempt` as positive
  integers and provide the UTC `requestedAt` timestamp.
- Put verified acknowledgement observations in `acknowledgements`. Each
  observation has `observedAt`, `sha`, and `bundleDigest`, plus the `runId`
  and `attempt` that produced the evidence. Take the run and attempt from
  the native evidence record. Preserve duplicate observations. Use the existing
  AQ verifier to validate raw Azure response evidence before transcription.
  Older captures without run, attempt or request time remain unattributed.
- Set `observedRevision` and `observedImageId` from an independent VM inspection.
  Use null for either field when unavailable. Record `readiness` and `restore`
  separately as `pass`, `fail`, or `unknown`. A restore pass requires relevant
  isolated restore evidence linked to the candidate.

The report can flag an ambiguous delivery for read-only inspection before any
retry. Deploy operators own that inspection. Release and database recovery
owners handle failed readiness or restore and keep admission stopped while
those results remain unresolved. Use the existing
[Azure runbook](../../deploy/azure/README.md) for inspection.
The report is advisory and grants no deployment or release admission.
Keep raw Azure output and operational identifiers in restricted evidence.

Reproduce the offline controls with
`python3 -B scripts/ci/test_reconcile_azure_deployment.py`. They do not contact
Azure or execute a database restore. Remove the report, tests, and this
runbook together to roll back the tooling.
