import json
import logging
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from nabe import store, system

LOGGER = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).parent / "static"
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webmanifest": "application/manifest+json",
}
# Everything in static/ by its name, the page at /, and the icons a group can be given under /icons/
STATIC = {f"/{f.name}": (TYPES[f.suffix], f.read_bytes()) for f in STATIC_DIR.iterdir() if f.suffix in TYPES}
STATIC["/"] = STATIC.pop("/index.html")
ICON_DIR = STATIC_DIR / "icons"
ICONS = sorted(f.stem for f in ICON_DIR.glob("*.svg"))
STATIC |= {f"/icons/{name}.svg": (TYPES[".svg"], (ICON_DIR / f"{name}.svg").read_bytes()) for name in ICONS}


def read_icon_file(name, default):
    path = ICON_DIR / name
    return path.read_text() if path.exists() else default


# Lucide's search keywords for each icon, and the icons offered first, in their order (# starts a comment)
TAGS = json.loads(read_icon_file("tags.json", "{}"))
COMMON = [n for line in read_icon_file("common.txt", "").splitlines() if (n := line.split("#")[0].strip()) in ICONS]
JSON = "application/json"


def search_icons(query):
    """The icons whose name, then one of whose keywords, has the query in it, closest first: the name itself, a name
    starting with it, one containing it, then keywords the same way. Spaces match the dashes in names."""
    q = " ".join(query.lower().split())
    as_name = q.replace(" ", "-")

    def rank(name):
        tags = TAGS.get(name, ())
        checks = (
            name == as_name,
            name.startswith(as_name),
            as_name in name,
            q in tags,
            any(t.startswith(q) for t in tags),
            any(q in t for t in tags),
        )
        return next((i for i, hit in enumerate(checks) if hit), None)

    if not q:
        return ICONS
    ranked = ((rank(n), n) for n in ICONS)
    return [n for r, n in sorted((r, n) for r, n in ranked if r is not None)]


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        path = url.path  # without any ?query
        if path == "/api/devices":
            self.reply(JSON, json.dumps(store.snapshot()).encode())
        elif path == "/api/icons":
            query = parse_qs(url.query).get("q", [""])[0]
            self.reply(JSON, json.dumps({"common": COMMON, "icons": search_icons(query)}).encode())
        elif path.startswith("/icons/") and path in STATIC:
            # The picker shows hundreds of them: kept by the browser for a day, they change only with Lucide
            self.reply(*STATIC[path], cache="max-age=86400")
        elif path in STATIC:
            self.reply(*STATIC[path])
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path == "/api/probe":
            store.probe_requested.set()
        elif self.path == "/api/wake":
            try:
                mac = self.body()["mac"]
                system.wake(mac)
            except ValueError, KeyError, TypeError:
                self.send_error(400)
                return
            except OSError:
                LOGGER.exception("Couldn't send the magic packet")
                self.send_error(500)
                return
            LOGGER.info("Sent a magic packet to %s", mac)
        else:
            self.send_error(404)
            return
        self.reply(JSON, b"{}")

    def do_PUT(self):
        if self.path != "/api/layout":
            self.send_error(404)
            return
        try:
            store.save_layout(self.body())
        except ValueError, KeyError, TypeError, AttributeError:
            self.send_error(400)
            return
        self.reply(JSON, b"{}")

    def body(self):
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))

    def reply(self, ctype, body, cache="no-store"):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        LOGGER.debug(fmt, *args)
