"""Exercise the protected dispatcher and real P02 transformation in a disposable repo.

Local SDK and database doubles exercise routing and evidence mechanics only.
No synthetic results are used as packet qualification.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
POLICY = Path('scripts/ci/qodana-packets')
WORKFLOW = Path('.github/workflows/qodana-packet-verification.yml')


class TrustedDispatchTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.temp = Path(temporary.name)
        self.repo = self.temp / 'synthetic'
        self.repo.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'Test')
        self.git('config', 'user.email', 'test@example.invalid')
        objects = subprocess.check_output(
            ['git', 'rev-parse', '--path-format=absolute', '--git-path', 'objects'], cwd=ROOT, text=True)
        (self.repo / '.git/objects/info/alternates').write_text(objects)
        payload = json.loads((ROOT / POLICY / 'payload.json').read_text())
        plan = payload['plan']
        # Use the authentic audited preimage and immutable helper, without a
        # checkout of any production branch or changes to the real Git refs.
        (self.repo / '.git/shallow').write_text(plan['audit_source_sha'] + '\n')
        self.git('checkout', '-q', '--detach', plan['audit_source_sha'])
        shutil.copytree(ROOT / POLICY, self.repo / POLICY, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__'))
        for path in (WORKFLOW, Path('scripts/ci/ci_safe_xml.py'), Path('global.json')):
            shutil.copyfile(ROOT / path, self.repo / path)
        selection = self.repo / POLICY / 'selections/P02.json'
        selection.write_text(json.dumps({'packet': 'P02', 'baseline_sha': plan['audit_source_sha'], 'stage': 'verify'}))
        self.base = self.commit('reviewed fixture')
        packet = next(packet for packet in plan['packets'] if packet['id'] == 'P02')
        target = self.repo / packet['files'][0]['path']
        current = target.read_bytes()
        for operation in packet['files'][0]['operations']:
            before = operation['old'].encode()
            after = operation['new'].replace('Contains<Guid>(', 'Contains(').encode()
            self.assertEqual(current.count(before), operation['count'])
            current = current.replace(before, after)
        target.write_bytes(current)
        self.head = self.commit('canonical P02')
        workflow = json.loads(subprocess.check_output([
            'ruby', '-rpsych', '-rjson', '-e', 'puts JSON.generate(Psych.safe_load_file(ARGV[0], aliases: false))',
            str(ROOT / WORKFLOW)]))
        jobs = workflow['jobs']
        self.assertEqual(jobs['packet-proof']['needs'], 'verifier-tests')
        self.steps = {step['name']: step.get('run', '') for step in jobs['packet-proof']['steps']}
        self.assertNotIn('unittest', '\n'.join(self.steps.values()))
        self.stage = self.steps['Stage the trusted packet policy']
        self.dispatch = self.steps['Run selected packet verification from trusted base revision']

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, text=True).strip()

    def commit(self, message):
        self.git('add', '.')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def execute(self, script):
        return subprocess.run(['bash', '-ec', script], cwd=self.repo, text=True, capture_output=True, timeout=60,
                              env={**os.environ, 'GITHUB_WORKSPACE': str(self.repo), 'RUNNER_TEMP': str(self.temp),
                                   'GITHUB_STEP_SUMMARY': str(self.temp / 'summary'),
                                   'PATH': str(self.temp) + os.pathsep + os.environ['PATH'],
                                   'PACKET_BASE_SHA': self.base, 'PACKET_HEAD_SHA': self.head,
                                   'PACKET_BRANCH': 'qodana/packet-p02-source', 'POSTGRES_TEST_CONNECTION_STRING': 'fixture'})

    def test_current_dispatcher_and_canonical_candidate_preserve_all_inventories(self):
        (self.temp / 'psql').write_text('#!/bin/sh\necho 18.6\n')
        (self.temp / 'dotnet').write_text('''#!/usr/bin/env python3
from pathlib import Path
import sys
import json
if "--version" in sys.argv:
    print(json.loads(Path("global.json").read_text())["sdk"]["version"])
elif "--results-directory" in sys.argv:
    directory = Path(sys.argv[sys.argv.index("--results-directory")+1])
    name = sys.argv[sys.argv.index("--logger")+1].split("=")[1]
    (directory/name).write_text('<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">'
                                '<Results><UnitTestResult testName="PostgreSql.Synthetic" outcome="Passed"/></Results>'
                                '<ResultSummary outcome="Completed"><Counters total="1" executed="1" passed="1"/>'
                                '</ResultSummary></TestRun>')
''')
        for command in ('dotnet', 'psql'):
            (self.temp / command).chmod(0o700)
        for script in (self.stage, self.dispatch):
            result = self.execute(script)
            self.assertEqual(result.returncode, 0, result.stderr)
        proof = json.loads((self.repo / 'artifacts/qodana-packet-proof/proof.json').read_text())
        self.assertEqual(proof['head_sha'], self.head)
        self.assertEqual(proof['baseline_sha'], self.base)
        self.assertEqual(proof['packet'], 'P02')
        self.assertEqual(proof['test_counts'], {'backend': 1, 'focused': 1, 'architecture': 1, 'postgresql': 1})

    def test_candidate_cannot_replace_policy_dispatcher_or_approved_selection(self):
        for path in (WORKFLOW, POLICY / 'selections/P02.json', POLICY / 'dispatch.py',
                     POLICY / 'verify.py', POLICY / 'r2_verify.py', Path('scripts/ci/ci_safe_xml.py'),
                     Path('global.json')):
            with self.subTest(path=path):
                original = (self.repo / path).read_bytes()
                (self.repo / path).write_bytes(b'changed')
                self.head = self.commit('candidate policy mutation')
                self.assertNotEqual(self.execute(self.stage).returncode, 0)
                self.assertFalse((self.temp / 'trusted-qodana-verifier').exists())
                (self.repo / path).write_bytes(original)


if __name__ == '__main__':
    unittest.main()
