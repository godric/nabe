import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError

import pytest

from nabe import server, store, system


@pytest.fixture
def base_url(monkeypatch):
    saved = []
    monkeypatch.setattr(store, "snapshot", lambda: {"devices": [], "groups": []})
    monkeypatch.setattr(store, "save_layout", saved.append)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_port}", saved
    httpd.shutdown()


def request(url, method="GET", body=None):
    req = urllib.request.Request(url, method=method, data=body)  # noqa: S310
    with urllib.request.urlopen(req) as resp:  # noqa: S310
        return resp.status, resp.headers["Content-Type"], resp.read()


def test_serves_the_page_and_api(base_url):
    url, _ = base_url

    assert request(url + "/")[1].startswith("text/html")
    assert request(url + "/?q=1")[1].startswith("text/html")
    assert request(url + "/app.js")[1].startswith("text/javascript")
    assert request(url + "/favicon.svg")[1] == "image/svg+xml"
    assert request(url + "/apple-touch-icon.png")[1] == "image/png"
    assert request(url + "/manifest.webmanifest")[1] == "application/manifest+json"
    with pytest.raises(HTTPError, match="404"):
        request(url + "/index.html")
    assert json.loads(request(url + "/api/devices")[2]) == {"devices": [], "groups": []}
    icons = json.loads(request(url + "/api/icons")[2])
    assert "laptop" in icons["icons"]
    assert icons["icons"] == sorted(icons["icons"])
    assert icons["common"][0] == "laptop"
    assert set(icons["common"]) <= set(icons["icons"])
    assert request(url + "/icons/laptop.svg")[1] == "image/svg+xml"
    assert request(url + "/unknown-icon.svg")[1] == "image/svg+xml"
    with pytest.raises(HTTPError, match="404"):
        request(url + "/icons/LICENSE")
    with pytest.raises(HTTPError, match="404"):
        request(url + "/nope")


def test_post_probe_asks_for_a_round(base_url):
    url, _ = base_url
    store.probe_requested.clear()

    assert request(url + "/api/probe", "POST", b"")[0] == 200
    assert store.probe_requested.is_set()
    store.probe_requested.clear()


def test_put_layout(base_url):
    url, saved = base_url

    assert request(url + "/api/layout", "PUT", b'{"groups": []}')[0] == 200
    assert saved == [{"groups": []}]
    with pytest.raises(HTTPError, match="400"):
        request(url + "/api/layout", "PUT", b"nope")


def test_post_wake(base_url, monkeypatch):
    url, _ = base_url
    woken = []
    monkeypatch.setattr(system, "wake", woken.append)

    assert request(url + "/api/wake", "POST", b'{"mac": "aa:bb:cc:00:00:01"}')[0] == 200
    assert woken == ["aa:bb:cc:00:00:01"]
    with pytest.raises(HTTPError, match="400"):
        request(url + "/api/wake", "POST", b"{}")


def test_post_wake_rejects_what_isnt_a_mac_and_reports_failures(base_url, monkeypatch):
    url, _ = base_url
    # Checked before any socket is opened (raw ones only exist on Linux)
    with pytest.raises(HTTPError, match="400"):
        request(url + "/api/wake", "POST", b'{"mac": "nope"}')

    def unsendable(_):
        raise OSError

    monkeypatch.setattr(system, "wake", unsendable)
    with pytest.raises(HTTPError, match="500"):
        request(url + "/api/wake", "POST", b'{"mac": "aa:bb:cc:00:00:01"}')


def test_icon_search_ranks_names_then_keywords():
    assert server.search_icons("")[:3] == server.ICONS[:3]
    assert server.search_icons("printer")[:2] == ["printer", "printer-3d"]
    # Spaces match the dashes in names
    assert server.search_icons("robot vacuum")[0] == "robot-vacuum"
    # Lucide's keywords, after every name that matches
    assert "air-vent" in server.search_icons("air conditioner")
    assert server.search_icons(" AIR   conditioner ") == server.search_icons("air conditioner")
    assert server.search_icons("zzzz") == []


def test_icon_files_are_cached_the_rest_is_not(base_url):
    url, _ = base_url
    with urllib.request.urlopen(url + "/icons/laptop.svg") as resp:  # noqa: S310
        assert resp.headers["Cache-Control"] == "max-age=86400"
    with urllib.request.urlopen(url + "/app.js") as resp:  # noqa: S310
        assert resp.headers["Cache-Control"] == "no-store"
