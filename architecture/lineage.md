# CK-08 • proposed source identity decision

Reviewed 2026-12-30 against product bfb5a9897da16db04795b6c7b6684aa413d977d6.
#3907 names no approved target. Keep this product SHA-1. Support mixed
source references immediately at integration boundaries. An artifact digest
stays attached to artifact bytes. It cannot identify the Git commit.

| Evidence | Disposition |
| --- | --- |
| [GitHub repository support](https://docs.github.com/en/repositories/creating-and-managing-repositories/about-repositories) | SHA-256 public preview for new repositories. No in-place conversion or cross-format push/fetch. Check zero webhook IDs too. |
| [Git formats](https://git-scm.com/docs/git-init) | Local Git 2.45.1.windows.1 passed the synthetic run. gh 2.103.3 predates documented 2.107 creation flag. |
| [Checkout support](https://github.com/actions/checkout/issues/1843) | v7 pinned in ci.yml. Test checkout, caches, diff, attestations, webhook consumers, branch protections and all release lanes on a separate approved pilot before reliance. |
| Dev Intelligence a9494cd525810396833d9c1fb1d6dae6913047b8a2a227c08b32287923f76869 and dev-ops ee5253891a449e5b1d935530888d6358e2e82a38ab7f0ba04d663dce441a9d29 | Full 64-character commits observed via API. scope.mjs passes manifest.revision into index. Mixed product indexing, cache invalidation and external consumers UNKNOWN. |
| Rider 2026.3 | No verified end-to-end support statement located. Qualify fetch, log, annotate, links, ref navigation and CI handoff separately. BLOCKED for adoption. |

Run `node tools/architecture/identity.mjs` for tracked script, workflow,
schema, project, fixture, C#, TS, SQL and documentation width candidates.
The main input scan found 144 source candidates, 41 unclassified and 6 mixed
lines across 4,193 scanned files. Review e.g. ci.yml source_sha,
aq-azure-cd.yml blob paths and coverage-quality.yml GITHUB_SHA. Pin checks for
third-party actions follow the **action repository**. Review deploy/azure
evidence separately from workflow refs. Line matching misses split validators,
implicit capacities, binary indexes, hosted log truncation and external state.
The review queue includes false positives. Never widen every regex mechanically.

Use canonical repository URL, algorithm enum and full lowercase hex oid
(40 for sha1, 64 for sha256). Reject abbreviations and null refs as commits.
For provenance store this tuple alongside versioned inputs, SBOM, immutable
artifact digest and verified builder. Key caches by tuple plus tools and
inputs. Preserve historical audit URLs and original identities append-only.
Keep ProjectIde ContentDigest, file bytes, idempotency fingerprints and
SEC-ARCH evidence digests under their own canonicalization/version contracts.

`node tools/architecture/lineage.mjs` creates disposable synthetic repositories.
The first stage replays a selected renamed text path into another SHA-1
repository and records an excluded commit. The second exports that slice to a
fresh SHA-256 repository. It checks content, order, the tag, original tip and
fsck. Bind local aliases to canonical URLs before any future durable receipt.
Each versioned stage has from[] and to[] source tuples (split and squash use
multiple entries, drop uses empty to plus reason), path pairs and retained refs.
A future pilot also needs merge topology, signed tags/commits, LFS, submodules,
binary equality, replace refs, dropped-ref reasons and independent receipt
verification. Split/squash are design cases only. Preserve old read access
and rollback links indefinitely pending owner policy. No production conversion.
