#!/usr/bin/env ruby
# frozen_string_literal: true

require_relative 'test-workflow-trust-boundaries-all'
require_relative 'check-workflow-trust-boundaries-upper-bound'

class WorkflowTrustBoundaryTests
  # Reuse the full GOV-04 fixture suite with the self-contained v2 trust registry.
  def validate(*fixtures, allowlist: [], transform: nil)
    Dir.mktmpdir('gov-04-fixture') do |dir|
      root = Pathname.new(dir).join('checkout [with spaces]')
      FileUtils.mkdir_p(root.join('.github/workflows'))
      FileUtils.mkdir_p(root.join('governance'))
      root.join('governance/policy.json').write(JSON.pretty_generate(policy(allowlist)) + "\n")
      registry = {
        'schema_version' => 2,
        'source_controls' => [CONTROL_PERMISSION, CONTROL_TRUST, CONTROL_RUNNER],
        'constraints' => {
          'persist_credentials' => false,
          'pull_request_target' => 'forbidden',
          'untrusted_pr_self_hosted' => 'forbidden',
          'persistent_privileged_self_hosted' => 'forbidden'
        },
        'runner_routing' => runner_routing_policy,
        'write_permissions' => allowlist
      }
      root.join(TRUST_REGISTRY_PATH).write(JSON.pretty_generate(registry) + "\n")
      fixtures.each do |fixture|
        text = FIXTURE_DIR.join(fixture).read(encoding: 'UTF-8')
        text = transform.call(text) if transform
        # Build the intentionally unsafe expression only inside the temporary fixture.
        text = text.gsub('UNTRUSTED_EVENT_EXPRESSION', '$' + '{{ github.event.issue.title }}')
        text = text.gsub('UNTRUSTED_INPUT_EXPRESSION', '$' + '{{ inputs.mode }}')
        root.join('.github/workflows', fixture).write(text)
      end
      return WorkflowTrustValidator.new(root).validate
    end
  end

  def test_symlinked_trust_registry_outside_checkout_is_refused
    Dir.mktmpdir('gov-04-outside') do |dir|
      parent = Pathname.new(dir)
      root = parent.join('checkout [with spaces]')
      FileUtils.mkdir_p(root.join('governance'))
      external = parent.join('external-registry.json')
      external.write('{}')
      File.symlink(external, root.join(TRUST_REGISTRY_PATH))
      findings = WorkflowTrustValidator.new(root).validate
      assert findings.any? { |finding| finding.control_id == CONTROL_TRUST &&
                            finding.message.include?('resolves outside the repository') }
    end
  end

  def test_allowlisted_write_permission_may_be_removed
    allow = [{
      'workflow' => '.github/workflows/valid-retired-write-lane.yml',
      'permissions' => ['statuses:write'],
      'events' => ['workflow_run', 'workflow_dispatch'],
      'jobs' => ['evaluate'],
      'reason' => 'compatibility entry retained while the privileged status publisher is retired'
    }]

    assert_empty validate('valid-retired-write-lane.yml', allowlist: allow)
  end
  def test_diagnostic_allowlist_is_limited_to_exact_workflow_job_scope_and_event
    allow = [{
      'workflow' => '.github/workflows/review-canary-permission-diagnostic.yml',
      'permissions' => ['issues:write'], 'events' => ['workflow_dispatch'], 'jobs' => ['diagnostic'],
      'reason' => 'exercise bounded read-only permission diagnostic'
    }]
    assert_empty validate('review-canary-permission-diagnostic.yml', allowlist: allow)
    wrong_job = Marshal.load(Marshal.dump(allow)); wrong_job[0]['jobs'] = ['other']
    assert_includes messages(validate('review-canary-permission-diagnostic.yml', allowlist: wrong_job)), 'not allowlisted'
    wrong_scope = Marshal.load(Marshal.dump(allow)); wrong_scope[0]['permissions'] = ['contents:write']
    assert_includes messages(validate('review-canary-permission-diagnostic.yml', allowlist: wrong_scope)), 'unallowlisted write permissions'
    wrong_event = Marshal.load(Marshal.dump(allow)); wrong_event[0]['events'] = ['push']
    assert_includes messages(validate('review-canary-permission-diagnostic.yml', allowlist: wrong_event)), 'workflow_dispatch'
    wrong_workflow = Marshal.load(Marshal.dump(allow)); wrong_workflow[0]['workflow'] = '.github/workflows/other.yml'
    assert_includes messages(validate('review-canary-permission-diagnostic.yml', allowlist: wrong_workflow)), 'not allowlisted'
  end

  def test_issue_type_writer_is_limited_to_exact_job_scope_and_event_types
    allow = [{
      'workflow' => '.github/workflows/issue-type-event.yml',
      'permissions' => ['issues:write'], 'events' => ['issues'], 'jobs' => ['apply'],
      'reason' => 'exercise the native issue type writer trust boundary'
    }]
    assert_empty validate('issue-type-event.yml', allowlist: allow)
    wrong_job = Marshal.load(Marshal.dump(allow)); wrong_job[0]['jobs'] = ['other']
    assert_includes messages(validate('issue-type-event.yml', allowlist: wrong_job)), 'not allowlisted'
    wrong_scope = Marshal.load(Marshal.dump(allow)); wrong_scope[0]['permissions'] = ['contents:write']
    assert_includes messages(validate('issue-type-event.yml', allowlist: wrong_scope)), 'unallowlisted write permissions'
    wrong_event = Marshal.load(Marshal.dump(allow)); wrong_event[0]['events'] = ['push']
    assert_includes messages(validate('issue-type-event.yml', allowlist: wrong_event)), 'issues'
    extra_type = ->(text) { text.sub('[typed, untyped]', '[typed, untyped, opened]') }
    assert_includes messages(validate('issue-type-event.yml', allowlist: allow, transform: extra_type)), 'only typed and untyped'
    all_types = ->(text) { text.sub('    types: [typed, untyped]', '    {}') }
    assert_includes messages(validate('issue-type-event.yml', allowlist: allow, transform: all_types)), 'only typed and untyped'
  end
end
