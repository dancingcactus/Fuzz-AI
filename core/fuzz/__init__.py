"""The Fuzz core: the store, the event log, the rules, and the HTTP, MCP and CLI interfaces over them."""

from pathlib import Path

VERSION_FILE = Path(__file__).resolve().parents[2] / "VERSION"   # the repo root; bumped on each merge to main


def read_version(path=VERSION_FILE):
    """The semantic version in VERSION, or 0.0.0+unknown where there's no checkout around the package."""
    try:
        return path.read_text().strip() or "0.0.0+unknown"
    except OSError:
        return "0.0.0+unknown"


__version__ = read_version()   # what this Python started as; /version also reads the file again, for the tree
