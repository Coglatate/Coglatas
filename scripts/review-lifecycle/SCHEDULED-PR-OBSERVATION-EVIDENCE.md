# Scheduled PR observation evidence

`scheduled_pr_observation_evidence.py` reads the authenticated GitHub Actions run
metadata, artifact metadata and retained ZIP. It verifies the successful first
scheduled attempt, provider archive digest, repository, workflow and candidate
identity. Its output is observation evidence for a future admission controller.
That controller still needs fresh native evidence, current authorization and
compatibility checks, and a durable writer claim before a write can occur.

Pass `--github RUN_ID ARTIFACT_ID` and the local artifact ZIP to verify the ZIP
against fresh authenticated GitHub metadata. For evidence replay, pass
`--retained-metadata RUN_JSON ARTIFACT_JSON` and the ZIP instead.
