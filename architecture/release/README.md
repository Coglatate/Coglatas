# Proposed decision for independent packages and product integration

Tracking [CK-06](https://github.com/Coglatate/Coglatas/issues/3906) and [CK-07](https://github.com/Coglatate/Coglatas/issues/3908) under #3899. Status **PROPOSED**, fixtures **EXPERIMENTAL**. Decisions depend on #3902, #3903 and #3907. Observations use Coglatas `bfb5a9897da16db04795b6c7b6684aa413d977d6`.

## Authority and options

Keep Coglatas as the product version, compatibility and release authority. The host and database can remain one deployment unit even if packages release separately. The [Web project](../../src/Coglatas.Web/Coglatas.Web.csproj) uses net11.0, project references, explicit package versions, CI locked restore and opt-in OpenAPI generation. The [release workflow](../../.github/workflows/release-supply-chain.yml) acts on a **published** release. Its image signing and evidence gates do not provide pre-release component qualification. A separate integration repository would duplicate ownership of product compatibility, migration order and rollback without a demonstrated second integrator. Revisit after a second maintained product needs independent promotion.

Reuse the [existing evidence helper](../../scripts/ci/release_supply_chain.py), [release evidence checks](../../docs/verification/sec14-release-evidence-consistency.md) and [Renovate](../../.github/renovate.json). Coordinate offline artifact identity and recovery under [release-engineering #1](https://github.com/Coglatate/release-engineering/issues/1) at `577aae4d1258da6d9e974c744240f00ec4475888ecff2aa47fff8c3db595a253` and [dev-ops #2](https://github.com/Coglatate/dev-ops/issues/2) at `ee5253891a449e5b1d935530888d6358e2e82a38ab7f0ba04d663dce441a9d29`. Their platform pilots do not approve product adoption. Keep the product record separate from closed v1 evidence profiles. Negotiate any future typed reference with their owners. No new CI service, registry, trust path or workflow trigger is proposed here.

## Independent compatibility policy

Publish only after a separate decision. The accountable roles below require named maintainers, backup owners, support dates and incident routes before adoption.

| Boundary | Proposed accountable role | Distribution and consumer proof |
| --- | --- | --- |
| Kernel if approved | Architecture maintainers | One dependency-minimal NuGet package only after multiple independent consumers pass API and binary probes |
| Platform abstractions and adapters | Platform maintainers | Separate NuGet contracts only with demonstrated reuse. Keep implementation and provider pins in the host |
| Business modules | Context owner | Retain project references until transaction, IAM and data boundaries qualify. Exercise commands and projections together |
| Public HTTP and event contracts | Provider with consumer sign-off | Version schemas independently. Replay old and new clients with missing, null and populated values |
| Angular libraries | UI maintainers | npm with explicit Angular peer combinations, type checks, production build and browser tests |
| Generated SDK | API and SDK owners | Pin generator and schema separately. Require source and wire compatibility, precision and omission tests. Generator selection stays open |
| Engine adapter | ProjectIDE maintainers | Explicit adapter package with validated request, result, timeout, failure and cancellation semantics |
| Engine binary | Engine provider | Immutable digest per operating system and architecture. Require exact adapter and ABI pair, licensing and provenance review |
| Product | Release owner | Independent product version with complete exact lock and supported database epochs |

Use SemVer per boundary. Patch fixes preserve behavior, minor changes require demonstrated backward compatibility and incompatible changes require a new major. Treat new required fields, stricter null handling, changed event meaning, enum expansion rejected by a consumer and incompatible storage assumptions as breaking. Closed schemas need a negotiated revision even for added fields. Keep previews on explicitly pinned opt-in channels, excluded from stable resolution. Reject replacement bytes under an existing version.

For a supported stable major, consider versions from the oldest tested minor through the newest tested minor. Admit only the exact tested combinations in the matrix. Support the prior product lock through rollback qualification. Deprecation requires a dated notice, replacement, migration guide, at least one overlap release and confirmed consumer migration before removal in a major. Retain immutable prior artifacts, SBOMs, provenance and locks through the support window.

Prefer the existing project locks plus a product-level lock. Central NuGet version management is worth reconsidering if repeated pins diverge, with before/after transitive comparisons. Avoid aligning independent majors solely for convenience. Require reviewed native locks, `dotnet restore --locked-mode` and `npm ci` from clean caches, including transitive-only changes. Renovate proposes upgrades. The component and product owners review the affected consumers.

## Candidate record and decision flow

[Candidate fixture](candidate.json) is synthetic. Print its closed JSON Schema Draft 2020-12 profile with the command below. All six sections share the immutable `product-candidate-v1` version. Change the profile when meanings or fields change.

| Section | Meaning |
| --- | --- |
| manifest | Product ID, version and expected exact component subjects, dependency IDs and required migrations |
| lock | Independently resolved product subjects. Compare every field with expectations, including algorithm-tagged Git identity and separate artifact SHA-256. Native locks remain required |
| matrix | Exact allowed directed consumer/provider versions, plus readable database epochs by component version |
| migrations | Current epoch, target and ordered single-step changes with explicit component ownership |
| evidence | One subject per component with SBOM, provenance and test receipt digest references and passing result |
| candidate | Product identity, prior subject set and input digest. Compute SHA-256 over UTF-8 compact JSON, sorting object keys recursively and preserving array order, excluding only candidate.inputs |

1. Verify each component and generate an immutable candidate package locally or in an approved build. Record native lock, subject, source, compiler, run/attempt, SBOM and provenance.
2. Open a product manifest PR. Resolve from a clean workspace, compare the complete lock, verify artifact bytes, check the independently supplied candidate digest and replay old and new consumers.
3. Run PostgreSQL migration, rollback, IAM-through-commit and Outbox scenarios, then real-backend E2E. Require exact-revision release qualification, independent review and explicit owner approval before release. Preserve the existing post-publication controls.
4. On failure, withhold promotion. Restore the prior verified lock and artifacts only if the current database epoch and dependency graph support them. Otherwise stop, preserve evidence and obtain an approved recovery plan. Prefer expand, migrate and later contract. Never apply a destructive down migration automatically.

## Rehearsal

From the repository root with Node 24.22.1 and its bundled npm on Windows, or npm on PATH on Linux, run

```sh
node tools/architecture/release/validate.mjs --schema
node tools/architecture/release/validate.mjs architecture/release/candidate.json sha256:d2917fdd8f1e60169869c7bd2150d7709c303ad198e6f8226bbcbdfead39cb2e
node --test tools/architecture/release/*.test.mjs
```

The optional final digest demonstrates independent input binding. For real review obtain it through a separate trusted channel. ARCH-012 reports drift for this profile. Restore matching evidence and pin or seek review for a new composition. Changing the fixture and all its expectations together proves no authenticity.

| Synthetic consumer 1.0.0 | Bundled codec | Expected decision |
| --- | --- | --- |
| Contract 1.0.0 | 1.0.0 | Accept baseline |
| Contract 1.1.0 | 1.1.0 | Accept additive response, event and column. Preserve omission, null and populated values |
| Contract 2.0.0 | 1.1.0 | Reject renamed key, changed event and removed column |
| Return to 1.0.0 | 1.0.0 | Restore prior package bytes and outputs. Refuse promotion if epoch 2 is unsupported by that version |

The local npm test generates private tarballs with a bundled transitive dependency in an OS temporary directory. It runs offline with lifecycle scripts disabled and fresh caches, compares locked consumption and checks a substituted tarball fails with EINTEGRITY. Temporary evidence stays outside Git. Matrix validation separately exercises database compatibility using declared epochs and assumes unchanged dependency topology across rollback. Synthetic digest placeholders in the composition are independent of those npm tarballs.

Use only reviewed, unambiguous local JSON. Node parsing accepts the last duplicate key. This limited profile models stable numeric triples, simple package IDs, two Git formats and a linear migration sequence. It does not fetch or authenticate evidence, evaluate live migration state, establish ABI or SDK compatibility, perform NuGet or PostgreSQL integration, prove reproducible builds or authorize signing, deployment or downgrade. The product tests and platform recovery controls remain necessary.
