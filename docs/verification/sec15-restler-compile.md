# SEC-15 real compiler foundation

This ordinary acceptance slice implements the PR config/compile portion of [SEC-15 #688](https://github.com/NYGsatoshi/Coglatas/issues/688), under the isolated-target and evidence rules of [#572](https://github.com/NYGsatoshi/Coglatas/issues/572) and [#573](https://github.com/NYGsatoshi/Coglatas/issues/573). It does not activate a new target, schedule, finding-policy exception, or licensed frontend consumer.

The caller generates the existing current SEC-01 OpenAPI **3.1.x bytes without conversion**, matching the existing SEC-01 verifier's version family, then invokes the actual RESTler compiler once. Official upstream source is fixed to commit `6d984deedbc54aad957fa3da0c7e9e5df23a2aee`, tree `20fd250ba44d11da62529a0e25d08bf3ba16c951` (upstream version variables: 9.3, development revision 1). The compiler project and its existing NuGet lockfiles are restored in locked mode. An explicit SDK 8.0.413 image is pulled, resolved to its official MCR repository digest, and that immutable digest is passed as the build's base. The built tool image ID and actual SDK version are verified. This is a current-source compiler build binding, not reproducible-build or release-image attestation.

The compiler image defaults to numeric UID/GID `10001:10001` so container startup does not depend on a named account in the SDK base. The compile itself overrides this with the hosted user's non-root UID/GID, with no network, all capabilities dropped, no new privileges, read-only root, temporary scratch space, read-only public contract/configuration input and a fresh private output mount. It receives no Product target, credentials, session, Docker socket, source checkout, protected environment, or arbitrary caller parameters. Telemetry is disabled for build and compile. Public contract generation and pinned-source/dependency acquisition occur before this isolated compile; no application or fixture is started.

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:008983d92266912f8bbc35c7c7df129d7a839aafa723b34ca3f377555124af7a -->

A zero compiler exit alone is insufficient: nonempty grammar and dictionary outputs, Python grammar syntax compilation without import/execution, and exact equality of the complete compiled verb/route inventory to the unmodified current contract are required. Missing, duplicate or foreign operations fail. A nonzero compiler exit, timeout, or malformed or partial output fails the job. These checks do not establish that the grammar preserves OpenAPI schema semantics, including nullability; that compatibility requires separate qualification. Before merge, an independently reviewed compiler pin must pass native compilation against the unmodified current contract with the complete operation inventory and demonstrate that it preserves those semantics. There is no fallback grammar, contract down-conversion, filtered operation set, second compilation or retry.

<!-- /coderabbit-ai-generated:v1 -->

The seven-day artifact contains only the first closed outcome: exact source/tree/run/attempt, fixed upstream identity, resolved base and tool image identities, input/output hashes, operation counts, actual stage exit codes, and bounded failure-output digests. Raw compiler logs, schemas/examples, generated source, dictionaries, or traffic are not uploaded. The identical closed JSON is also printed between fixed native-log markers for independent inspection; a unit control checks byte equality to the saved receipt and excludes a secret canary. The private temporary directory is removed; no native raw diagnostic retention is claimed. Source bytes and tracked cleanliness are checked again before success.

Unit controls exercise malformed/duplicate input, pin/config/dictionary changes, registry/mount rejection, immutable image identity, missing/duplicate/foreign operation inventory, symlink/FIFO rejection, one-time outcome publication, and controlled nonzero/partial/wrong-SDK caller failures. Controlled subprocess fixtures are unit evidence only. No local executable environment or native compiler PASS is claimed by authoring these tests.

**Remaining SEC-15 work:** actual SEC-03-authenticated representative `test` and bounded trusted-main `fuzz-lean`, producer/consumer lifecycle and revocation controls, real request/coverage and application health binding, and required finding normalization through SEC-08/SEC-20. This foundation neither qualifies those runtime checks nor completes SEC-14/SEC-15. Medium ratchet and exception activation remain separate formal decisions. An unsupported real compiler must be investigated from its first source-bound failure rather than presented as an authorization blocker or a clean scan.

The fixed source-qualification push and ordinary PR workflow use read-only credentials on an ephemeral GitHub-hosted runner. No cron, deployment, protected secrets, workflow dispatch input, policy change or Product implementation is introduced.

## First source trial retained

Source `3ba3c6f4c9355fb6a30a6164a3b38d1b56d75816`, tree `63dcc80a16a4cb1e8b12f4fcfe0613a3b6a3eb68`, [push run 40450767216/1](https://github.com/NYGsatoshi/Coglatas/actions/runs/40450767216), job `122012685242`: **FAIL**. All 19 unit controls passed; current SEC-01 generation exited 0, but caller admission then failed before any RESTler acquisition, build, or compile. Operation count remained 0. Artifact `12710836236` has provider digest `272589e4014f14d792ca6b6980f77065264df1abce5b16065cafeff984929b3b`. This is not a RESTler compatibility failure or runtime result.

Read-only source comparison found the new caller incorrectly required exactly `3.1.0`, while existing `scripts/ci/verify-openapi.py` accepts the formal `3.1.x` family. The forward correction accepts only numeric 3.1 patch versions, records the closed actual version and contract hash before inventory admission, and labels that phase explicitly. It preserves the exact generated bytes and every full-operation/syntax/nonzero oracle. The first artifact did not retain its emitted version or private exception, so the exact first native rejection cause remains unproven; the source mismatch is the supported correction hypothesis. New-source execution must establish its own result.

## First actual native compiler failures retained

Corrected source `da0847b1b2d5c2163c82ddf63aee2a1ba5ab0c60`, tree `94861a2c72c1649c8169067ac4004ee953de6f5a`:

- [fixed-push 40453326613/1](https://github.com/NYGsatoshi/Coglatas/actions/runs/40453326613), job `122020835834`;
- [PR 40453331192/1](https://github.com/NYGsatoshi/Coglatas/actions/runs/40453331192), job `122020850226`, actual merge `ed0a978663f6b3c2ce34b31c761168d6bea55c3f`.

Both first attempts are **FAIL** with actual `COMPILE=139`. All 20 controls passed. Unchanged current OpenAPI is 3.1.1 / 404 operations / SHA256 `dc8c9b8a7606251b5c93a6150e912aca08d3731817d671760ebbbec4008c5860`. Exact upstream source/tree, official MCR base resolution, locked tool build, immutable image identity and actual SDK 8.0.413 all succeeded. No grammar qualified; authentication and fuzz-lean were not executed. Push artifact `12712130637` has provider digest `8423bee00bbede7b9dce012c212d2be64c4c0e592ac363b1c9d28997bd95c404`; PR artifact `12711727142` has provider digest `7afe798e00557fa832838c5845f786bede9aea641b11aedb69de21d780b03d6e`. Both recorded stderr SHA256 `2333860f0b6ef84e14e028ba452ed32e03754d2ba6bfc7c636a6e30bce8d6ce6`; raw native diagnostics were not retained.

The forward diagnostic addition only counts a closed set of fixed public runtime/compiler tokens and byte lengths in the same bounded private buffers. Counts are untrusted token observations, not authenticated stack frames, semantic equivalence, a root-cause finding or compiler success. Unknown/absent tokens keep cause UNKNOWN. No arbitrary line, exception, property, schema, path, body or command output is projected. Exit codes, one native compilation, immutable tool/configuration, exact contract bytes, unlimited existing property-depth setting, container confinement and all success predicates are unchanged. A new source trial must retain nonzero/mismatch failure even when diagnostic flags are present.

## Historical nullable compatibility reproduction (2026-10-29; OpenAPI 3.1.1)

This historical reproduction used the Product contract generated from isolated
Linux checkout `e3e087925cbb466068ca5482a4913f8b470a44cb` (only CI/test/docs
changes relative to Main `71a2`), using the repository-pinned SDK 10.0.403 image.
Generation succeeded with zero warnings/errors. Its unchanged 404-operation
OpenAPI 3.1.1 bytes have SHA-256
`dc8c9b8a7606251b5c93a6150e912aca08d3731817d671760ebbbec4008c5860`. This is
historical reproduction evidence, not the current PR contract result recorded
below.

The exact official upstream commit/tree above was fetched in Linux and built
using this candidate's Dockerfile and the original official SDK base digest
`mcr.microsoft.com/dotnet/sdk@sha256:c0e30f202cfe2461b2755235f15fbe782e82e56da9f43fc5e2c5eed9e1c6297d`.
Fresh local image `sha256:cdf17edb69b0d3db8a8cc5cae341e1becdc3a0d787803dc10843cbc1d81c6f35`
ran with the same non-root/network-none/read-only confinement, input configuration
and full contract. **Exit 139**, **7,479 stderr bytes**, SHA-256
`2333860f0b6ef84e14e028ba452ed32e03754d2ba6bfc7c636a6e30bce8d6ce6`.
These exact stderr bytes match both original native CI failures. The public
compiler exception reports unsupported body-parameter type `Null, String`.

With the same fresh tool/configuration/confinement, an independent synthetic
nonnullable minimal contract compiles (exit 0); a minimal nullable string body
reproduces the unsupported-type exception (exit 139). These are native compiler
controls, not authenticated target traffic or security-program acceptance.
Raw native diagnostic buffers remain local; only closed hashes/counts and this
fixed public exception classification are recorded here. Binary stderr was
captured directly; PowerShell text redirection's CRLF conversion is not used
for the matching digest. The reproduction used pinned commit `6d984de`; no
reproducible-image-build claim is made.

## Exact reviewed PR-head native result (2026-12-29)

The exact PR head `6cadb93dc9988fc54127c692b443402841815cb9` was tested in
[SEC-15 run 52527554196, attempt 1](https://github.com/Coglatate/Coglatas/actions/runs/52527554196).
The unchanged current contract was OpenAPI 3.1.2, with 568 operations and
SHA-256 `c609cc00e1cddc2a99c697b4583663a0a4dba6de2d198abfd2efc6a7040f6f93`.
Contract generation, pinned tool acquisition/build and SDK verification
succeeded; native compilation failed with `COMPILE=139`, zero compiled
operations, and 5,216 stderr bytes. The closed receipt reports root cause
`UNKNOWN`; this result does not establish a successful compile or semantic
compatibility.

At this reviewed PR head, the locally run command
`python3 -B -m unittest discover -s tests/ci -p test_sec15_restler_compile.py -v`
passed all 28 tests. These caller controls do not replace the failed native
compile. The visitor-token control matches the actual `.Compiler` namespace
and includes a nullable-type token with canary/redaction coverage. Token
metadata still cannot independently authenticate a stack frame or establish
a root cause; its `UNKNOWN` field and all compile failure predicates remain
unchanged. The historical root-cause conclusion above comes from independently
reproduced native output/hash comparison for the OpenAPI 3.1.1 reproduction
only.

Current official upstream HEAD is still pinned commit `6d984dee`. This
candidate remains **Draft / native compile FAIL / BLOCKED_EXTERNAL** until
compatible tool support preserves all current input semantics and full-operation
qualification. No null-union stripping, OpenAPI down-conversion, operation
filtering, retry, arbitrary fork pin, target execution or false PASS is adopted.
The raw-contract and all ordinary merge/release requirements remain binding.
