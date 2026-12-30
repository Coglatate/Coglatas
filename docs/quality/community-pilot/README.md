# Community Build pilot and operational runbook

**BLOCKED for operation and adoption** under [#804](https://github.com/Coglatate/Coglatas/issues/804),
[#2633](https://github.com/Coglatate/Coglatas/issues/2633) and
[#3230](https://github.com/Coglatate/Coglatas/issues/3230). This isolated
experiment has no production route, scanner execution, quality gate or privileged
runner. The owner authorized qualification. The product license is unchanged.

## Distribution and use register

Metadata checked 2026-12-30 against release tags, build files and the two
Docker Hub tag manifests. Index digests in [compose.json](compose.json)
also matched the then-current community and PG17 aliases. No image was
downloaded or admitted. Preserve exact bytes, license files, SBOM, notices,
signatures, transitives, vulnerability review and owner disposition before use.

| Candidate | Evidence and qualification |
| --- | --- |
| [Community Build 26.12.0.136340](https://github.com/SonarSource/sonarqube/tree/26.12.0.136340) | LGPL-3.0 core. [Official image](https://hub.docker.com/v2/repositories/library/sonarqube/tags/26.12.0.136340-community) linux/amd64 digest `35e22784550520d6af0e9fce51e81dc1845656c016ec683dda20aaec6137a01c`. Separate [Temurin 25, Ubuntu and bundled component review](https://github.com/SonarSource/docker-sonarqube/blob/master/community-build/Dockerfile) pending. No commercial Server edition, Cloud account or third-party extensions. |
| [C# and VB 10.37.0.15768](https://github.com/SonarSource/sonar-dotnet/blob/10.37.0.15768/LICENSE.txt), [JavaScript/TypeScript 14.6.0.46571](https://github.com/SonarSource/SonarJS/blob/14.6.0.46571/LICENSE.txt), [HTML 3.33.0.9779](https://github.com/SonarSource/sonar-html/blob/3.33.0.9779/LICENSE.txt) | Tagged SSALv1 texts checked. See restriction below. Individual file exceptions and packaged notices still require review. |
| Other [bundled plugins](https://github.com/SonarSource/sonarqube/blob/26.12.0.136340/sonar-application/bundled_plugins.gradle) and [dependency pins](https://github.com/SonarSource/sonarqube/blob/26.12.0.136340/build.gradle) | Flex 2.18.0.6281, Go 1.49.0.9582, Java 9.0.0.60184, JaCoCo 1.7.0.5925, PHP 4.3.0.27406, Python 5.33.0.48743, Kotlin 3.14.0.11245, XML 2.20.0.18555, IaC 2.28.0.24820, text 2.56.0.14025. Individual embedded grants BLOCKED pending distribution inspection. |
| [Scanner for .NET 12.2.0.13188](https://github.com/SonarSource/sonar-scanner-msbuild/tree/12.2.0.13188) and [CLI 8.5.0.16571](https://github.com/SonarSource/sonar-scanner-cli/tree/8.5.0.16571) | Both tagged source READMEs state LGPL-3.0. Prefer one .NET multi-language build. CLI evaluated only. Binary provenance, NuGet mapping, downloaded engine/JRE and compatibility unverified. |
| [PostgreSQL 17.12](https://hub.docker.com/v2/repositories/library/postgres/tags/17.12) | [PostgreSQL License](https://www.postgresql.org/about/licence/), amd64 digest `6114b760ee2297b648beb51c25a7beb32c5096e4a7c20d9f74191a58f6206934`. [JDBC](https://jdbc.postgresql.org/about/license/) 42.7.15 BSD-2-Clause. Image base and bundled packages require their own review. Use a dedicated DB within the [supported range](https://docs.sonarsource.com/sonarqube-community-build/server-installation/installing-the-database). Do not repurpose product CI PostgreSQL 19. |

The core license alone cannot clear this bundle. Public visibility conveys no
additional rights to proprietary source. Internal, human-operated use for
noncompetitive analysis is the proposed review scope. The [SSAL grant](https://www.sonarsource.com/license/ssal/)
restricts competing services and engagement by outside AI, including use of
program data. **Do not give agents the program or its output.** Keep live
interactions, analysis, external sharing and downstream ingestion blocked
until the owner obtains applicable clearance. No redistribution, paid resources
or automatic admission. The offline fixtures originate entirely in this repository.

## Evaluation and installation sequence

Prefer a dedicated on-premises Linux amd64 host and pinned Compose project.
A native ZIP needs its own Java, service account, OS limits, paths, upgrades
and recovery scripts. It offers no demonstrated benefit here. A single-host
database is for the isolated trial only. Production sizing and administration
are separate decisions. [Host guidance](https://docs.sonarsource.com/sonarqube-community-build/server-installation/server-host-requirements)
starts at two cores, 4 GB RAM for the service and 30 GB disk with free space
for indexing. Budget OS, database, build and caches separately. Verify
[Linux limits](https://docs.sonarsource.com/sonarqube-community-build/server-installation/pre-installation/linux)
including vm.max_map_count >= 524288. Do not change a shared runner's kernel.
The Windows trial host lacked Docker and sufficient free RAM. WSL failed
startup with 0x800705aa. No installation, capacity benchmark or recovery
result is claimed.

1. Run `node controls.mjs` here. The workflow also exercises Compose config
   and missing-credential rejection with dummy values. No database starts.
2. Only after clearance, an authorized human operator stages verified images
   locally. Use a fresh dedicated host, restricted backups and separate random
   credentials. Supply PILOT_ADMIN_SECRET_FILE as an absolute private path
   outside Git and SONAR_JDBC_PASSWORD through the protected operator session.
   Container admins can inspect the environment. Disable shell tracing and
   config dumps, restrict Docker access and never log secrets. The SQL bootstrap
   creates an unprivileged login on first initialization only. Check statement
   logging and access restrictions before initialization.
3. From this directory use `docker compose -f compose.json config --quiet`
   then `docker compose -f compose.json up -d --wait`. Record image IDs and
   startup time. On failure stop, retain private diagnostics and preserve volumes.
   No external network, socket mount or published DB port. Verify loopback
   access at 127.0.0.1 port 19000, remote denial and denial of anonymous
   project reads. Rotate bootstrap admin immediately. Create a private project,
   remove default group grants, separate reader/admin and short-lived
   project-scoped analysis credentials. Keep the host isolated from PR jobs.
4. Monitor DB readiness, system UP, queue age, failed tasks, disk watermark,
   memory pressure, restart counts and backup age. Measure idle and peak
   cgroup CPU, RSS, disk growth, queue wait, build and compute durations on
   two sequential Main revisions. Stop on resource contention. No SLO claimed.

## Main evidence and attribution

[Community Build supports Main only](https://docs.sonarsource.com/sonarqube-community-build/feature-comparison-table).
In a trusted Main dispatch only, refresh origin/main, require authoritative
remote SHA, runner event, repository, exact tree and protected workflow match.
Run the existing native Linux and Angular producers once. The companion
coverage trial writes a private product-coverage.json in runner temp.
At repository root, `node docs/quality/community-pilot/preflight.mjs <receipt>`
checks the same run/attempt and bytes and emits an offline plan. Local refs
and a caller-supplied receipt cannot establish trust. Require clean checkout,
external run provenance and freshness again immediately before publication.
Serialize analyses. A PR, group or stale replay must never update this project.

After separate approval qualify [one multi-language build](https://docs.sonarsource.com/sonarqube-community-build/analyzing-source-code/dotnet-environments/overview)
with begin, existing deterministic compilation, native measurement and end.
Use [Coverlet OpenCover](https://docs.sonarsource.com/sonarqube-community-build/analyzing-source-code/test-coverage/dotnet-test-coverage)
and [Angular LCOV](https://docs.sonarsource.com/sonarqube-community-build/analyzing-source-code/test-coverage/javascript-typescript-test-coverage).
The plan deliberately cannot execute. scanAll alone does not establish scope.
Reconcile tracked files, scanner components, generated declarations, test,
mock, story, retired and operational records against the product receipts
before enabling publication. No Python or operational coverage import.
Unknown or mixed denominators block acceptance. Keep excluded source groups
visible in their own inventory. Never filter findings to improve metrics.

A restricted human review must bind compute task, success, analysis ID,
project, revision, report digests, file paths and line state to the same run.
Compare source-level mappings independently. Record condition counters and
sequence/branch differences separately. Treat unresolved mappings, unmatched
files, an empty component, a changed denominator and stale history as BLOCKED.
Record duplication density, complexity, remediation minutes, reliability,
new-code baseline, rule-profile hash and trends with native units per analysis.
Reconcile a second Main revision and repeat after restore. Synthetic fixture
checks do not establish this result or resolve #3466.

## Backup, upgrade and rollback

Drain tasks, suspend submissions and use a restricted encrypted PostgreSQL
custom-format dump, role inventory and separate protected secrets backup.
Record checksums, SQL, configuration commit, extension hashes, image digests,
access lists, project settings and two analysis IDs. Test the dump in a fresh
isolated project with separate volumes and port. Restore roles and database
before starting the matching server, use fresh search data and allow
[reindexing](https://docs.sonarsource.com/sonarqube-community-build/server-update-and-maintenance/maintenance/backup-and-restore).
Repeat access, health, history and line checks. Record recovery duration and
actual recovery point. Never restore over the only copy.

Rehearse each supported upgrade on that clone. On failure stop it, restore the
pre-upgrade DB into another clean volume with the previous config, extensions
and image, then repeat verification. Never downgrade against a migrated DB.
For configuration rollback restore the reviewed commit and restart the isolated
stack. To abandon the pilot stop the Compose project without deleting volumes,
revoke credentials and revert the trial files. Existing gates and holds remain.
