#!/usr/bin/env bash
set -Eeuo pipefail

router="$(realpath scripts/ci/route-main-ci-changes.sh)"
tmp_root="$(mktemp -d)"
trap 'rm -rf "$tmp_root"' EXIT

init_repo() {
  local repo="$1"
  shift
  mkdir -p "$repo"
  git -C "$repo" init -q
  git -C "$repo" config user.name "CI Router Test"
  git -C "$repo" config user.email "ci-router@example.invalid"

  local scope
  for scope in "$@"; do
    mkdir -p "$repo/tests/Coglatas.Tests/$scope"
    : > "$repo/tests/Coglatas.Tests/$scope/.keep"
  done
}

commit_all() {
  local repo="$1"
  local message="$2"
  git -C "$repo" add .
  git -C "$repo" commit -qm "$message"
  git -C "$repo" rev-parse HEAD
}

route_repo() {
  local repo="$1"
  local base="$2"
  local head="$3"
  local event="${4:-pull_request}"
  local output summary
  # Router artifacts must not become inputs to a later fixture commit.
  output="$(mktemp "$tmp_root/router-output.XXXXXX")"
  summary="$output.summary"
  : > "$summary"
  printf '%s\n' "$event" >> "$tmp_root/router-invocations.txt"

  (
    cd "$repo"
    BASE_SHA="$base" \
    HEAD_SHA="$head" \
    BASE_REF="${5:-}" \
    HEAD_REF="${6:-}" \
    GITHUB_SHA="$head" \
    GITHUB_EVENT_NAME="$event" \
    GITHUB_OUTPUT="$output" \
    GITHUB_STEP_SUMMARY="$summary" \
    RUNNER_TEMP="$tmp_root" \
      bash "$router"
  )

  assert_output_contract "$output"
  printf '%s\n' "$output"
}

value_of() {
  local output="$1"
  local key="$2"
  sed -n "s/^${key}=//p" "$output" | tail -n 1
}

assert_eq() {
  local expected="$1"
  local actual="$2"
  local label="$3"
  if [[ "$actual" != "$expected" ]]; then
    echo "router assertion failed: $label expected=$expected actual=$actual" >&2
    exit 1
  fi
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"
  if [[ "$haystack" != *"$needle"* ]]; then
    echo "router assertion failed: $label missing '$needle' in '$haystack'" >&2
    exit 1
  fi
}

assert_routes() {
  local output="$1"
  local label="$2"
  shift 2
  local expectation
  for expectation in "$@"; do
    assert_eq "${expectation#*=}" "$(value_of "$output" "${expectation%%=*}")" \
      "$label ${expectation%%=*}"
  done
}

route_boolean_keys=(
  backend backend_ef backend_tests backend_pr07b backend_pr07c backend_pr07d
  frontend frontend_build frontend_unit frontend_architecture frontend_license_guard
  frontend_storybook frontend_playwright avmig_contract avmig_selftests security
  security_dotnet security_compose security_migration security_image functional aq_browser aq_browser_required shared_registration_browser
)

assert_output_contract() {
  local output="$1"
  if ! awk -F= \
    -v expected="${route_boolean_keys[*]} backend_test_scope backend_test_filter frontend_unit_scope frontend_unit_features functional_reason functional_domains aq_pr_profiles" '
    BEGIN {
      count = split(expected, keys, " ")
      for (i = 1; i <= count; i++) allowed[keys[i]] = 1
    }
    {
      if (index($0, "=") == 0 || !($1 in allowed)) {
        print "router assertion failed: unexpected output record" > "/dev/stderr"
        failed = 1
      }
      seen[$1]++
    }
    END {
      for (key in allowed) {
        if (seen[key] != 1) {
          printf "router assertion failed: output %s expected once, got %d\n", key, seen[key] > "/dev/stderr"
          failed = 1
        }
      }
      exit failed
    }
  ' "$output"; then
    exit 1
  fi
}

assert_all_validation() {
  local output="$1"
  local label="$2"
  local reason="${3:-unknown-diff-run-all}"
  local key
  for key in "${route_boolean_keys[@]}"; do
    assert_eq true "$(value_of "$output" "$key")" "$label $key"
  done
  assert_routes "$output" "$label" backend_test_scope=full backend_test_filter= \
    frontend_unit_scope=full frontend_unit_features= "functional_reason=$reason"
}

assert_documentation_only() {
  local output="$1"
  local label="$2"
  local key
  for key in "${route_boolean_keys[@]}"; do
    assert_eq false "$(value_of "$output" "$key")" "$label $key"
  done
  assert_routes "$output" "$label" backend_test_scope=none backend_test_filter= \
    frontend_unit_scope=none frontend_unit_features= functional_reason=validated-documentation-only
}

# Announcement runtime + persistence + migration should remain scoped, while EF
# validation is enabled and unrelated TASK-V1 PR07 suites remain off.
repo="$tmp_root/announcement"
init_repo "$repo" Announcements PostgreSql
mkdir -p \
  "$repo/src/Coglatas.Application/Announcements" \
  "$repo/src/Coglatas.Infrastructure/Persistence/Migrations" \
  "$repo/src/Coglatas.Infrastructure/Persistence"
printf 'public sealed class AnnouncementDraftService {}\n' > "$repo/src/Coglatas.Application/Announcements/AnnouncementDraftService.cs"
printf 'public sealed class AnnouncementRepository {}\n' > "$repo/src/Coglatas.Infrastructure/Persistence/AnnouncementRepository.cs"
base="$(commit_all "$repo" base)"
printf 'public sealed class AnnouncementDraftService { public string Announcement => "changed"; }\n' > "$repo/src/Coglatas.Application/Announcements/AnnouncementDraftService.cs"
printf 'public sealed class AnnouncementRepository { public string Announcement => "changed"; }\n' > "$repo/src/Coglatas.Infrastructure/Persistence/AnnouncementRepository.cs"
printf 'public sealed class AddAnnouncementDistributionTargets {}\n' > "$repo/src/Coglatas.Infrastructure/Persistence/Migrations/20260901000000_AddAnnouncementDistributionTargets.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend)" "announcement backend"
assert_eq true "$(value_of "$output" backend_ef)" "announcement EF"
assert_eq true "$(value_of "$output" backend_tests)" "announcement tests"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "announcement scope"
filter="$(value_of "$output" backend_test_filter)"
assert_contains "$filter" 'Coglatas.Tests.Announcements' "announcement filter"
assert_contains "$filter" 'Coglatas.Tests.PostgreSql' "announcement persistence filter"
assert_eq false "$(value_of "$output" backend_pr07b)" "announcement PR07-B"
assert_eq false "$(value_of "$output" backend_pr07c)" "announcement PR07-C"
assert_eq false "$(value_of "$output" backend_pr07d)" "announcement PR07-D"

# Shared DI is content-aware: an Announcement-only registration must not widen
# normal backend tests to the full suite.
repo="$tmp_root/shared-di"
init_repo "$repo" Announcements
mkdir -p "$repo/src/Coglatas.Infrastructure"
printf 'public static class DependencyInjection {}\n' > "$repo/src/Coglatas.Infrastructure/DependencyInjection.cs"
base="$(commit_all "$repo" base)"
printf '%s\n' \
  'public static class DependencyInjection {' \
  '  // Announcement registration' \
  '  // services.AddScoped<IAnnouncementDistributionStore, AnnouncementDistributionStore>();' \
  '}' > "$repo/src/Coglatas.Infrastructure/DependencyInjection.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "shared DI scope"
assert_contains "$(value_of "$output" backend_test_filter)" 'Coglatas.Tests.Announcements' "shared DI filter"

# Task comments / mentions / assignments route the Projects namespace plus the
# focused TASK-V1-PR07-B gate, without enabling C or D.
repo="$tmp_root/pr07b"
init_repo "$repo" Projects
mkdir -p "$repo/src/Coglatas.Application/Projects"
printf 'public sealed class TaskSubresourceService {}\n' > "$repo/src/Coglatas.Application/Projects/TaskSubresourceService.cs"
base="$(commit_all "$repo" base)"
printf 'public sealed class TaskSubresourceService { /* TaskComment Mention Assignee */ }\n' > "$repo/src/Coglatas.Application/Projects/TaskSubresourceService.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "PR07-B scope"
assert_contains "$(value_of "$output" backend_test_filter)" 'Coglatas.Tests.Projects' "PR07-B filter"
assert_eq true "$(value_of "$output" backend_pr07b)" "PR07-B route"
assert_eq false "$(value_of "$output" backend_pr07c)" "PR07-C isolation"
assert_eq false "$(value_of "$output" backend_pr07d)" "PR07-D isolation"

# A normal backend test file can carry no TASK-V1-PR07 traits. Classifying it
# must remain successful under set -e and must not fabricate a PR07 gate.
repo="$tmp_root/ordinary-backend-test"
init_repo "$repo" Projects
printf '%s\n' \
  'namespace Coglatas.Tests.Projects;' \
  'public sealed class ResearchPlanServiceTests { /* Issue364 */ }' \
  > "$repo/tests/Coglatas.Tests/Projects/ResearchPlanServiceTests.cs"
base="$(commit_all "$repo" base)"
printf '%s\n' \
  'namespace Coglatas.Tests.Projects;' \
  'public sealed class ResearchPlanServiceTests { /* Issue364 Issue366 */ }' \
  > "$repo/tests/Coglatas.Tests/Projects/ResearchPlanServiceTests.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend)" "ordinary backend test backend"
assert_eq true "$(value_of "$output" backend_tests)" "ordinary backend test tests"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "ordinary backend test scope"
assert_contains "$(value_of "$output" backend_test_filter)" 'Coglatas.Tests.Projects' "ordinary backend test filter"
assert_eq false "$(value_of "$output" backend_pr07b)" "ordinary backend test PR07-B"
assert_eq false "$(value_of "$output" backend_pr07c)" "ordinary backend test PR07-C"
assert_eq false "$(value_of "$output" backend_pr07d)" "ordinary backend test PR07-D"

# Production backend changes must also route the authenticated runtime security
# gate. A scoped unit-test route is not sufficient for OpenAPI/Schemathesis and
# authorization-contract changes.
repo="$tmp_root/security-runtime-source"
init_repo "$repo" Projects
mkdir -p "$repo/src/Coglatas.Application/Projects"
printf 'public sealed class ProjectMutationService {}\n' > "$repo/src/Coglatas.Application/Projects/ProjectMutationService.cs"
base="$(commit_all "$repo" base)"
printf 'public sealed class ProjectMutationService { public int Version => 2; }\n' > "$repo/src/Coglatas.Application/Projects/ProjectMutationService.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" security)" "runtime source security"
assert_eq true "$(value_of "$output" avmig_contract)" "runtime source AV-MIG contract"
assert_eq false "$(value_of "$output" avmig_selftests)" "runtime source verifier self-tests"
assert_eq false "$(value_of "$output" security_dotnet)" "runtime source dependency scan"
assert_eq true "$(value_of "$output" security_compose)" "runtime source security compose"

# Security harness changes must test the harness itself rather than passing on
# static routing only.
repo="$tmp_root/security-runtime-harness"
init_repo "$repo"
mkdir -p "$repo/scripts/security"
printf 'echo base\n' > "$repo/scripts/security/schemathesis-runner.sh"
base="$(commit_all "$repo" base)"
printf 'echo changed\n' > "$repo/scripts/security/schemathesis-runner.sh"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" security_compose)" "security harness compose"
assert_eq true "$(value_of "$output" avmig_contract)" "security harness same-revision OpenAPI producer"
assert_eq false "$(value_of "$output" security_dotnet)" "security harness dependency scan"

# AV-MIG contract verification depends on the effective .NET SDK/build
# configuration as well as source files. Each of these inputs must route the
# client-independent contract gate even when it is the only changed file.
for avmig_input in \
  global.json \
  NuGet.config \
  Directory.Build.props \
  src/Coglatas.Web/Coglatas.Web.csproj; do
  slug="${avmig_input//\//-}"
  repo="$tmp_root/avmig-build-${slug//./-}"
  init_repo "$repo"
  printf 'base\n' > "$repo/README.md"
  base="$(commit_all "$repo" base)"
  mkdir -p "$(dirname "$repo/$avmig_input")"
  printf 'changed\n' > "$repo/$avmig_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_eq true "$(value_of "$output" avmig_contract)" "AV-MIG build input $avmig_input"
  assert_eq true "$(value_of "$output" avmig_selftests)" "AV-MIG build input verifier self-tests $avmig_input"
  assert_eq true "$(value_of "$output" security_dotnet)" "AV-MIG build input dependency scan $avmig_input"
done

# Program/AppHub changes are concrete mutation targets and must rerun the
# expensive verifier self-tests before merge.
repo="$tmp_root/avmig-mutation-target"
init_repo "$repo"
mkdir -p "$repo/src/Coglatas.Web/Realtime"
printf 'app.MapHub<AppHub>("/hubs/app");\n' > "$repo/src/Coglatas.Web/Program.cs"
printf '[Authorize] public sealed class AppHub {}\n' > "$repo/src/Coglatas.Web/Realtime/AppHub.cs"
base="$(commit_all "$repo" base)"
printf 'app.MapHub<AppHub>("/hubs/app"); // changed\n' > "$repo/src/Coglatas.Web/Program.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" avmig_contract)" "AV-MIG mutation target contract"
assert_eq true "$(value_of "$output" avmig_selftests)" "AV-MIG mutation target self-tests"

# CI infrastructure changes must exercise both the AV-MIG/OpenAPI contract and
# its verifier self-tests. This prevents a CI-only edit from silently disabling
# the contract producer while still claiming verifier coverage.
repo="$tmp_root/ci-infrastructure"
init_repo "$repo"
mkdir -p "$repo/.github/workflows"
printf 'name: CI\n' > "$repo/.github/workflows/ci.yml"
base="$(commit_all "$repo" base)"
printf 'name: CI\n# changed\n' > "$repo/.github/workflows/ci.yml"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" avmig_contract)" "CI infrastructure AV-MIG contract"
assert_eq true "$(value_of "$output" avmig_selftests)" "CI infrastructure AV-MIG self-tests"
assert_eq full "$(value_of "$output" backend_test_scope)" "CI infrastructure backend full suite"

# ReSharper/editor configuration changes must route through the shared .NET
# build so the PR ReSharper lane cannot be bypassed by config-only changes.
for config_input in .editorconfig Coglatas.slnx.DotSettings nested/rules.dotsettings; do
  slug="${config_input//\//-}"
  repo="$tmp_root/resharper-config-${slug//./-}"
  init_repo "$repo"
  printf 'base\n' > "$repo/README.md"
  base="$(commit_all "$repo" base)"
  mkdir -p "$(dirname "$repo/$config_input")"
  printf 'changed\n' > "$repo/$config_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_eq true "$(value_of "$output" backend)" "ReSharper config backend $config_input"
  assert_eq true "$(value_of "$output" backend_tests)" "ReSharper config tests $config_input"
  assert_eq full "$(value_of "$output" backend_test_scope)" "ReSharper config full scope $config_input"
done

# Main browser artifact workflow changes must keep the browser matrix enabled.
for workflow_input in \
  .github/workflows/main-build-artifacts.yml \
  .github/workflows/compat-critical-preflight.yml \
  .github/workflows/mobile-compatibility.yml; do
  slug="${workflow_input//\//-}"
  repo="$tmp_root/browser-workflow-${slug//./-}"
  init_repo "$repo"
  printf 'base\n' > "$repo/README.md"
  base="$(commit_all "$repo" base)"
  mkdir -p "$(dirname "$repo/$workflow_input")"
  printf 'changed\n' > "$repo/$workflow_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_eq true "$(value_of "$output" frontend_playwright)" "browser workflow route $workflow_input"
done

# Cross-cutting Common changes intentionally fail safe to the full backend suite.
repo="$tmp_root/common"
init_repo "$repo" Announcements
mkdir -p "$repo/src/Coglatas.Application/Common"
printf 'public sealed class Clock {}\n' > "$repo/src/Coglatas.Application/Common/Clock.cs"
base="$(commit_all "$repo" base)"
printf 'public sealed class Clock { public int Version => 2; }\n' > "$repo/src/Coglatas.Application/Common/Clock.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq full "$(value_of "$output" backend_test_scope)" "common fallback"

# A lockfile-only change is a full dependency-graph change, not an incidental
# source edit. CI and NuGet security must execute even without csproj changes.
repo="$tmp_root/nuget-production-lock-only"
init_repo "$repo"
printf 'base\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
mkdir -p "$repo/src/Coglatas.Infrastructure"
printf '{"version":1}\n' > "$repo/src/Coglatas.Infrastructure/packages.lock.json"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend)" "NuGet production lock backend"
assert_eq true "$(value_of "$output" backend_ef)" "NuGet production lock EF"
assert_eq full "$(value_of "$output" backend_test_scope)" "NuGet production lock full tests"
assert_eq true "$(value_of "$output" security_dotnet)" "NuGet production lock SCA"
assert_eq true "$(value_of "$output" security_image)" "NuGet production lock container"
assert_eq true "$(value_of "$output" security_migration)" "NuGet production lock migrations"
assert_eq true "$(value_of "$output" avmig_contract)" "NuGet production lock contract"

repo="$tmp_root/nuget-test-lock-only"
init_repo "$repo"
printf 'base\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
mkdir -p "$repo/tests/Coglatas.Tests"
printf '{"version":1}\n' > "$repo/tests/Coglatas.Tests/packages.lock.json"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend)" "NuGet test lock backend"
assert_eq full "$(value_of "$output" backend_test_scope)" "NuGet test lock full tests"
assert_eq true "$(value_of "$output" security_dotnet)" "NuGet test lock SCA"
assert_eq false "$(value_of "$output" security_image)" "NuGet test lock not production image"

# A positively identified documentation-only diff is the sole exemption. A
# new/unclassified path and an invalid base cannot suppress a required owner.
repo="$tmp_root/functional-docs"
init_repo "$repo"
printf 'base\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
printf 'updated prose\n' > "$repo/README.md"
head="$(commit_all "$repo" docs)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq false "$(value_of "$output" functional)" "docs Functional exemption"
assert_eq validated-documentation-only "$(value_of "$output" functional_reason)" "docs routing reason"
base="$head"
mkdir -p "$repo/new-runtime"
printf 'unknown executable input\n' > "$repo/new-runtime/entry"
head="$(commit_all "$repo" runtime)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" functional)" "unknown Functional path"
assert_eq true "$(value_of "$output" backend)" "Functional needs .NET artifact"
assert_eq true "$(value_of "$output" frontend_build)" "Functional needs frontend artifact"
output="$(route_repo "$repo" "1111111111111111111111111111111111111111" "$head")"
assert_eq true "$(value_of "$output" functional)" "invalid base enables Functional"
assert_eq unknown-diff-run-all "$(value_of "$output" functional_reason)" "invalid base reason"

# A documentation directory or license-like filename does not make executable
# code or machine-readable fixtures safe to exempt from real-stack owners.
for unclassified_input in docs/runtime-policy.mjs docs/runtime-fixture.json LICENSE-runtime.sh; do
  slug="${unclassified_input//\//-}"
  repo="$tmp_root/functional-unclassified-${slug//./-}"
  init_repo "$repo"
  printf 'base\n' > "$repo/README.md"
  base="$(commit_all "$repo" base)"
  mkdir -p "$(dirname "$repo/$unclassified_input")"
  printf 'runtime input\n' > "$repo/$unclassified_input"
  head="$(commit_all "$repo" runtime)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_eq true "$(value_of "$output" functional)" "unclassified Functional input $unclassified_input"
  assert_eq runtime-or-unclassified-change "$(value_of "$output" functional_reason)" "unclassified reason $unclassified_input"
done

# Tool-only edits must execute the formal verifier and local CLI boundary tests.
repo="$tmp_root/security-architecture-tool"
init_repo "$repo" SecurityArchitecture Tools
printf 'base\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
mkdir -p "$repo/tools/Coglatas.SecurityArchitecture"
printf 'changed verifier\n' > "$repo/tools/Coglatas.SecurityArchitecture/ContractValidator.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend)" "SEC-ARCH tool build"
assert_eq true "$(value_of "$output" backend_tests)" "SEC-ARCH tool execution"
assert_eq true "$(value_of "$output" security_dotnet)" "SEC-ARCH security route"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "SEC-ARCH scoped tests"
assert_eq 'FullyQualifiedName~Coglatas.Tests.SecurityArchitecture|FullyQualifiedName~Coglatas.Tests.Tools' "$(value_of "$output" backend_test_filter)" "SEC-ARCH and CLI boundary filter"

# A later Reader-only change must retain the boundary owner without changing a test file.
repo="$tmp_root/repository-reader-only"
init_repo "$repo" SecurityArchitecture Tools
mkdir -p "$repo/tools/Coglatas.SecurityArchitecture"
printf 'base reader\n' > "$repo/tools/Coglatas.SecurityArchitecture/RepositoryArtifactReader.cs"
base="$(commit_all "$repo" base)"
printf 'changed reader\n' > "$repo/tools/Coglatas.SecurityArchitecture/RepositoryArtifactReader.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq true "$(value_of "$output" backend_tests)" "Reader-only execution"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "Reader-only scoped tests"
assert_contains "$(value_of "$output" backend_test_filter)" 'Coglatas.Tests.SecurityArchitecture' "Reader-only formal verifier owner"
assert_contains "$(value_of "$output" backend_test_filter)" 'Coglatas.Tests.Tools' "Reader-only CLI boundary owner"

# Shared Web-child cleanup changes must retain every dependent owner scope.
for helper_input in OwnedChildProcessShutdown.cs OwnedChildProcessShutdownTests.cs; do
  repo="$tmp_root/owned-child-${helper_input//./-}"
  init_repo "$repo" TestInfrastructure SecurityArchitecture PostgreSql
  printf 'base\n' > "$repo/README.md"
  printf 'original process control\n' > "$repo/tests/Coglatas.Tests/TestInfrastructure/$helper_input"
  base="$(commit_all "$repo" base)"
  printf 'changed process control\n' > "$repo/tests/Coglatas.Tests/TestInfrastructure/$helper_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_eq true "$(value_of "$output" backend_tests)" "owned child helper execution $helper_input"
  assert_eq true "$(value_of "$output" backend_ef)" "owned child PostgreSQL validation $helper_input"
  assert_eq scoped "$(value_of "$output" backend_test_scope)" "owned child dependent scopes $helper_input"
  filter="$(value_of "$output" backend_test_filter)"
  assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.TestInfrastructure' "owned child infrastructure controls $helper_input"
  assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.SecurityArchitecture' "owned child SEC-ARCH owners $helper_input"
  assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.PostgreSql' "owned child PostgreSQL HTTP owners $helper_input"
done

repo="$tmp_root/owned-child-fixture"
init_repo "$repo" TestInfrastructure SecurityArchitecture PostgreSql
printf 'original fixture\n' > "$repo/tests/Coglatas.Tests/SecurityArchitecture/SecurityArchitectureSignalRFixture.cs"
base="$(commit_all "$repo" base)"
printf 'changed fixture\n' > "$repo/tests/Coglatas.Tests/SecurityArchitecture/SecurityArchitectureSignalRFixture.cs"
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
filter="$(value_of "$output" backend_test_filter)"
assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.SecurityArchitecture' "fixture-only SEC-ARCH owners"
assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.PostgreSql' "fixture-only PostgreSQL HTTP owners"

repo="$tmp_root/owned-child-rename"
init_repo "$repo" TestInfrastructure SecurityArchitecture PostgreSql
printf 'retained process helper\n' > "$repo/tests/Coglatas.Tests/TestInfrastructure/OwnedChildProcessShutdown.cs"
git -C "$repo" config diff.renames true
base="$(commit_all "$repo" base)"
# A scoped destination alone omits PostgreSQL owners when rename detection hides
# the old helper path. Both specialized workflows already match this destination.
[[ "$(realpath "$repo")" == "$tmp_root/"* ]] || exit 1
git -C "$repo" mv tests/Coglatas.Tests/TestInfrastructure/OwnedChildProcessShutdown.cs tests/Coglatas.Tests/SecurityArchitecture/RenamedProcessShutdown.cs
head="$(commit_all "$repo" head)"
output="$(route_repo "$repo" "$base" "$head")"
assert_eq scoped "$(value_of "$output" backend_test_scope)" "renamed helper remains concretely scoped"
filter="$(value_of "$output" backend_test_filter)"
assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.TestInfrastructure' "renamed helper controls"
assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.SecurityArchitecture' "renamed helper SEC-ARCH owners"
assert_contains "$filter" 'FullyQualifiedName~Coglatas.Tests.PostgreSql' "renamed helper PostgreSQL HTTP owners"

# MQ-04: each route below uses a real base-to-head Git history, with event
# inputs supplied as the workflow would supply them for a merge group.
repo="$tmp_root/group-docs"
init_repo "$repo"
mkdir -p "$repo/docs"
printf 'Original plan\n' > "$repo/docs/plan.md"
base="$(commit_all "$repo" base)"
printf 'Updated plan\n' > "$repo/docs/plan.md"
head="$(commit_all "$repo" docs)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_documentation_only "$output" "group docs"

repo="$tmp_root/group-frontend"
init_repo "$repo"
mkdir -p "$repo/frontend/src/app/features/projects"
printf 'export const value = 1;\n' > "$repo/frontend/src/app/features/projects/project.component.ts"
printf 'describe("project", () => {});\n' > "$repo/frontend/src/app/features/projects/project.component.spec.ts"
base="$(commit_all "$repo" base)"
printf 'export const value = 2;\n' > "$repo/frontend/src/app/features/projects/project.component.ts"
head="$(commit_all "$repo" frontend)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_routes "$output" "group frontend" backend=true backend_tests=false \
  frontend=true frontend_build=true frontend_unit=true frontend_unit_scope=features \
  frontend_unit_features=projects frontend_architecture=true frontend_playwright=true \
  frontend_storybook=false security=false functional=true

# The final entry alone is documentation-only. The complete group still owns
# the earlier backend change, and ordinary PR inputs retain the same routes.
repo="$tmp_root/group-earlier-backend-last-docs"
init_repo "$repo" Projects
mkdir -p "$repo/src/Coglatas.Application/Projects"
printf 'public sealed class ProjectMutationService {}\n' > "$repo/src/Coglatas.Application/Projects/ProjectMutationService.cs"
printf 'Original plan\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
printf 'public sealed class ProjectMutationService { /* TaskComment */ }\n' > "$repo/src/Coglatas.Application/Projects/ProjectMutationService.cs"
backend_head="$(commit_all "$repo" earlier-backend-entry)"
backend_output="$(route_repo "$repo" "$base" "$backend_head" merge_group)"
assert_routes "$backend_output" "group backend" backend=true backend_tests=true \
  backend_test_scope=scoped backend_test_filter=FullyQualifiedName~Coglatas.Tests.Projects \
  backend_pr07b=true frontend_build=true frontend_unit=false avmig_contract=true \
  security=true security_compose=true security_dotnet=false functional=true
printf 'Later documentation entry\n' > "$repo/README.md"
head="$(commit_all "$repo" final-docs-entry)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_eq "$(cat "$backend_output")" "$(cat "$output")" "whole group preserves earlier backend routes"
last_output="$(route_repo "$repo" "$backend_head" "$head" merge_group)"
assert_documentation_only "$last_output" "last entry alone"
pr_output="$(route_repo "$repo" "$base" "$head" pull_request)"
assert_eq "$(cat "$output")" "$(cat "$pr_output")" "PR input compatibility"

# Both sides of a rename must be classified even with rename detection enabled
# in repository configuration. A docs destination cannot hide removed code.
for rename_target in backend docs; do
  repo="$tmp_root/group-rename-$rename_target"
  init_repo "$repo" Projects
  mkdir -p "$repo/frontend/src/app/features/projects" "$repo/src/Coglatas.Application/Projects" "$repo/docs"
  printf 'original component\n' > "$repo/frontend/src/app/features/projects/project.component.ts"
  printf 'describe("project", () => {});\n' > "$repo/frontend/src/app/features/projects/project.component.spec.ts"
  printf 'public sealed class ProjectMutationService { /* TaskComment */ }\n' > "$repo/src/Coglatas.Application/Projects/ProjectMutationService.cs"
  git -C "$repo" config diff.renames true
  base="$(commit_all "$repo" base)"
  if [[ "$rename_target" == backend ]]; then
    git -C "$repo" mv frontend/src/app/features/projects/project.component.ts src/Coglatas.Application/Projects/MovedComponent.cs
  else
    git -C "$repo" mv src/Coglatas.Application/Projects/ProjectMutationService.cs docs/moved.md
  fi
  head="$(commit_all "$repo" rename)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "group rename to $rename_target" backend=true backend_tests=true \
    backend_test_scope=scoped security_compose=true functional=true
  assert_contains "$(value_of "$output" backend_test_filter)" Coglatas.Tests.Projects "renamed backend owner"
  if [[ "$rename_target" == backend ]]; then
    assert_routes "$output" "renamed frontend owner" frontend_unit=true frontend_unit_features=projects \
      frontend_architecture=true frontend_playwright=true
  else
    assert_routes "$output" "renamed code to docs" backend_pr07b=true
  fi
done

repo="$tmp_root/group-deleted-test"
init_repo "$repo" Projects
printf 'public class DeletedTests { /* TaskV1PR07B */ }\n' > "$repo/tests/Coglatas.Tests/Projects/DeletedTests.cs"
base="$(commit_all "$repo" base)"
git -C "$repo" rm -q tests/Coglatas.Tests/Projects/DeletedTests.cs
head="$(commit_all "$repo" delete)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_routes "$output" "deleted test" backend=true backend_tests=true backend_test_scope=scoped \
  backend_pr07b=true backend_pr07c=false backend_pr07d=false functional=true

for shared_input in .github/workflows/ci.yml governance/required-checks.json \
  frontend/package-lock.json package-lock.json \
  src/Coglatas.Infrastructure/packages.lock.json tests/Coglatas.Tests/packages.lock.json; do
  slug="${shared_input//\//-}"
  repo="$tmp_root/group-input-$slug"
  init_repo "$repo"
  mkdir -p "$(dirname "$repo/$shared_input")"
  printf 'original\n' > "$repo/$shared_input"
  base="$(commit_all "$repo" base)"
  printf 'changed\n' > "$repo/$shared_input"
  head="$(commit_all "$repo" shared-input)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "group shared input $shared_input" backend=true frontend_build=true functional=true \
    functional_reason=runtime-or-unclassified-change
  case "$shared_input" in
    .github/workflows/ci.yml)
      assert_all_validation "$output" "group CI input" runtime-or-unclassified-change
      ;;
    governance/*)
      # This existing path conservatively runs all Functional domains and their
      # producers; it does not claim blanket unit/security route selection.
      assert_routes "$output" "group governance" backend_tests=false frontend_unit=false security=false
      ;;
    frontend/package-lock.json)
      assert_routes "$output" "group frontend lock" frontend_unit=true frontend_unit_scope=full \
        frontend_architecture=true frontend_license_guard=true frontend_storybook=true \
        frontend_playwright=true security_image=true security_dotnet=false
      ;;
    package-lock.json)
      assert_routes "$output" "group root lock" frontend_playwright=true frontend_unit=false backend_tests=false
      ;;
    src/*)
      assert_routes "$output" "group production NuGet lock" backend_tests=true backend_test_scope=full \
        backend_ef=true security_dotnet=true security_image=true security_migration=true avmig_contract=true
      ;;
    tests/*)
      assert_routes "$output" "group test NuGet lock" backend_tests=true backend_test_scope=full \
        security_dotnet=true security_image=false
      ;;
  esac
done

# Missing, zero and unresolved endpoints may not turn into a docs exemption.
repo="$tmp_root/group-unavailable-endpoint"
init_repo "$repo"
printf 'original\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
printf 'changed\n' > "$repo/README.md"
head="$(commit_all "$repo" head)"
for absent_sha in '' 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111; do
  output="$(route_repo "$repo" "$absent_sha" "$head" merge_group)"
  assert_all_validation "$output" "unavailable base '$absent_sha'"
  output="$(route_repo "$repo" "$base" "$absent_sha" merge_group)"
  assert_all_validation "$output" "unavailable head '$absent_sha'"
done

# A commit object can resolve while the tree needed for the name diff cannot.
# Remove only a freshly created object in this disposable repository.
repo="$tmp_root/group-missing-tree"
init_repo "$repo"
printf 'original\n' > "$repo/README.md"
base="$(commit_all "$repo" base)"
printf 'changed\n' > "$repo/README.md"
head="$(commit_all "$repo" head)"
missing_object="$(git -C "$repo" rev-parse "$head^{tree}")"
rm -- "$repo/.git/objects/${missing_object:0:2}/${missing_object:2}"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_all_validation "$output" "failed name diff"

# Git's quoted name-only format is not a line-based filename protocol.
assert_unusual_source_path() {
  local fixture="$1" unusual_path="$2"
  local repo="$tmp_root/group-$fixture" base head output
  init_repo "$repo" Projects
  mkdir -p "$repo/src/Coglatas.Application/Projects"
  printf 'public class Example {}\n' > "$repo/$unusual_path"
  base="$(commit_all "$repo" base)"
  printf 'public class Example { /* TaskComment */ }\n' > "$repo/$unusual_path"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "$fixture source path" backend_tests=true backend_test_scope=scoped \
    backend_pr07b=true security_compose=true functional=true
  assert_contains "$(cat "$output.summary")" "$(printf '%q' "$unusual_path")" "$fixture escaped summary path"
}

assert_unusual_source_path quoted $'src/Coglatas.Application/Projects/Service \303\251.cs'
case "$(uname -s)" in
  MSYS*|MINGW*|CYGWIN*)
    printf '%s\n' 'SKIP: literal-newline filename fixture requires a POSIX filesystem and Git path handling.' ;;
  *)
    assert_unusual_source_path newline $'src/Coglatas.Application/Projects/Service\nName.cs' ;;
esac

repo="$tmp_root/architecture-test-source"
init_repo "$repo"
mkdir -p "$repo/tests/Coglatas.Architecture.Tests"
path=tests/Coglatas.Architecture.Tests/LayerDependencyTests.cs
printf 'public class OriginalRule {}\n' > "$repo/$path"
base="$(commit_all "$repo" base)"
printf 'public class UpdatedRule {}\n' > "$repo/$path"
head="$(commit_all "$repo" head)"
for event in pull_request merge_group push; do
  output="$(route_repo "$repo" "$base" "$head" "$event" main topic/architecture)"
  assert_routes "$output" "architecture test source on $event" backend=true backend_tests=true \
    backend_test_scope=full backend_test_filter=
done

# A successful name diff is not enough: content-based selectors must also fail
# safe if an object needed for their patch is unavailable. The real Git diff
# fails after both endpoint commits and trees have resolved successfully.
repo="$tmp_root/group-missing-blob"
init_repo "$repo" Projects
mkdir -p "$repo/src/Coglatas.Application/Projects"
path=src/Coglatas.Application/Projects/ProjectMutationService.cs
printf 'public class Example {}\n' > "$repo/$path"
base="$(commit_all "$repo" base)"
printf 'public class Example { /* TaskComment */ }\n' > "$repo/$path"
head="$(commit_all "$repo" head)"
missing_object="$(git -C "$repo" rev-parse "$head:$path")"
rm -- "$repo/.git/objects/${missing_object:0:2}/${missing_object:2}"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_routes "$output" "failed content diff retains mandatory owner" backend_pr07b=true
assert_all_validation "$output" "failed content diff"

# Directory names are data, not GitHub output records or test-filter syntax.
# Unsafe scope names must retain the real source change's mandatory routes.
for scope_case in newline filter-separator valid; do
  case "$scope_case" in
    newline) scope=$'Projects\nsecurity=false\nfrontend_build=false' ;;
    filter-separator) scope='Projects|FullyQualifiedName~Unrelated' ;;
    valid) scope=Projects_2 ;;
  esac
  repo="$tmp_root/group-backend-scope-$scope_case"
  init_repo "$repo" Projects "$scope"
  mkdir -p "$repo/src/Coglatas.Application/Projects"
  printf 'public class Service {}\n' > "$repo/src/Coglatas.Application/Projects/Service.cs"
  base="$(commit_all "$repo" base)"
  printf 'public class Service { /* TaskComment */ }\n' > "$repo/src/Coglatas.Application/Projects/Service.cs"
  printf 'public class Probe {}\n' > "$repo/tests/Coglatas.Tests/$scope/Probe.cs"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "backend scope $scope_case" backend=true backend_tests=true \
    backend_pr07b=true frontend_build=true security=true security_compose=true functional=true
  if [[ "$scope_case" == valid ]]; then
    assert_routes "$output" "valid backend identifier" backend_test_scope=scoped \
      'backend_test_filter=FullyQualifiedName~Coglatas.Tests.Projects|FullyQualifiedName~Coglatas.Tests.Projects_2'
  else
    assert_routes "$output" "unsafe backend scope $scope_case" backend_test_scope=full backend_test_filter=
  fi
done

for feature_case in newline list-separator valid; do
  case "$feature_case" in
    newline) feature=$'projects\nsecurity=false\nfrontend_build=false' ;;
    list-separator) feature='projects,files' ;;
    valid) feature=project-history_2 ;;
  esac
  repo="$tmp_root/group-frontend-feature-$feature_case"
  init_repo "$repo" Projects
  mkdir -p "$repo/src/Coglatas.Application/Projects" "$repo/frontend/src/app/features/$feature"
  printf 'public class Service {}\n' > "$repo/src/Coglatas.Application/Projects/Service.cs"
  printf 'export const value = 1;\n' > "$repo/frontend/src/app/features/$feature/project.component.ts"
  printf 'describe("project", () => {});\n' > "$repo/frontend/src/app/features/$feature/project.component.spec.ts"
  base="$(commit_all "$repo" base)"
  printf 'public class Service { /* TaskComment */ }\n' > "$repo/src/Coglatas.Application/Projects/Service.cs"
  printf 'export const value = 2;\n' > "$repo/frontend/src/app/features/$feature/project.component.ts"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "frontend feature $feature_case" backend=true backend_tests=true \
    backend_pr07b=true frontend_build=true frontend_unit=true security=true security_compose=true functional=true
  if [[ "$feature_case" == valid ]]; then
    assert_routes "$output" "valid frontend slug" frontend_unit_scope=features frontend_unit_features=project-history_2
  else
    assert_routes "$output" "unsafe frontend feature $feature_case" frontend_unit_scope=full frontend_unit_features=
  fi
done

# Shared Forms changes retain the ordinary Forms namespace and add AQ. A
# frontend-only change and a manifest-only change must not omit AQ evidence.
# Content-based routing may select another owner for a survey controller or
# entity; retain that owner as well as AQ.
for aq_input in \
  src/Coglatas.Application/Forms/SurveyManagement/Probe.cs \
  src/Coglatas.Domain/Entities/SurveySubmissionEntities.cs \
  src/Coglatas.Infrastructure/Persistence/AqSurveyManagementRepository.cs \
  src/Coglatas.Web/Controllers/AqSurveyManagementController.cs \
  frontend/src/app/features/aq/aq-management.ts \
  scripts/ci/aq-basic-required-tests.txt; do
  repo="$tmp_root/aq-routing-$(basename "$aq_input")"
  init_repo "$repo" Aq Forms PostgreSql Workspaces
  mkdir -p "$repo/$(dirname "$aq_input")"
  printf 'WorkspaceProbe original\n' > "$repo/$aq_input"
  base="$(commit_all "$repo" base)"
  printf 'WorkspaceProbe changed\n' > "$repo/$aq_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_routes "$output" "AQ basic owner $aq_input" backend=true backend_tests=true backend_test_scope=scoped aq_browser=true
  filter="$(value_of "$output" backend_test_filter)"
  assert_contains "|$filter|" '|FullyQualifiedName~Coglatas.Tests.Aq|' "AQ native owner $aq_input"
  case "$aq_input" in
    src/Coglatas.Application/Forms/*)
      assert_contains "|$filter|" '|FullyQualifiedName~Coglatas.Tests.Forms|' "shared Forms owner retained"
      ;;
    src/Coglatas.Domain/Entities/*|src/Coglatas.Infrastructure/Persistence/*)
      assert_contains "|$filter|" '|FullyQualifiedName~Coglatas.Tests.PostgreSql|' "PostgreSQL owner retained"
      ;;
    frontend/*)
      assert_routes "$output" "AQ frontend routing retained" frontend=true frontend_build=true frontend_playwright=true
      ;;
  esac
done

# Exercise browser-only owners, shared runtime inputs, and the current Web
# SurveyFeedback composition root even outside the AQ integration branch.
aq_case=0
for aq_input in \
  tests/aq-acceptance/run-basic-host.mjs \
  tests/Coglatas.Tests/Aq/Probe.cs \
  src/Coglatas.Web/SurveyFeedback/FeedbackExportSessionWorkRunner.cs \
  src/Coglatas.Application/Events/Probe.cs \
  src/Coglatas.Infrastructure/Persistence/Migrations/Probe.cs \
  frontend/src/app/core/auth/probe.ts \
  governance/required-checks.json \
  scripts/ci/route-main-ci-changes.sh; do
  aq_case=$((aq_case + 1))
  repo="$tmp_root/aq-browser-$aq_case"
  init_repo "$repo" Aq Forms
  mkdir -p "$repo/$(dirname "$aq_input")"
  printf 'Original\n' > "$repo/$aq_input"
  base="$(commit_all "$repo" base)"
  printf 'Changed\n' > "$repo/$aq_input"
  head="$(commit_all "$repo" head)"
  output="$(route_repo "$repo" "$base" "$head" merge_group)"
  assert_routes "$output" "AQ browser owner $aq_input" functional=true aq_browser=true
done

repo="$tmp_root/aq-browser-scope"
init_repo "$repo"
mkdir -p "$repo/frontend/src/app/features/projects" "$repo/docs"
printf 'Original\n' > "$repo/frontend/src/app/features/projects/probe.ts"
printf 'Original\n' > "$repo/docs/plan.md"
base="$(commit_all "$repo" base)"
printf 'Changed\n' > "$repo/frontend/src/app/features/projects/probe.ts"
head="$(commit_all "$repo" unrelated-runtime)"
output="$(route_repo "$repo" "$base" "$head" pull_request main topic/project)"
assert_routes "$output" "unrelated runtime" functional=true aq_browser=false
output="$(route_repo "$repo" "$base" "$head" pull_request integration/aq-forms-expansion topic/project)"
assert_routes "$output" "AQ integration target" functional=true aq_browser=true
output="$(route_repo "$repo" "$base" "$head" pull_request main integration/aq-forms-expansion)"
assert_routes "$output" "AQ integration source" functional=true aq_browser=true
output="$(route_repo "$repo" "$base" "$head" merge_group refs/heads/integration/aq-forms-expansion refs/heads/gh-readonly-queue/test)"
assert_routes "$output" "AQ integration merge group" functional=true aq_browser=true
printf 'Changed\n' > "$repo/docs/plan.md"
docs_head="$(commit_all "$repo" docs-only)"
output="$(route_repo "$repo" "$head" "$docs_head" pull_request integration/aq-forms-expansion topic/docs)"
assert_documentation_only "$output" "AQ integration documentation only"

# A rename out of an AQ owner must still select the suite (both endpoints).
repo="$tmp_root/aq-browser-rename"
init_repo "$repo"
mkdir -p "$repo/tests/aq-acceptance" "$repo/docs"
printf 'Probe\n' > "$repo/tests/aq-acceptance/probe.txt"
base="$(commit_all "$repo" base)"
git -C "$repo" mv tests/aq-acceptance/probe.txt docs/probe.txt
head="$(commit_all "$repo" rename)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_routes "$output" "AQ browser rename out" functional=true aq_browser=true

# A change to the shared Functional build packager must retain both browser routes.
repo="$tmp_root/functional-dotnet-build-scope"
init_repo "$repo"
mkdir -p "$repo/scripts/ci"
printf 'Original\n' > "$repo/scripts/ci/package-functional-dotnet-build.sh"
base="$(commit_all "$repo" base)"
printf 'Changed\n' > "$repo/scripts/ci/package-functional-dotnet-build.sh"
head="$(commit_all "$repo" packager)"
output="$(route_repo "$repo" "$base" "$head" merge_group)"
assert_routes "$output" "Functional build packager queue scope" \
  backend=true frontend_build=true functional=true aq_browser_required=true shared_registration_browser=true \
  'aq_pr_profiles=["basic","cross-tenant","workspace-survey"]'
output="$(route_repo "$repo" "$base" "$head" pull_request main topic/packager)"
assert_routes "$output" "Functional build packager PR scope" \
  backend=true frontend_build=true functional=true aq_browser_required=false 'aq_pr_profiles=[]'

# Shared registration selection must include both integration directions and direct owners.
repo="$tmp_root/shared-registration-scope"
init_repo "$repo" Auth
mkdir -p "$repo/frontend/src/app/features/projects" "$repo/src/Coglatas.Web/Controllers" "$repo/docs"
printf 'Original\n' > "$repo/frontend/src/app/features/projects/probe.ts"
printf 'Original\n' > "$repo/src/Coglatas.Web/Controllers/SharedRegistrationController.cs"
printf 'Original\n' > "$repo/docs/plan.md"
base="$(commit_all "$repo" base)"
printf 'Changed\n' > "$repo/frontend/src/app/features/projects/probe.ts"
head="$(commit_all "$repo" unrelated-runtime)"
output="$(route_repo "$repo" "$base" "$head" pull_request main topic/project)"
assert_routes "$output" "shared unrelated runtime" functional=true shared_registration_browser=false
output="$(route_repo "$repo" "$base" "$head" pull_request integration/member-onboarding topic/project)"
assert_routes "$output" "shared integration target" functional=true shared_registration_browser=true
output="$(route_repo "$repo" "$base" "$head" pull_request main integration/member-onboarding)"
assert_routes "$output" "shared integration source" functional=true shared_registration_browser=true
output="$(route_repo "$repo" "$base" "$head" merge_group refs/heads/integration/member-onboarding refs/heads/gh-readonly-queue/test)"
assert_routes "$output" "shared integration merge group" functional=true shared_registration_browser=true
printf 'Changed\n' > "$repo/src/Coglatas.Web/Controllers/SharedRegistrationController.cs"
owner_head="$(commit_all "$repo" owner)"
output="$(route_repo "$repo" "$head" "$owner_head" pull_request main topic/registration)"
assert_routes "$output" "shared direct controller owner" functional=true shared_registration_browser=true
printf 'Changed\n' > "$repo/docs/plan.md"
docs_head="$(commit_all "$repo" docs-only)"
output="$(route_repo "$repo" "$owner_head" "$docs_head" pull_request integration/member-onboarding topic/docs)"
assert_documentation_only "$output" "shared integration documentation only"

echo "route-main-ci-changes regression tests passed ($(wc -l < "$tmp_root/router-invocations.txt") route invocations)"

# Domain selection: precise PR feature changes only; mixed/unknown/queue stay full.
repo="$tmp_root/functional-domains"
init_repo "$repo" Files Messaging Projects
mkdir -p "$repo/frontend/src/app/features/"{files,messaging,projects}
base="$(commit_all "$repo" base)"
echo change > "$repo/frontend/src/app/features/files/feature.ts"
files_head="$(commit_all "$repo" files)"
output="$(route_repo "$repo" "$base" "$files_head")"
assert_eq '["core","files","authz-negative"]' "$(value_of "$output" functional_domains)" "files functional matrix"
echo change > "$repo/frontend/src/app/features/messaging/feature.ts"
mixed_head="$(commit_all "$repo" messaging)"
output="$(route_repo "$repo" "$files_head" "$mixed_head")"
assert_eq '["core","collaboration","authz-negative"]' "$(value_of "$output" functional_domains)" "messaging functional matrix"
output="$(route_repo "$repo" "$base" "$mixed_head")"
assert_eq '["core","files","collaboration","authz-negative"]' "$(value_of "$output" functional_domains)" "mixed functional matrix"
output="$(route_repo "$repo" "$base" "$files_head" merge_group)"
assert_eq '["core","files","collaboration","authz-negative"]' "$(value_of "$output" functional_domains)" "queue all functional domains"
echo change > "$repo/unknown.txt"
unknown_head="$(commit_all "$repo" unknown)"
output="$(route_repo "$repo" "$base" "$unknown_head")"
assert_eq '["core","files","collaboration","authz-negative"]' "$(value_of "$output" functional_domains)" "unknown path fallback"
output="$(route_repo "$repo" 0000000000000000000000000000000000000000 "$files_head")"
assert_eq '["core","files","collaboration","authz-negative"]' "$(value_of "$output" functional_domains)" "missing base fallback"

# Direct AQ UI-only changes use the smallest safe profile set.
repo="$tmp_root/aq-profile-selection"
init_repo "$repo" Aq
mkdir -p "$repo/frontend/src/app/features/aq"
base="$(commit_all "$repo" base)"
echo change > "$repo/frontend/src/app/features/aq/aq-event-overview.css"
event_head="$(commit_all "$repo" event)"
output="$(route_repo "$repo" "$base" "$event_head")"
assert_eq '["basic"]' "$(value_of "$output" aq_pr_profiles)" "event CSS profile"
echo change > "$repo/frontend/src/app/features/aq/aq-workspace-draft-editor.html"
workspace_head="$(commit_all "$repo" workspace)"
output="$(route_repo "$repo" "$event_head" "$workspace_head")"
assert_eq '["basic","workspace-survey"]' "$(value_of "$output" aq_pr_profiles)" "workspace layout profiles"
output="$(route_repo "$repo" "$base" "$workspace_head")"
assert_eq '["basic","cross-tenant","workspace-survey"]' "$(value_of "$output" aq_pr_profiles)" "mixed AQ full profiles"
output="$(route_repo "$repo" "$base" "$workspace_head" merge_group)"
assert_eq '["basic","cross-tenant","workspace-survey"]' "$(value_of "$output" aq_pr_profiles)" "queue full profiles"
echo change > "$repo/frontend/src/app/features/aq/aq-api.ts"
api_head="$(commit_all "$repo" api)"
output="$(route_repo "$repo" "$workspace_head" "$api_head")"
assert_eq '["basic","cross-tenant","workspace-survey"]' "$(value_of "$output" aq_pr_profiles)" "AQ API all profiles"

repo="$tmp_root/contract-review"
init_repo "$repo" OpenApi
base="$(commit_all "$repo" base)"
for input in scripts/contracts/review.mjs src/Coglatas.Domain/Enums/WorkspaceRole.cs \
  scripts/ci/generate-security-openapi-from-prebuilt.sh scripts/ci/verify-openapi.py \
  Directory.Packages.props docs/decisions/contract-engineering.md; do
  mkdir -p "$repo/$(dirname "$input")"
  echo change > "$repo/$input"
  head="$(commit_all "$repo" contract)"
  output="$(route_repo "$repo" "$base" "$head")"
  assert_routes "$output" "$input" avmig_contract=true security=true
  base="$head"
done
