"""Exercise the installer service function without root, registration or a real systemd."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = (ROOT / 'scripts/ci/install-self-hosted-runner-pool.sh').read_text()
UNIT = 'actions.runner.Example-Project.fixture-2.service'


class ServiceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.runner = self.root / 'runner'
        self.units = self.root / 'systemd'
        self.units.mkdir()
        self.trusted = self.root / 'trusted'
        self.bin = self.trusted / 'bin'
        self.bin.mkdir(parents=True)
        self.runner.mkdir()
        pinned = os.environ.get('RUNNER_VERIFIED_BIN')
        if pinned:
            for name in ('systemd.svc.sh.template', 'runsvc.sh', 'actions.runner.service.template'):
                shutil.copyfile(Path(pinned) / name, self.bin / name)
        else:
            (self.bin / 'systemd.svc.sh.template').write_text('# {{SvcNameVar}} {{SvcDescription}}\nexit 97\n')
            (self.bin / 'runsvc.sh').write_text('exit 98\n')
            (self.bin / 'actions.runner.service.template').write_text(
                '[Service]\nUser={{User}}\nWorkingDirectory={{RunnerRoot}}\nExecStart={{RunnerRoot}}/runsvc.sh\n')
        shutil.copytree(self.bin, self.runner / 'bin')
        template = (self.bin / 'systemd.svc.sh.template').read_text()
        (self.runner / 'svc.sh').write_text(
            template.replace('{{SvcNameVar}}', UNIT).replace(
                '{{SvcDescription}}', 'GitHub Actions Runner (Example-Project.fixture-2)'))
        self.calls = self.root / 'calls'

    def invoke(self, succeeds=True):
        function = SCRIPT[SCRIPT.index('install_runner_unit() {'):SCRIPT.index('last_index=')]
        program = '''
set -Eeuo pipefail
trusted_dir="$1/trusted"
repo_url=https://github.com/Example/Project
runuser() { [[ "$1 $2 $3" == "-u fixture2 --" ]]; shift 3; "$@"; }
systemctl() { echo "$*" >> "$CALLS"; }
''' + function.replace('/etc/systemd/system/', str(self.units) + '/') + '''
install_runner_unit fixture-2 fixture2 "$1/runner"
'''
        result = subprocess.run(['bash', '-c', program, 'test', str(self.root)],
                                env={**os.environ, 'CALLS': str(self.calls)}, capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, succeeds, result.stderr)

    def test_first_install_and_rerun_use_only_the_expected_unprivileged_unit(self):
        self.invoke()
        self.invoke()
        self.assertEqual((self.runner / '.service').read_text(), UNIT + '\n')
        unit = (self.units / UNIT).read_text()
        self.assertIn('User=fixture2\n', unit)
        self.assertIn(f'ExecStart={self.runner}/runsvc.sh\n', unit)
        self.assertEqual(self.calls.read_text().splitlines(), [
            'daemon-reload', f'enable -- {UNIT}', f'start -- {UNIT}', f'status --no-pager -- {UNIT}'] * 2)
        self.assertNotIn('./svc.sh install', SCRIPT)

    def test_modified_launcher_and_helper_are_rejected_before_service_control(self):
        self.invoke()
        self.calls.unlink()
        for path in ('bin/runsvc.sh', 'runsvc.sh', 'svc.sh'):
            with self.subTest(path=path):
                file = self.runner / path
                original = file.read_bytes()
                file.write_bytes(b'changed')
                self.invoke(False)
                self.assertFalse(self.calls.exists())
                file.write_bytes(original)

    def test_unexpected_unit_and_symlink_are_rejected(self):
        marker = self.runner / '.service'
        marker.write_text('actions.runner.Example-Project.other.service\n')
        self.invoke(False)
        marker.unlink()
        marker.symlink_to(self.runner / 'svc.sh')
        self.invoke(False)
        marker.unlink()
        (self.units / UNIT).write_text('[Service]\nUser=root\n')
        self.invoke(False)
        self.assertFalse(self.calls.exists())


if __name__ == '__main__':
    unittest.main()
