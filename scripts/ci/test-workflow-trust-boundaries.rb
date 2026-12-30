#!/usr/bin/env ruby
# frozen_string_literal: true

require 'fileutils'
require 'json'
require 'minitest/autorun'
require 'pathname'
require 'tmpdir'

require_relative 'check-workflow-trust-boundaries'

FIXTURE_DIR = Pathname.new(__dir__).join('fixtures/workflow-trust-boundaries')

class WorkflowTrustBoundaryTests < Minitest::Test
  def policy(allowlist = [])
    {
      'controls' => [
        {
          'id' => CONTROL_PERMISSION,
          'expected' => {
            'persist_credentials' => false,
            'write_permissions_allowlist' => allowlist.map { |entry| { 'workflow' => entry['workflow'], 'permissions' => entry['permissions'] } }
          }
        },
        {
          'id' => CONTROL_TRUST,
          'expected' => {
            'pull_request_target' => 'forbidden'
          }
        },
        {
          'id' => CONTROL_RUNNER,
          'expected' => {
            'untrusted_pr' => 'forbidden',
            'persistent_privileged' => 'forbidden'
          }
        }
      ]
    }
  end

  def runner_routing_policy
    {
      'github_hosted_labels' => ['ubuntu-latest', 'macos-latest'],
      'github_hosted_groups' => [],
      'approved_dynamic_expressions' => [
        "${{ (matrix.language == 'swift' && 'macos-latest') || 'ubuntu-latest' }}"
      ]
    }
  end

  def validate(*fixtures, allowlist: [])
    Dir.mktmpdir('gov-04-fixture') do |dir|
      root = Pathname.new(dir)
      FileUtils.mkdir_p(root.join('.github/workflows'))
      FileUtils.mkdir_p(root.join('governance'))
      root.join('governance/policy.json').write(JSON.pretty_generate(policy(allowlist)) + "\n")
      registry = {
        'schema_version' => 1,
        'source_controls' => [CONTROL_PERMISSION, CONTROL_TRUST, CONTROL_RUNNER],
        'runner_routing' => runner_routing_policy,
        'write_permissions' => allowlist
      }
      root.join(TRUST_REGISTRY_PATH).write(JSON.pretty_generate(registry) + "\n")
      fixtures.each do |fixture|
        text = FIXTURE_DIR.join(fixture).read(encoding: 'UTF-8')
        # Build the intentionally unsafe expression only inside the temporary fixture.
        text = text.gsub('UNTRUSTED_EVENT_EXPRESSION', '$' + '{{ github.event.issue.title }}')
        text = text.gsub('UNTRUSTED_INPUT_EXPRESSION', '$' + '{{ inputs.mode }}')
        root.join('.github/workflows', fixture).write(text)
      end
      return WorkflowTrustValidator.new(root).validate
    end
  end

  def messages(findings)
    findings.map(&:to_s).join("\n")
  end

  def test_valid_untrusted_fixture_passes
    assert_empty validate('valid-untrusted.yml')
  end

  def test_retired_codeql_pull_request_write_is_rejected_even_with_legacy_allowlist
    allow = [{
      'workflow' => '.github/workflows/codeql.yml',
      'permissions' => ['security-events:write'],
      'events' => ['pull_request', 'push', 'schedule'],
      'jobs' => ['analyze'],
      'reason' => 'publish CodeQL findings on pull requests and trusted scans'
    }]
    result = validate('codeql.yml', allowlist: allow)
    assert_includes messages(result), 'must not receive write permissions'
    assert_includes messages(result), CONTROL_TRUST
  end

  def test_write_all_fails
    result = validate('invalid-write-all.yml')
    assert_includes messages(result), 'write-all is forbidden'
    assert_includes messages(result), CONTROL_PERMISSION
  end

  def test_issue_event_write_requires_explicit_allowlist_and_safe_data_boundary
    allow = [{
      'workflow' => '.github/workflows/valid-issue-write.yml',
      'permissions' => ['issues:write'], 'events' => ['issues'], 'jobs' => ['apply'],
      'reason' => 'exercise issue event trust boundary'
    }]
    assert_empty validate('valid-issue-write.yml', allowlist: allow)
    assert_includes messages(validate('valid-issue-write.yml')), 'not allowlisted'

    allow[0]['workflow'] = '.github/workflows/invalid-issue-write.yml'
    result = messages(validate('invalid-issue-write.yml', allowlist: allow))
    assert_includes result, 'interpolates contributor-controlled event data'
    assert_includes result, 'must check out only the event repository default-branch SHA'
  end

  def test_issue_event_secret_only_job_is_rejected
    result = messages(validate('invalid-issue-secret.yml'))
    assert_includes result, 'must not reference repository/environment secrets'
    assert_includes result, 'must not bind a protected environment'
    assert_includes result, CONTROL_TRUST
  end

  def test_only_the_bounded_scheduled_reconciliation_may_write
    allow = [{
      'workflow' => '.github/workflows/review-attention-reconciliation.yml',
      'permissions' => ['issues:write'], 'events' => ['schedule', 'workflow_dispatch'], 'jobs' => ['apply'],
      'reason' => 'exercise bounded scheduled reconciliation boundary'
    }]
    assert_empty validate('review-attention-reconciliation.yml', allowlist: allow)
    allow[0]['workflow'] = '.github/workflows/invalid-scheduled-write.yml'
    result = messages(validate('invalid-scheduled-write.yml', allowlist: allow))
    assert_includes result, 'outside the bounded reconciliation exception'
    assert_includes result, CONTROL_TRUST
    allow[0]['workflow'] = '.github/workflows/invalid-scheduled-unsafe.yml'
    result = messages(validate('invalid-scheduled-unsafe.yml', allowlist: allow))
    assert_includes result, 'interpolates event or dispatch input into shell'
  end

  def test_ordinary_pr_writer_requires_exact_schedule_guard_and_permissions
    name = 'ordinary-pr-labels.yml'
    source = ROOT.join('.github/workflows', name).read(encoding: 'UTF-8')
    validator = WorkflowTrustValidator.new(ROOT)
    admitted = lambda do |workflow|
      doc = WorkflowYamlParser.parse_text(workflow, name)
      validator.send(:ordinary_pr_scheduled_write?, doc, doc['jobs']['apply'])
    end
    assert admitted.call(source)

    initial = ROOT.join('.github/workflows/initial-pr-triage-canary.yml')
    ordinary_apply = WorkflowYamlParser.parse_text(source, name)['jobs']['apply']
    initial_apply = WorkflowYamlParser.parse_text(initial.read(encoding: 'UTF-8'), initial.to_s)['jobs']['apply']
    assert_equal ordinary_apply['concurrency'].to_data, initial_apply['concurrency'].to_data

    [
      ["github.ref == 'refs/heads/main' &&", "github.ref != 'refs/heads/main' &&"],
      ['cancel-in-progress: false', 'cancel-in-progress: true'],
      ['group: coglatas-main-pr-label-apply', 'group: unrelated-writer'],
      ['pull-requests: write', 'issues: write'],
      ['pull-requests: read', 'pull-requests: write'],
      ['ref: ${{ github.sha }}', 'ref: ${{ inputs.mode }}'],
      ['ordinary_pr_labels.py', 'different-writer.py'],
      ['dry-run --dispatched-canary-preflight', 'dry-run'],
      ['ORDINARY_CANARY_PREFLIGHT: ${{ needs.observe.outputs.canary-prestate }}',
       'ORDINARY_CANARY_PREFLIGHT: ${{ inputs.mode }}'],
      ["format(' [{0}]', needs.observe.outputs.canary-config-sha256)", "format(' [{0}]', inputs.mode)"]
    ].each do |before, after|
      altered = source.gsub(before, after)
      refute_equal source, altered
      refute admitted.call(altered)
    end
  end

  def test_issue_event_reusable_workflow_cannot_inherit_secrets
    result = messages(validate('invalid-issue-inherit.yml'))
    assert_includes result, 'must not pass secrets'
    assert_includes result, CONTROL_TRUST
  end

  def test_pull_request_target_fails
    result = validate('invalid-pr-target-head.yml')
    assert_includes messages(result), 'pull_request_target is forbidden'
    assert_includes messages(result), CONTROL_TRUST
  end

  def test_workflow_run_head_checkout_fails
    allow = [{
      'workflow' => '.github/workflows/invalid-workflow-run-head.yml',
      'permissions' => ['statuses:write'],
      'events' => ['workflow_run'],
      'jobs' => ['evaluate'],
      'reason' => 'negative fixture exercises privileged workflow_run boundary'
    }]
    result = validate('invalid-workflow-run-head.yml', allowlist: allow)
    assert_includes messages(result), 'triggering head'
  end

  def test_self_hosted_untrusted_pr_fails
    result = validate('invalid-pr-self-hosted.yml')
    assert_includes messages(result), 'self-hosted runner'
    assert_includes messages(result), CONTROL_RUNNER
  end

  def test_persisted_checkout_fails
    result = validate('invalid-pr-persist-credentials.yml')
    assert_includes messages(result), 'persist-credentials: false'
  end

  def test_untrusted_secret_fails
    result = validate('invalid-pr-secret.yml')
    assert_includes messages(result), 'references repository/environment secrets'
  end

  def test_untrusted_environment_fails
    result = validate('invalid-pr-environment.yml')
    assert_includes messages(result), 'must not bind a protected environment'
  end

  def test_narrow_allowlisted_trusted_evaluator_passes
    allow = [{
      'workflow' => '.github/workflows/valid-trusted-evaluator.yml',
      'permissions' => ['statuses:write'],
      'events' => ['workflow_run'],
      'jobs' => ['evaluate'],
      'reason' => 'publish the canonical external-review status after API re-resolution'
    }]
    assert_empty validate('valid-trusted-evaluator.yml', allowlist: allow)
  end

  def test_reusable_workflow_inherits_untrusted_boundary
    result = validate('reusable-untrusted-caller.yml', 'reusable-secret-callee.yml')
    text = messages(result)
    assert_includes text, 'reusable-secret-callee.yml'
    assert_includes text, 'references repository/environment secrets'
    assert_includes text, 'must not bind a protected environment'
  end

  def test_nested_reusable_workflow_inherits_untrusted_boundary
    result = validate('nested-reusable-pr.yml', 'nested-reusable-bridge.yml', 'nested-reusable-leaf.yml')
    leaf_findings = result.select { |finding| finding.path == '.github/workflows/nested-reusable-leaf.yml' }
    assert_equal [CONTROL_RUNNER, CONTROL_PERMISSION].sort, leaf_findings.map(&:control_id).sort
    assert_includes messages(leaf_findings), 'persist-credentials: false'
  end

  def test_nested_reusable_workflow_without_untrusted_caller
    assert_empty validate('nested-reusable-bridge.yml', 'nested-reusable-leaf.yml')
  end
end
