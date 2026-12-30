"""Exercise real Git merge attribution with synthetic native reports."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from product_coverage import changes, compare_baseline, compare_import, digest, evaluate, git, read_json, revision_identity


class ProductCoverage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        space = tempfile.TemporaryDirectory()
        cls.addClassCleanup(space.cleanup)
        root = cls.root = Path(space.name)
        cls.web = "frontend/src/app.ts"
        cls.cs = "src/App/Logic.cs"

        def run(*args):
            return git(root, *args)

        def commit(message):
            run("add", ".")
            run("commit", "-qm", message)
            return run("rev-parse", "HEAD")

        run("init", "-q", "-b", "main")
        run("config", "user.name", "Coverage control")
        run("config", "user.email", "test@example.invalid")
        run("config", "commit.gpgsign", "false")
        run("config", "core.autocrlf", "false")
        for name in ("src/App/Old.cs", cls.web, "src/App/Deleted.cs", "frontend/src/x.spec.ts",
                     "scripts/tool.py", "src/App/obj/Generated.cs"):
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((b"old\n" if "Deleted" not in name else b"removed\n") + b"keep1\nkeep2\nkeep3\n")
        cls.base = commit("base")
        run("switch", "-qc", "candidate")
        (root / "src/App/Old.cs").rename(root / cls.cs)
        (root / "src/App/Deleted.cs").unlink()
        for name in (cls.cs, cls.web, "frontend/src/x.spec.ts", "scripts/tool.py", "src/App/obj/Generated.cs"):
            (root / name).write_bytes(b"new\nkeep1\nkeep2\nkeep3\n")
        cls.head = commit("change")
        run("switch", "-q", "main")
        run("merge", "--no-ff", "--no-edit", "-q", cls.head)
        cls.tested = run("rev-parse", "HEAD")
        cls.event = {"pull_request": {"base": {"sha": cls.base}, "head": {"sha": cls.head}}}
        cls.identity = revision_identity(root, "pull_request", cls.event, cls.tested)
        (root / "frontend/coverage/frontend").mkdir(parents=True)

    def setUp(self):
        self.xml = self.root / "verified.opencover.xml"
        self.xml.write_text(f"""<CoverageSession><Modules><Module><ModuleName>App</ModuleName>
        <Files><File uid="1" fullPath="/_/{self.cs}"/></Files>
        <Classes><Class><FullName>Logic</FullName><Methods><Method><Name>Run</Name><FileRef uid="1"/>
        <SequencePoints><SequencePoint sl="1" sc="1" el="1" ec="2" ordinal="1" uspid="1" vc="1"/>
        </SequencePoints><BranchPoints><BranchPoint sl="1" offset="0" offsetend="1" path="1" ordinal="1" vc="0"/>
        </BranchPoints></Method></Methods></Class></Classes></Module></Modules></CoverageSession>""")
        self.trx = self.root / "backend-tests.trx"
        self.trx.write_text('<TestRun><ResultSummary><Counters executed="1"/></ResultSummary></TestRun>')
        self.angular = self.root / "frontend/coverage/frontend/lcov.info"
        self.angular.write_text(f"SF:{self.web}\nDA:1,0\nDA:2,1\nLF:2\nLH:1\nend_of_record\n")
        self.front = dict(identity=self.identity, run="100", attempt="1", tests=1, digest=digest(self.angular))
        self.write_receipts()

    def write_receipts(self):
        self.front["digest"] = digest(self.angular)
        (self.root / "receipt.json").write_text(json.dumps(dict(
            reportSha256=digest(self.xml), sourceSha=self.tested, treeSha=self.identity["tree"],
            sequencePoints=1, visitedSequencePoints=1, productionFiles=1)))
        (self.root / "binary-provenance.json").write_text(json.dumps(dict(
            sourceSha=self.tested, runId="100", attempt="1", productionBinariesUnchanged=True,
            trxSha256=digest(self.trx))))

    def report(self):
        return evaluate(self.root, self.identity, "100", "1", self.front, self.root)

    def test_rename_and_deletion_have_exact_new_side_coordinates(self):
        self.assertEqual(changes(self.root, self.base, self.tested),
                         ({self.cs: {1}, self.web: {1}}, {"renamed": 1, "deleted": 1}))
        report = self.report()
        backend, angular = report["totals"]["dotnet"], report["totals"]["angular"]
        self.assertEqual((backend["coveredChanged"], backend["changedBranchPoints"],
                          backend["hitChangedBranchPoints"]), (1, 1, 0))
        self.assertEqual((angular["measured"], angular["coveredChanged"]), (1, 0))
        self.assertEqual(report["mode"], "REPORT_ONLY")

    def test_base_movement_head_reuse_and_wrong_group_fail(self):
        bad = copy.deepcopy(self.event)
        bad["pull_request"]["base"]["sha"] = self.head
        for event, payload, tested in [
            ("pull_request", bad, self.tested), ("pull_request", self.event, self.head),
            ("merge_group", {"merge_group": {"base_sha": self.base, "head_sha": self.head}}, self.tested),
            ("workflow_dispatch", {"ref": "candidate"}, self.tested),
        ]:
            with self.assertRaises(ValueError):
                revision_identity(self.root, event, payload, tested)
        group = {"merge_group": {"base_sha": self.base, "head_sha": self.tested}}
        self.assertEqual(revision_identity(self.root, "merge_group", group, self.tested)["base"], self.base)

    def test_matched_base_drift_and_ratio_are_reported_separately(self):
        candidate = self.report()
        base = {**candidate, "tested": self.base, "head": self.base, "event": "workflow_dispatch",
                "tree": git(self.root, "rev-parse", self.base + "^{tree}"),
                "totals": {"dotnet": {"lines": 1, "covered": 1}, "angular": {"lines": 3, "covered": 2}}}
        delta = compare_baseline(self.root, base, candidate)
        self.assertTrue(delta["angular"]["lowerRatio"])
        self.assertEqual(delta["angular"]["denominator"], "REVIEW_REQUIRED")
        self.assertFalse(delta["dotnet"]["lowerRatio"])
        with self.assertRaises(ValueError):
            compare_baseline(self.root, {**base, "tested": self.head}, candidate)

    def test_counts_project_to_states_and_receipt_inventory_cannot_drift(self):
        points = {("SequencePoint", "App", "Logic", "Run", self.cs, 1): 20,
                  ("BranchPoint", "App", "Logic", "Run", self.cs, 1): 15}
        with patch("product_coverage.dotnet.native_production_points", return_value=points):
            totals = self.report()["totals"]["dotnet"]
            self.assertEqual((totals["covered"], totals["hitBranchPoints"]), (1, 1))
        path = self.root / "receipt.json"
        path.write_text(json.dumps({**read_json(path), "sequencePoints": 2}))
        with self.assertRaisesRegex(ValueError, "inventory"):
            self.report()

    def test_zero_and_wrong_provenance(self):
        for fields in (dict(tests=0), dict(tests=True), dict(run="9"), dict(attempt="3"),
                       dict(digest="bad"), dict(identity={**self.identity, "tested": self.head})):
            with self.assertRaises(ValueError):
                evaluate(self.root, self.identity, "100", "1", {**self.front, **fields}, self.root)
        self.trx.write_text('<TestRun><ResultSummary><Counters executed="0"/></ResultSummary></TestRun>')
        self.write_receipts()
        with self.assertRaises(ValueError):
            self.report()

    def test_unavailable_corrupt_or_conflicting_reports(self):
        original = self.angular.read_text()
        for text in ("", original.replace("LF:2", "LF:1"), original + original,
                     original.replace("DA:2", "DA:20"), original.replace(self.web, "scripts/tool.py")):
            self.angular.write_text(text)
            self.write_receipts()
            with self.assertRaises(ValueError):
                self.report()
        self.angular.unlink()
        with self.assertRaises(FileNotFoundError):
            self.report()
        self.xml.write_text('{"count":1,"count":2}')
        with self.assertRaises(ValueError):
            read_json(self.xml)

    def test_synthetic_import_rejects_equal_percent_wrong_lines_missing_or_extra_files(self):
        report = self.report()
        main = revision_identity(self.root, "workflow_dispatch", {"ref": "main"}, self.tested)
        observed = dict(ref="refs/heads/main", scope="product", complete=True, status="SUCCESS",
                        project="fixture", analysis="a", tree=main["tree"], tested=self.tested,
                        reports=report["reports"], files=[
                            dict(path=self.cs, lines=[[1, 2]]), dict(path=self.web, lines=[[1, 0], [2, 7]])])
        with self.assertRaises(ValueError):
            compare_import(report, observed, "fixture", "a")
        report.update(main)
        self.assertEqual(compare_import(report, observed, "fixture", "a"), "MATCHED_LINE_STATES_ONLY")
        files = observed["files"]
        for delta in (dict(analysis="b"), dict(tested=self.head), dict(scope="operational"), dict(complete=False),
                      dict(files=[]), dict(files=files[:1]), dict(files=files + files),
                      dict(files=[files[0], dict(path=self.web, lines=[[1, 7], [2, 0]])]),
                      dict(files=[files[0], dict(path=self.web, lines=[[2, 7]])])):
            with self.assertRaises(ValueError):
                compare_import(report, {**observed, **delta}, "fixture", "a")


if __name__ == "__main__":
    unittest.main()
