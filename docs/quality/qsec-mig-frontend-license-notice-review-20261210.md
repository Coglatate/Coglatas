# QSEC-MIG-00 — frontend inspection dependency notice review

Audited retirement head `b49ef40229d184be18a4e0156cf4161078da0c74` and exact lock blob `747797ca0ec19ebda39b58f3364f5efd0c7eefc8` on 2026-12-10. The lock contains 299 dependency entries, one missing license declaration, and one LGPL-2.1+ declaration. This is metadata inventory, not complete transitive license approval.

| Locked dependency | Direct parent | Source notice |
| --- | --- | --- |
| svg-tags 1.0.0 | stylelint 17.16.0 (MIT) | [MIT source snapshot](https://github.com/element-io/svg-tags/blob/e63a73b6f5f7c042d0d0c21a575baa405cfa0187/LICENSE), Git blob 2fe39398bd588089e82b3e6cb707c61e3006ebec |
| jschardet 3.1.4 | @microsoft/eslint-formatter-sarif 3.1.0 (MIT) | [LGPL 2.1 tagged source](https://github.com/aadsm/jschardet/blob/9c59b6e388ddcdf8708a06da2411f88cc5d294c3/LICENSE), Git blob 19e307187ac8b9abc086be686dc81b0f09523ef1 |

The svg-tags 1.0.0 [distribution listing](https://app.unpkg.com/svg-tags%401.0.0) shows a LICENSE file. The upstream source snapshot is MIT; neither v1.0.0 nor 1.0.0 tag resolved in the queried repository. The actual locked archive and source-to-archive match have not yet been verified. The missing lock license field alone is not evidence that the package lacks a license.

The exact jschardet v3.1.4 tag resolves to the commit above and its package.json declares LGPL-2.1+. Under [LGPL 2.1](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html), running a program using the library is distinct from distribution and modification. Both packages are dev dependencies in the isolated inspection lock. That fact alone does not establish all packaging/redistribution boundaries. Check actual distribution, modifications, notice/source availability and other bundled materials before clearance. Do not change Coglatas's proprietary license. The v4.0.0 [source package declaration](https://github.com/aadsm/jschardet/blob/ae1c265fde752e230c07fdd1a49bc3e499cb86c7/package.json) is 0BSD; its [release](https://github.com/aadsm/jschardet/releases/tag/v4.0.0) describes behavioral changes. No override, dependency update or new installation is approved here.

The local environment could not resolve the public npm registry. Add a bounded metadata-only hosted qualification for the two exact lock URLs and SHA-512 integrity values; inspect archives without extraction, installation or execution, hash the recognized notices and compare Git blob identities with the reviewed source. The temporary job publishes metadata only and retains NOT_EVALUATED. No package-lock changes, suppression, threshold changes or automatic license clearance. Exact hosted results are pending. The wider frontend dependency and service entitlement reviews remain open.

The previous product coverage adoption qualification completed with 308 tooling/receipt tests and the full Angular regression/build succeeding, while actual lint remained failing. The main and retirement branch restrictions remain unchanged. RELEASE_NO_GO remains.
