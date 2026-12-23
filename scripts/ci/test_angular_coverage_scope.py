from pathlib import Path
import tempfile
import unittest

from verify_angular_coverage_scope import ANGULAR_TEST_DATA, inventory


def record(source, rows="DA:1,2"):
    return f"SF:{source}\n{rows}\nLF:1\nLH:1\nend_of_record\n"


class AngularCoverageScopeTests(unittest.TestCase):
    def test_native_fixture_and_mock_do_not_enter_product_counts(self):
        product = "frontend/src/app/app.ts"
        mock = "frontend/src/app/app.mock.ts"
        sources = {product, mock} | ANGULAR_TEST_DATA
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "lcov.info"
            report.write_text("".join(record(path) for path in sources), encoding="utf-8")
            result = inventory(report, sources)
            self.assertEqual(result["product"], {"files": 1, "lineRecords": 1, "visitedLineRecords": 1})
            self.assertEqual(result["nonProduct"]["files"], 3)

    def test_rejects_untracked_sources_and_duplicate_native_points(self):
        product = "frontend/src/app/app.ts"
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / "lcov.info"
            report.write_text(record(product), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unexpected Angular"):
                inventory(report, set())
            report.write_text(record(product, "DA:1,2\nDA:1,3"), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicate native line"):
                inventory(report, {product})


if __name__ == "__main__":
    unittest.main()
