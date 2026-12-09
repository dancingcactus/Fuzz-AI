"""The semantic version: one number in VERSION, pyproject and js/version.js, bumped by core/scripts/bump_version.py."""

import importlib.util
import shutil
import tempfile
import unittest
from pathlib import Path

import fuzz

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("bump_version", ROOT / "core" / "scripts" / "bump_version.py")
bv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bv)


class TestVersion(unittest.TestCase):
    def test_the_files_agree_and_are_semver(self):
        seen = bv.found()
        self.assertEqual(len(set(seen.values())), 1, seen)
        bv.parse(seen["VERSION"])
        self.assertEqual(fuzz.__version__, seen["VERSION"])

    def test_bump(self):
        self.assertEqual(bv.bump("0.4.2", "patch"), "0.4.3")
        self.assertEqual(bv.bump("0.4.2", "minor"), "0.5.0")
        self.assertEqual(bv.bump("0.4.2", "major"), "1.0.0")
        for bad in ("1.2", "v1.2.3", "01.2.3", "1.2.3-rc1", ""):
            with self.assertRaises(ValueError):
                bv.parse(bad)

    def test_write_updates_every_copy(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "core").mkdir(); (d / "js").mkdir()
            shutil.copy(ROOT / "VERSION", d / "VERSION")
            shutil.copy(ROOT / "core" / "pyproject.toml", d / "core" / "pyproject.toml")
            shutil.copy(ROOT / "js" / "version.js", d / "js" / "version.js")
            bv.write("2.3.4", d)
            self.assertEqual(set(bv.found(d).values()), {"2.3.4"})
            self.assertEqual(fuzz.read_version(d / "VERSION"), "2.3.4")
            self.assertIn('name = "fuzz-core"', (d / "core" / "pyproject.toml").read_text())   # nothing else touched

    def test_no_checkout(self):
        self.assertEqual(fuzz.read_version(Path("/nonexistent/VERSION")), "0.0.0+unknown")


if __name__ == "__main__":
    unittest.main()
