"""Bump Fuzz's semantic version: VERSION, core/pyproject.toml and js/version.js, kept in step.

    python3 core/scripts/bump_version.py patch      # 0.4.2 -> 0.4.3
    python3 core/scripts/bump_version.py minor      # 0.4.2 -> 0.5.0
    python3 core/scripts/bump_version.py major      # 0.4.2 -> 1.0.0
    python3 core/scripts/bump_version.py --set 1.2.0
    python3 core/scripts/bump_version.py --check    # exit 1 if the three files disagree

Prints the new version. .github/workflows/version.yml runs it on every pull request merged into main, choosing
the part from the PR's labels (release:major, release:minor, release:none; patch otherwise), then commits and
tags vX.Y.Z. Needs only the standard library, so CI runs it without installing the core.
"""

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERSION = ROOT / "VERSION"
PYPROJECT = ROOT / "core" / "pyproject.toml"
JS = ROOT / "js" / "version.js"

SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
PY_LINE = re.compile(r'^version = "[^"]*"$', re.M)
JS_LINE = re.compile(r"^window\.FUZZ_VERSION = '[^']*';$", re.M)


def parse(v):
    m = SEMVER.match(v.strip())
    if not m:
        raise ValueError(f"not a semantic version (MAJOR.MINOR.PATCH): {v!r}")
    return tuple(int(x) for x in m.groups())


def bump(v, part):
    major, minor, patch = parse(v)
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    if part == "patch":
        return f"{major}.{minor}.{patch + 1}"
    raise ValueError(f"part must be major, minor or patch, not {part!r}")


def current(root=None):
    return (VERSION if root is None else Path(root) / "VERSION").read_text().strip()


def found(root=ROOT):
    """The version each file holds: {file: version or None}."""
    root = Path(root)
    py = PY_LINE.search((root / "core" / "pyproject.toml").read_text())
    js = JS_LINE.search((root / "js" / "version.js").read_text())
    return {"VERSION": (root / "VERSION").read_text().strip(),
            "core/pyproject.toml": py.group(0).split('"')[1] if py else None,
            "js/version.js": js.group(0).split("'")[1] if js else None}


def write(v, root=ROOT):
    parse(v)
    root = Path(root)
    (root / "VERSION").write_text(v + "\n")
    for path, rx, line in ((root / "core" / "pyproject.toml", PY_LINE, f'version = "{v}"'),
                           (root / "js" / "version.js", JS_LINE, f"window.FUZZ_VERSION = '{v}';")):
        text = path.read_text()
        new, n = rx.subn(line, text, count=1)
        if n != 1:
            raise ValueError(f"no version line in {path}")
        path.write_text(new)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("part", nargs="?", choices=("major", "minor", "patch"))
    g.add_argument("--set", metavar="X.Y.Z")
    g.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    if a.check:
        seen = found()
        if len(set(seen.values())) != 1 or not SEMVER.match(seen["VERSION"] or ""):
            print("versions disagree: " + ", ".join(f"{k} {v}" for k, v in seen.items()), file=sys.stderr)
            return 1
        print(seen["VERSION"])
        return 0
    new = a.set.strip() if a.set else bump(current(), a.part)
    write(new)
    print(new)
    return 0


if __name__ == "__main__":
    sys.exit(main())
