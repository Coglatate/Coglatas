"""Exercise the workflow's staging commands against isolated Git histories."""
import json
import os
import shutil
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/npm-security-audit.yml'
STAGE = 'Stage immutable policy and manifest-only candidate inputs'
POLICY = ('verify-npm-lockfile.mjs', 'check-npm-audit-baseline.mjs',
          'check-npm-audit-baseline.node-test.mjs', 'npm-audit-baseline.json', 'npm-ci-retry.sh')


def steps():
    raw = subprocess.check_output(['ruby', '-rjson', '-rpsych', '-e',
                                   'puts JSON.generate(Psych.safe_load_file(ARGV[0], aliases: false))',
                                   str(WORKFLOW)])
    return json.loads(raw)['jobs']


class AuditPolicyTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root / 'candidate'
        self.repo.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'Test')
        self.policy = self.repo / 'scripts/ci'
        self.policy.mkdir(parents=True)
        for name in POLICY:
            (self.policy / name).write_bytes((ROOT / 'scripts/ci' / name).read_bytes())
        (self.repo / '.npmrc').write_text('strict-allow-scripts=true\n')
        (self.repo / 'package.json').write_text('{}')
        (self.repo / 'package-lock.json').write_text(json.dumps({
            'lockfileVersion': 3, 'packages': {'node_modules/keyv': {'version': '6.0.0'}}}))
        self.base = self.commit('reviewed policy')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, text=True).strip()

    def commit(self, name):
        self.git('add', '.')
        self.git('commit', '-qm', name)
        return self.git('rev-parse', 'HEAD')

    def run_stage(self):
        jobs = steps()
        commands = [next(step['run'] for step in jobs[job]['steps'] if step['name'] == STAGE)
                    for job in ('audit', 'install-policy')]
        self.assertEqual(commands[0], commands[1])
        return subprocess.run(['bash', '-ec', commands[0]], cwd=self.root, text=True, capture_output=True,
                              env={**os.environ, 'POLICY_SHA': self.base, 'INPUT_SHA': self.git('rev-parse', 'HEAD'),
                                   'GITHUB_ENV': str(self.root / 'env'), 'RUNNER_TEMP': str(self.root)})

    def test_unreviewed_policy_tests_and_workflow_cannot_change_the_trusted_decision(self):
        for name in POLICY:
            (self.policy / name).write_text('/* altered */')
        (self.repo / '.npmrc').write_text('strict-allow-scripts=false\n')
        workflow = self.repo / '.github/workflows/npm-security-audit.yml'
        workflow.parent.mkdir(parents=True)
        workflow.write_text('changed definition')
        self.commit('candidate')
        result = self.run_stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        trusted = Path((self.root / 'env').read_text().strip().split('=', 1)[1])
        for name in POLICY:
            self.assertEqual((trusted / name).read_bytes(), (ROOT / 'scripts/ci' / name).read_bytes())
        inputs = self.root / 'npm-inputs'
        self.assertFalse((inputs / '.github').exists())
        self.assertFalse((inputs / 'scripts').exists())
        self.assertEqual((inputs / '.npmrc').read_text(), 'strict-allow-scripts=true\n')
        check = subprocess.run(['node', str(trusted / POLICY[0]), str(inputs)], text=True, capture_output=True)
        self.assertNotEqual(check.returncode, 0)
        self.assertIn('known compromised package', check.stderr)

    def test_unreviewed_lifecycle_approval_and_lockfile_removal_fail_closed(self):
        (self.repo / 'package.json').write_text('{"allowScripts":{"example@1.0.0":true}}')
        self.commit('changed lifecycle')
        self.assertIn('independent policy review', self.run_stage().stderr)
        shutil.rmtree(self.root / "npm-inputs")
        (self.repo / 'package-lock.json').unlink()
        self.commit('missing lockfile')
        self.assertIn('reviewed lockfile is missing', self.run_stage().stderr)

    def test_candidate_tests_are_isolated_from_both_policy_jobs(self):
        jobs = steps()
        for name in ('audit', 'install-policy'):
            script = '\n'.join(step.get('run', '') for step in jobs[name]['steps'])
            self.assertNotIn('node --test scripts/', script)
            self.assertNotIn('bash scripts/ci/', script)
        self.assertEqual(jobs['install-policy']['needs'], 'audit')
        self.assertNotIn('needs', jobs['candidate-tests'])


if __name__ == '__main__':
    unittest.main()
