#!/usr/bin/env python
"""Nabe on a made-up LAN, for working on the page anywhere (macOS included): no iproute2, pings, mDNS, NetBIOS,
reverse DNS or raw sockets, the host side is faked and the rest is the real thing.

    uv run dev.py

State goes to .dev-data/ (delete it to start over). LISTEN_HOST, LISTEN_PORT and the intervals work as usual."""

import logging
import os
import socket
import threading
import time
from http.server import ThreadingHTTPServer

os.environ.setdefault("DATA_DIR", ".dev-data")
os.environ.setdefault("IFACE", "dev0")

import main
from nabe import config, mdns, nbns, store, system
from nabe.server import Handler

LOGGER = logging.getLogger("dev")

# The host itself, named like the rest of the made-up LAN rather than after the machine it runs on
HOSTNAME = "homelab"
SELF_MAC = "dc:a6:32:10:20:30"
SELF_ADDRS = ["192.168.1.10", "2001:db8:1::10", "fd00:1::10", "fe80::dea6:32ff:fe10:2030"]

# mac -> what it answers to. Addresses are on the neighbor table every poll, names on every probe round.
ONLINE = {
    "f4:92:bf:00:00:01": {
        "router": True,
        "addrs": ["192.168.1.1", "2001:db8:1::1", "fd00:1::1", "fe80::1"],
        "rdns": "gateway.home.arpa",
    },
    "00:11:32:aa:bb:01": {
        "addrs": ["192.168.1.20", "2001:db8:1::20", "fe80::211:32ff:feaa:bb01"],
        "host": "nas.local.",
        "services": ["nas", "nas (Time Machine)"],
        "types": ["_smb._tcp", "_adisk._tcp", "_http._tcp", "_ssh._tcp"],
        "netbios": "NAS",
        "rdns": "nas.home.arpa",
    },
    # A laptop's Ethernet and Wi-Fi, to group together
    "3c:22:fb:12:34:56": {
        "addrs": ["192.168.1.31", "2001:db8:1::a1b2:c3d4", "fe80::1c4f:9a2e:77b1:5c3d"],
        "host": "studio-laptop.local.",
        "services": ["studio-laptop"],
        "types": ["_ssh._tcp", "_sftp-ssh._tcp", "_companion-link._tcp"],
    },
    "a4:83:e7:65:43:21": {
        "addrs": ["192.168.1.32", "fe80::8c3:1f2a:9d0e:4b71"],
        "host": "studio-laptop.local.",
        "services": ["studio-laptop"],
        "types": ["_companion-link._tcp"],
    },
    # A phone on a private MAC
    "7a:1d:4e:9c:2b:80": {
        "addrs": ["192.168.1.54", "2001:db8:1::5e1f:22aa", "fe80::781d:4eff:fe9c:2b80"],
        "host": "phone.local.",
        "types": ["_companion-link._tcp", "_rdlink._tcp"],
    },
    # An opaque mDNS hostname, named by its service instead
    "54:60:09:ab:cd:ef": {
        "addrs": ["192.168.1.60", "fe80::5660:9ff:feab:cdef"],
        "host": "3f2a9c1e-7b4d-4e8a-9f0c-1d2e3f4a5b6c.local.",
        "services": ["Living Room speaker"],
        "types": ["_googlecast._tcp"],
    },
    "00:15:5d:01:02:03": {
        "addrs": ["192.168.1.70", "fe80::215:5dff:fe01:203"],
        "netbios": "DESKTOP-7Q2K9LM",
    },
    "30:05:5c:11:22:33": {
        "addrs": ["192.168.1.80", "2001:db8:1::80"],
        "host": "printer.local.",
        "services": ["Office printer"],
        "types": ["_ipp._tcp", "_ipps._tcp", "_pdl-datastream._tcp", "_http._tcp"],
    },
    # Nothing but an address
    "b8:27:eb:44:55:66": {"addrs": ["192.168.1.91"]},
}
# mac -> (hours since last seen, addresses, mDNS host): seeded at start, never on the neighbor table, so they show
# offline
OFFLINE = {
    "e0:63:da:77:88:99": (3, ["192.168.1.40", "2001:db8:1::40", "fe80::e263:daff:fe77:8899"], "gaming-pc"),
    "f2:6b:0a:3e:91:c4": (52, ["192.168.1.112", "fe80::f06b:aff:fe3e:91c4"], None),
}

# Groups, icons and colours for a first start (no layout.json yet): the laptop's two MACs together, a question mark
# left on some
LAYOUT = {
    "groups": [
        {
            "id": "laptop",
            "name": "Studio laptop",
            "members": ["3c:22:fb:12:34:56", "a4:83:e7:65:43:21"],
            "icon": "laptop",
            "color": "blue",
        },
        {"id": "self", "name": "", "members": [SELF_MAC], "icon": "server"},
        {"id": "gateway", "name": "", "members": ["f4:92:bf:00:00:01"], "icon": "router", "color": "green"},
        {"id": "nas", "name": "", "members": ["00:11:32:aa:bb:01"], "icon": "hard-drive"},
        {"id": "phone", "name": "", "members": ["7a:1d:4e:9c:2b:80"], "icon": "smartphone"},
        {"id": "speaker", "name": "", "members": ["54:60:09:ab:cd:ef"], "icon": "speaker", "color": "orange"},
        {"id": "printer", "name": "", "members": ["30:05:5c:11:22:33"], "icon": "printer"},
        {"id": "gaming", "name": "", "members": ["e0:63:da:77:88:99"], "icon": "gamepad-2", "color": "purple"},
    ],
}


def neighbors():
    return [
        {"dst": a, "lladdr": mac, "state": ["REACHABLE"], **({"router": None} if dev.get("router") else {})}
        for mac, dev in ONLINE.items()
        for a in dev["addrs"]
    ]


def own_addresses():
    return SELF_MAC, SELF_ADDRS, []


def probe():
    time.sleep(1)  # So "Scanning..." shows for a moment


def mdns_scan(addrs):
    by_addr = {a: dev for dev in ONLINE.values() for a in dev["addrs"]}
    return {
        a: {"host": dev["host"], "services": set(dev.get("services", [])), "types": set(dev.get("types", []))}
        for a in addrs
        if "host" in (dev := by_addr.get(a, {}))
    }


def nbns_scan(addrs):
    return {a: dev["netbios"] for dev in ONLINE.values() for a in dev["addrs"] if a in addrs and "netbios" in dev}


def reverse_dns(addr):
    return next((dev["rdns"] for dev in ONLINE.values() if addr in dev["addrs"] and "rdns" in dev), None)


def wake(mac):
    system.mac_bytes(mac)  # Still rejects a malformed MAC
    LOGGER.info("Would send a magic packet to %s", mac)


def seed_offline():
    for mac, (hours, addrs, host) in OFFLINE.items():
        if mac not in store.devices:
            then = time.time() - hours * 3600
            store.update([{"dst": a, "lladdr": mac, "state": ["REACHABLE"]} for a in addrs], now=then)
            if host:
                found = {addrs[0]: {"host": host, "services": (), "types": ()}}
                store.set_names(found, {}, {addrs[0]: mac}, None, then)


if __name__ == "__main__":
    system.neighbors, system.own_addresses, system.probe, system.wake = neighbors, own_addresses, probe, wake
    mdns.scan, nbns.scan, store.reverse_dns = mdns_scan, nbns_scan, reverse_dns
    socket.gethostname = lambda: HOSTNAME
    store.load()
    seed_offline()
    if not config.LAYOUT_FILE.exists():
        store.save_layout(LAYOUT)
    threading.Thread(target=main.probe_rounds, daemon=True).start()
    threading.Thread(target=main.poll_rounds, daemon=True).start()
    LOGGER.info("Made-up LAN on http://%s:%d, state in %s", config.LISTEN_HOST, config.LISTEN_PORT, config.DATA_DIR)
    ThreadingHTTPServer((config.LISTEN_HOST, config.LISTEN_PORT), Handler).serve_forever()
