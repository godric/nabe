#!/usr/bin/env python
"""Replace the icons a group can be given with a Lucide release: every icon as its own SVG file, the search keywords
Lucide gives each one (tags.json) and Lucide's licence, all in nabe/static/icons/. The icons offered first,
common.txt, are kept; any of them no longer in Lucide is reported.

    uv run scripts/update_icons.py            # the latest lucide-static on npm
    uv run scripts/update_icons.py 1.94.0     # a given version

Only the icons' current names are taken: lucide-static also ships the old names some were renamed from."""

import io
import json
import logging
import sys
import tarfile
import urllib.request
from pathlib import Path

LOGGER = logging.getLogger("update_icons")
REGISTRY = "https://registry.npmjs.org/lucide-static"
ICONS = Path(__file__).resolve().parent.parent / "nabe" / "static" / "icons"


def fetch(url):
    with urllib.request.urlopen(url, timeout=60) as resp:  # noqa: S310 (a fixed https URL)
        return resp.read()


def main(version="latest"):
    meta = json.loads(fetch(f"{REGISTRY}/{version}"))
    LOGGER.info("lucide-static %s", meta["version"])
    with tarfile.open(fileobj=io.BytesIO(fetch(meta["dist"]["tarball"]))) as tar:
        member = {m.name: m for m in tar.getmembers() if m.isfile()}

        def read(name):
            return tar.extractfile(member[f"package/{name}"]).read()

        tags = json.loads(read("tags.json"))
        names = sorted(n for n in tags if f"package/icons/{n}.svg" in member)
        for old in ICONS.glob("*.svg"):
            if old.stem not in tags:
                old.unlink()
        for name in names:
            (ICONS / f"{name}.svg").write_bytes(read(f"icons/{name}.svg"))
        (ICONS / "tags.json").write_text(json.dumps({n: tags[n] for n in names}, separators=(",", ":")) + "\n")
        (ICONS / "LICENSE").write_bytes(read("LICENSE"))
    common = [line.strip() for line in (ICONS / "common.txt").read_text().splitlines()]
    if missing := [n for n in common if n and not n.startswith("#") and n not in names]:
        LOGGER.warning("In common.txt but not in Lucide any more: %s", ", ".join(missing))
    LOGGER.info("%d icons in %s", len(names), ICONS)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    main(*sys.argv[1:2])
