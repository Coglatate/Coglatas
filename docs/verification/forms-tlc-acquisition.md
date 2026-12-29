# Forms TLC artifact recovery

Tracks [#3243](https://github.com/Coglatate/Coglatas/issues/3243), [#3230](https://github.com/Coglatate/Coglatas/issues/3230), and the [previous acquisition decision](https://github.com/Coglatate/verification/blob/main/PHASE3.md#tlc-owner-decision--2026-12-29).

## Hosted incident

The [Nightly schedule](https://github.com/Coglatate/Coglatas/actions/runs/52430100155) at `f43003af81d6f2e5cba0407f8eac61cb39c2ba82` and [Weekly schedule](https://github.com/Coglatate/Coglatas/actions/runs/52021452102) at `2d757911a0a5b84ab522233fdb4e75f96143ec9a` both failed with wrapper exit 1. The scheduled model checks were **NOT_EXECUTED**. The guards stopped both jobs before TLC ran.

The producer is the upstream TLC release. Its [build workflow](https://github.com/tlaplus/tlaplus/blob/7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e/.github/workflows/main.yml) deletes and replaces the GitHub release asset under the same name. The consumers download a single JAR as bytes and verify the SHA-256 of the whole file. They do not use a separate manifest, an Actions artifact transfer, or an extraction or normalization step.

The [v1.8.0 asset](https://api.github.com/repos/tlaplus/tlaplus/releases/assets/949717512) and [rolling asset](https://api.github.com/repos/tlaplus/tlaplus/releases/assets/949741239) both identify 4,515,185 bytes at SHA-256 `660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8`. That differs from the qualified 4,515,105-byte artifact at SHA-256 `b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7`. The old schedule logs did not record the bytes or observed digest, so the exact payloads in those failed runs cannot be recovered from the logs. A shared guard now reports the observed digest and size alongside the qualified pin. A missing or modified JAR is rejected before execution.

## Local recovery and bounded checks

The managed local verification cache contained a JAR matching the previously reviewed pin byte for byte. Its banner, `2026.12.16.022133 (rev: 7c00e6c)`, agrees with the [previous successful Weekly model run](https://github.com/Coglatate/Coglatas/actions/runs/51382288553) and [upstream source tag](https://github.com/tlaplus/tlaplus/tree/2026.12.16.022133). The recovered bytes derive their identity from the pre-existing pin. The source tag identifies a commit and provides no downloadable release JAR.

The three existing commands ran separately on Windows at clean revision `bfb5a9897da16db04795b6c7b6684aa413d977d6`, tree `54bfc7dff07856c7931e5bc4a854f4d25d15ca9a`, using Node 24.22.1, JBR OpenJDK 25.0.5.1, one worker, a 256 MiB Java heap cap, seed 3243, and fingerprint selector 0. All wrappers exited 0 after asserting expected native results.

| Lane | Configuration | Generated / distinct | Depth | Native result |
| --- | --- | ---: | ---: | --- |
| Nightly | `FormsMultipleChoiceTally.cfg`, up to two responses | 137 / 73 | 3 | 0, exhausted |
| Nightly | `FormsSingleChoiceTally.cfg`, up to three responses | 67 / 40 | 4 | 0, exhausted |
| Nightly and Weekly | `FormsReceptionCommit.cfg`, eight events | 157 / 157 | 9 | 0, exhausted separately |
| Weekly | `FormsReceptionCommitExtended.cfg`, eighteen events | 134,627 / 134,627 | 19 | 0, exhausted |

Both tally configurations check type and count invariants. The multiple-choice model also checks allowable answers, and the single-choice model checks total responses. Reception checks the open-commit rule and receipt-to-history correspondence for one form, two revisions, and a bounded request history. The deliberate dropped-choice controls violated `CountInvariant`. In both reception lanes the closed-commit mutant violated `CommitRequiresOpen` and the reachability probe violated `NoClosedReplayWitness` on the intended trace. These native control exits were 12. Wrapper elapsed times were 21.92 seconds for the tallies, 23.08 seconds for Nightly reception, and 26.04 seconds for Weekly reception. Peak memory was not measured.

This is finite model-checking evidence. Mathematical proof, implementation correspondence, and the recovered artifact's availability to the hosted jobs remain separate.

## QE-TLC-01 — Durable delivery

Both schedules require an approved source for the qualified bytes. The original public endpoint is mutable. The [upstream INRIA distribution](https://nightly.tlapl.us/dist/) likewise exposes only a replaceable current JAR. The [original upstream build](https://github.com/tlaplus/tlaplus/actions/runs/49699245618/job/153092192812) stripped bundled packages before publishing a Maven snapshot, so that snapshot is a different distribution of the same source.

| Option | Evidence and consequence |
| --- | --- |
| Obtain a stable archive of the exact upstream distribution | Preserves the existing pin and all model commands. The maintainer or approved archive must provide the same bytes and sustained access from the hosted runners. |
| Retain the recovered bytes in approved organizational storage | Preserves the pin and makes availability an organizational responsibility. Requires an approved publication endpoint, access and retention policy, and review of the JAR's bundled license and notice obligations. Local cache availability alone does not establish permission to redistribute. |
| Qualify a different upstream distribution | Requires owner authorization, authenticated publisher and source evidence, exact dependency and licensing review, control replay on both platforms, independent review and separate approval to update the pin. The current replacement is still served from an overwriteable URL. |

Prefer a stable archive of the exact approved bytes. The organization can retain those bytes if the owner approves a permitted endpoint and license review. Use one digest-pinned fetch contract for both lanes, then replay Nightly and Weekly independently on Ubuntu with the exact reviewed tree and retain the native results. Roll back an endpoint change by reverting the fetch configuration while retaining the guard and local evidence. Until a sustainable source is approved, hosted acquisition is **BLOCKED**.

## Local cache recovery

Use the recovered, qualified distribution only. Keep it outside the checkout and do not publish it. Run these commands with the raw JAR path in `TLC_JAR` and a new private directory path in `TLC_CACHE`.

```sh
node --test tests/ci/forms-tlc-artifact.node-test.mjs
node tests/ci/qualify-forms-tlc-cache.mjs "$TLC_JAR"
node scripts/ci/stage-forms-tlc-cache.mjs "$TLC_JAR" "$TLC_CACHE"
node scripts/ci/qualify-forms-multiple-choice-tlc.mjs "$TLC_CACHE"
node scripts/ci/qualify-forms-reception-tlc.mjs "$TLC_CACHE"
node scripts/ci/qualify-forms-reception-tlc.mjs "$TLC_CACHE" java --extended
```

The two-file cache contains the unmodified `tla2tools.jar` and `manifest.json`. The producer checks the reviewed pin before writing either file. The consumer requires exactly these two regular files. It compares the complete manifest to the reviewed UTF-8 serialization with one trailing LF, then hashes the full binary again. The digest covers the original JAR's embedded `X-Git-Revision`, ZIP entry order, timestamps and compressed data. The manifest records that upstream revision, independent of the Coglatas checkout being tested. Duplicate keys, different algorithms or revisions, alternate encodings and additional classpath files invalidate the cache. Keep the directory private and immutable during the check.

Reproducibility here means identical file names and bytes from an authenticated input. The original build includes a millisecond timestamp. Rebuilding byte-identical Java output from the upstream source has not been demonstrated. The legacy raw JAR argument still authenticates the JAR alone. Supply the directory to check cache metadata. No hosted endpoint, approved pin, model bound or workflow policy changes. To roll back, use the original raw JAR commands and revert the cache change.
