const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const ago = t => { const s = Date.now()/1000 - t; return s < 90 ? "now" : s < 5400 ? Math.round(s/60)+" min ago"
  : s < 172800 ? Math.round(s/3600)+" h ago" : Math.round(s/86400)+" d ago"; };
// The same, short, for the column after each address
const agoShort = t => ago(t).replace(/ (min|h|d) ago$/, (_, u) => u[0]);
const KIND = {global: "IPv6", ula: "ULA", "link-local": "link", ipv4: "IPv4"};
// Six dots: the handle cards are dragged by, so the rest of the card stays selectable
const GRIP = '<svg viewBox="0 0 10 16" width="10" height="16" aria-hidden="true">' +
  [3, 8, 13].flatMap(y => [3, 7].map(x => `<circle cx="${x}" cy="${y}" r="1.4"/>`)).join("") + "</svg>";
// A small button right after each MAC, address and name that copies it
// Alarm clock: the Wake button on every card (a power symbol reads as an on/off switch)
const WAKE_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8.8" r="5"/>' +
  '<path d="M8 6.3v2.5l1.7 1.1M1.8 4.2l2.4-2.3M14.2 4.2l-2.4-2.3M4.6 13l-1.1 1.4M11.4 13l1.1 1.4"/></svg>';
const COPY_ICON = '<svg viewBox="0.5 0.5 15 15" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="1.6"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 3.5v-.2A1.8 1.8 0 0 0 8.7 1.5H3.3A1.8 1.8 0 0 0 1.5 3.3v5.4a1.8 1.8 0 0 0 1.8 1.8h.2"/></svg>';
const copyButton = text => `<span class="copy-col"><button type="button" class="copy" data-copy="${esc(text)}" title="Copy" ` +
  `aria-label="Copy ${esc(text)}">${COPY_ICON}</button></span>`;
// Group icons: Lucide's, a file each in icons/ (GET api/icons lists them, and the common ones offered first), each
// drawn in the text's colour by a CSS mask; a question mark until one is chosen. And a colour from the palette, which
// tints the icon and its tile
let icons = new Set(), commonIcons = [];
const COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "indigo", "purple", "pink"];
// Or any colour, from the browser's colour picker, kept as #rrggbb
const isHex = c => /^#[0-9a-f]{6}$/.test(c || "");
const colorAttrs = c => COLORS.includes(c) ? `data-color="${c}"` : isHex(c) ? `data-color="custom" style="--tint:${c}"` : "";
const hasIcon = name => icons.has(name);
const iconHtml = name => `<span class="icon"${hasIcon(name) ? ` style="--icon:url('icons/${name}.svg')"` : ""}></span>`;
const newId = () => crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random());
let devices = [], groups = [], probe = {}, probeInterval = 0, busy = false;

// Saved groups, plus a group of its own for every device not in one
function allGroups() {
  const byMac = Object.fromEntries(devices.map(d => [d.mac, d]));
  const saved = groups.map(g => ({...g, devs: g.members.map(m => byMac[m]).filter(Boolean)})).filter(g => g.devs.length);
  const taken = new Set(saved.flatMap(g => g.members));
  const alone = devices.filter(d => !taken.has(d.mac)).map(d => ({id: "mac:" + d.mac, name: "", members: [d.mac], devs: [d]}));
  // Alphabetical, unnamed ones last
  return [...saved, ...alone].map(g => ({...g, title: g.name || g.devs.find(d => d.name)?.name || ""}))
    .sort((a, b) => !a.title - !b.title || a.title.localeCompare(b.title, undefined, {sensitivity: "base"}));
}

function cardHtml(d) {
  return `<div class="card ${d.online ? "on" : ""}" data-mac="${esc(d.mac)}">
    <div class="top"><span class="dot"></span><span class="name ${d.name ? "" : "unnamed"}">${esc(d.name || "Unknown")}</span>
      ${d.self ? '<span class="tag">this host</span>' : ""}${d.router ? '<span class="tag">router</span>' : ""}
      ${d.random_mac ? '<span class="tag" title="Locally administered (private) MAC">private MAC</span>' : ""}
      <button type="button" class="wake" data-wake="${esc(d.mac)}"
        title="Wake: send a Wake-on-LAN magic packet to ${esc(d.mac)}" aria-label="Wake ${esc(d.mac)}">${WAKE_ICON}</button>
      <span class="handle" draggable="true" title="Drag into another group">${GRIP}</span></div>
    <div class="mac"><span class="value">${esc(d.mac)}</span>${copyButton(d.mac)}${
      // The dot says whether it's online; when it isn't, since when
      d.online ? "" : ` · ${ago(d.last_seen)}`}</div>
    ${d.seen_via.length ? `<div class="tags">${
      d.seen_via.map(p => `<span class="tag proto" title="Answered over ${esc(p)}">${esc(p)}</span>`).join("")}</div>` : ""}
    <ul>${d.addresses.map(a => `<li class="${Date.now()/1000 - a.last_seen > 600 ? "old" : ""}">
      <span class="${a.kind}">${KIND[a.kind]}</span>
      <span class="addr value" title="${esc(a.state)}">${esc(a.address)}</span>${copyButton(a.address)}
      <span class="seen" title="Last seen ${esc(new Date(a.last_seen * 1000).toLocaleString())}">${agoShort(a.last_seen)}</span></li>`).join("")}
    ${[...d.hosts.map(n => ["mDNS", n + ".local"]), ...d.netbios_names.map(n => ["NetBIOS", n]),
      ...d.rdns_names.map(n => ["rDNS", n]),
      // Names of the services it announces over mDNS
      ...d.services.map(n => ["Service", n])]
      .map(([label, n]) => `<li><span>${label}</span><span class="addr value">${esc(n)}</span>${copyButton(n)}<span class="seen"></span></li>`).join("")}
    ${d.service_types.length ? `<li><span>Types</span><span class="addr value">${
      // The types of the services it announces, as announced, each in a box with its own copy button
      d.service_types.map(t => `<span class="type">${esc(t)}${copyButton(t)}</span>`).join(" ")}</span><span class="seen"></span></li>` : ""}</ul>
    <div class="card-end">&#8203;</div>
  </div>`;
}

function render() {
  if (busy) return;
  const q = document.getElementById("filter").value.trim().toLowerCase();
  const match = d => [d.name, ...d.hosts, ...d.netbios_names, ...d.rdns_names, d.mac, ...d.services, ...d.seen_via,
    ...d.service_types, ...d.addresses.map(a => a.address)].join(" ").toLowerCase().includes(q);
  const shown = allGroups().filter(g => !q || g.title.toLowerCase().includes(q) || g.devs.some(match));
  document.getElementById("summary").textContent = `${devices.filter(d => d.online).length} online, ${devices.length} seen`;
  renderScan();
  document.getElementById("list").innerHTML = shown.map(g => `
    <section class="group" data-group="${esc(g.id)}">
      <div class="top"><button type="button" class="icon-tile ${hasIcon(g.icon) ? "" : "unset"}" data-pick-icon="${esc(g.id)}"
          ${colorAttrs(g.color)}
          title="${hasIcon(g.icon) ? "Change the icon" : "Choose an icon"}" aria-label="Icon">${iconHtml(g.icon)}</button>
        <span class="name ${g.title ? "" : "unnamed"}" data-rename="${esc(g.id)}" title="Click to rename">${esc(g.title || "Unknown")}</span></div>
      <div class="stack">${g.devs.map(cardHtml).join("")}</div>
    </section>`).join("");
}

function renderScan() {
  const every = probeInterval ? ` · every ${Math.round(probeInterval / 60)} min` : "";
  document.getElementById("scan").textContent =
    probe.running ? "Scanning…" : probe.last ? `Last scan ${ago(probe.last)}${every}` : "";
  document.getElementById("scan-now").disabled = !!probe.running;
}

async function save() {
  await fetch("api/layout", {method: "PUT", headers: {"Content-Type": "application/json"}, body: JSON.stringify({groups})});
  await refresh();
}

async function refresh() {
  try {
    const r = await (await fetch("api/devices")).json();
    devices = r.devices;
    probe = r.probe;
    probeInterval = r.probe_interval;
    if (!busy) groups = r.groups;
    render();
  } catch (e) {}
}

// A device's own group only gets saved once it's renamed or joined
function savedGroup(id) {
  let g = groups.find(g => g.id === id);
  if (!g && id.startsWith("mac:")) groups.push(g = {id: newId(), name: "", members: [id.slice(4)]});
  return g;
}

// Renaming a group: Enter or leaving the field saves, Escape cancels, empty goes back to the device's name
document.addEventListener("click", e => {
  const el = e.target.closest("[data-rename]");
  if (!el || busy) return;
  const id = el.dataset.rename;
  const input = document.createElement("input");
  input.className = "name-edit";
  input.value = groups.find(g => g.id === id)?.name || "";
  input.placeholder = el.textContent;
  el.replaceWith(input);
  busy = true;
  input.focus();
  let done = false;
  const finish = async keep => {
    if (done) return;
    done = true;
    busy = false;
    const v = input.value.trim();
    if (keep && v !== (groups.find(g => g.id === id)?.name || "")) {
      savedGroup(id).name = v;
      await save();
    } else render();
  };
  input.addEventListener("keydown", e => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); });
  input.addEventListener("blur", () => finish(true));
});

// Choosing a group's icon and colour: a box under the icon (above when there's no room), placed on the page so it
// scrolls along. A search field (names, then Lucide's keywords, asked of the server; Enter takes the first), the
// colours, then the icons, scrolling: the common ones, then all of them. Icons are only drawn once scrolled into view,
// as there are thousands. Choosing an icon, Escape or a click elsewhere closes it; a colour applies at once
let picker = null, undrawn = [];
const closePicker = () => { picker?.remove(); picker = null; undrawn = []; };
const iconButton = (n, current) => `<button type="button" data-icon="${esc(n)}" title="${esc(n)}" aria-label="${esc(n)}"
  aria-pressed="${n === current}"><span class="icon" data-src="icons/${esc(n)}.svg"></span></button>`;
const iconGrid = (names, current) => `<div class="icon-grid">${names.map(n => iconButton(n, current)).join("")}</div>`;

// A colour for the open picker's group: a name from the palette, #rrggbb, or none (""). A device on its own gets a
// group of its own, with a new id, the one to change from now on
async function setColor(color) {
  const g = savedGroup(picker.dataset.group);
  picker.dataset.group = g.id;
  if (color) g.color = color; else delete g.color;
  picker.querySelectorAll("button[data-color]").forEach(b => b.setAttribute("aria-pressed", b.dataset.color === color));
  const label = picker.querySelector(".custom-color");
  label.classList.toggle("on", isHex(color));
  if (isHex(color)) label.style.setProperty("--tint", color); else label.style.removeProperty("--tint");
  await save();
}

function fillPicker(list, query) {
  const current = groups.find(g => g.id === picker.dataset.group)?.icon;
  const scroll = picker.querySelector(".icon-scroll");
  scroll.innerHTML = query
    ? (list.length ? iconGrid(list, current) : '<p class="icon-empty">No icon by that name</p>')
    : `<h4>Common</h4>${iconGrid(commonIcons, current)}<h4>All icons</h4>${iconGrid(list, current)}`;
  scroll.scrollTop = 0;
  undrawn = [...scroll.querySelectorAll(".icon[data-src]")];
  drawShown();
}
// Draws the icons in view, or nearly (a few rows either side), leaving the others for when they scroll in
function drawShown() {
  const scroll = picker?.querySelector(".icon-scroll");
  if (!scroll) return;
  const top = scroll.scrollTop - 120, bottom = scroll.scrollTop + scroll.clientHeight + 120;
  undrawn = undrawn.filter(el => {
    const y = el.parentElement.offsetTop;  // Within the scrolling area, its offset parent
    if (y < top || y > bottom) return true;
    el.style.setProperty("--icon", `url('${el.dataset.src}')`);
    delete el.dataset.src;
    return false;
  });
}

document.addEventListener("click", async e => {
  const choice = e.target.closest(".icon-picker [data-icon]");
  if (choice) {
    const g = savedGroup(picker.dataset.group);
    if (choice.dataset.icon) g.icon = choice.dataset.icon; else delete g.icon;
    closePicker();
    await save();
    return;
  }
  const swatch = e.target.closest(".icon-picker button[data-color]");
  if (swatch) {
    await setColor(swatch.dataset.color);
    return;
  }
  const el = e.target.closest("[data-pick-icon]");
  if (picker && (!el || picker.dataset.group === el.dataset.pickIcon) && !e.target.closest(".icon-picker")) {
    closePicker();
    return;
  }
  if (!el) return;
  closePicker();
  const id = el.dataset.pickIcon;
  const group = groups.find(g => g.id === id);
  picker = Object.assign(document.createElement("div"), {className: "icon-picker"});
  picker.dataset.group = id;
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", "Icon and colour");
  picker.innerHTML = '<input class="icon-search" type="search" placeholder="Search icons" aria-label="Search icons" ' +
    'autocomplete="off" spellcheck="false">' +
    '<div class="icon-colors" role="group" aria-label="Colour">' +
    [["", "No colour"], ...COLORS.map(c => [c, c])].map(([c, label]) => `<button type="button" data-color="${c}"
      title="${label}" aria-label="${label}" aria-pressed="${(group?.color || "") === c}"></button>`).join("") +
    `<label class="custom-color${isHex(group?.color) ? " on" : ""}" title="Any colour"
      ${isHex(group?.color) ? `style="--tint:${group.color}"` : ""}><input type="color" aria-label="Any colour"
      value="${isHex(group?.color) ? group.color : "#7d7aff"}"></label></div>` +
    '<div class="icon-scroll"></div>' +
    (hasIcon(group?.icon) ? '<button type="button" class="none" data-icon="">Remove the icon</button>' : "");
  picker.querySelector(".icon-scroll").addEventListener("scroll", drawShown, {passive: true});
  // Any colour: shown on the tile while it's being picked, kept once the browser's picker closes
  const custom = picker.querySelector(".custom-color input");
  custom.addEventListener("input", () => {
    const tile = document.querySelector(`[data-pick-icon="${CSS.escape(picker.dataset.group)}"]`);
    tile?.setAttribute("data-color", "custom");
    tile?.style.setProperty("--tint", custom.value);
  });
  custom.addEventListener("change", () => setColor(custom.value));
  document.body.append(picker);
  fillPicker([...icons], "");
  const search = picker.querySelector(".icon-search");
  let timer = 0, asked = 0;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = search.value.trim(), n = ++asked;
      const list = q ? (await (await fetch(`api/icons?q=${encodeURIComponent(q)}`)).json()).icons : [...icons];
      if (n === asked && picker) fillPicker(list, q);  // Only the latest answer, and only if still open
    }, 120);
  });
  search.addEventListener("keydown", e => { if (e.key === "Enter") picker.querySelector(".icon-scroll [data-icon]")?.click(); });
  const box = el.getBoundingClientRect(), w = picker.offsetWidth, h = picker.offsetHeight;
  picker.style.left = `${scrollX + Math.max(8, Math.min(box.left, innerWidth - w - 8))}px`;
  picker.style.top = `${scrollY + (box.bottom + 6 + h > innerHeight ? Math.max(8, box.top - h - 6) : box.bottom + 6)}px`;
  search.focus({preventScroll: true});
});
document.addEventListener("keydown", e => { if (e.key === "Escape") closePicker(); });

// Moving devices between groups by drag and drop
let dragged = null;
const clearDrop = () => document.querySelectorAll(".drop").forEach(el => el.classList.remove("drop"));
const target = e => e.target.closest(".group") || e.target.closest("main");
document.addEventListener("dragstart", e => {
  const card = e.target.closest(".handle")?.closest(".card");
  if (!card || busy) return;
  dragged = card.dataset.mac;
  card.classList.add("dragging");
  e.dataTransfer.setData("text/plain", dragged);
  e.dataTransfer.effectAllowed = "move";
  // Drag the whole card, held where the handle was grabbed
  const box = card.getBoundingClientRect();
  e.dataTransfer.setDragImage(card, e.clientX - box.left, e.clientY - box.top);
});
document.addEventListener("dragend", () => { dragged = null; clearDrop(); render(); });
document.addEventListener("dragover", e => {
  const t = dragged && target(e);
  if (!t) return;
  e.preventDefault();
  clearDrop();
  if (t.classList.contains("group")) t.classList.add("drop");
});
document.addEventListener("drop", async e => {
  const t = dragged && target(e);
  if (!t) return;
  e.preventDefault();
  const mac = dragged;
  dragged = null;
  clearDrop();
  const id = t.classList.contains("group") ? t.dataset.group : null;
  const from = allGroups().find(g => g.members.includes(mac));
  if (id === from?.id || (!id && from?.members.length === 1)) return render();
  const into = id && savedGroup(id);
  groups.forEach(g => g.members = g.members.filter(m => m !== mac));
  if (into) into.members.push(mac);
  groups = groups.filter(g => g.members.length);
  await save();
});

// Copy buttons
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  // Pages served over plain HTTP have no clipboard API
  const area = Object.assign(document.createElement("textarea"), {value: text});
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}
// A small bubble above a button, saying what it did
function bubble(el, text) {
  const box = el.getBoundingClientRect();
  const toast = Object.assign(document.createElement("div"), {className: "toast", textContent: text});
  toast.style.left = `${box.left + box.width / 2}px`;
  toast.style.top = `${box.top}px`;
  document.body.append(toast);
  setTimeout(() => toast.remove(), 1000);
}
document.addEventListener("click", async e => {
  const el = e.target.closest(".copy");
  if (el && await copyText(el.dataset.copy)) bubble(el, "Copied");
});

// Wake buttons, on every card, as a device that just went down still shows online for a few minutes: send the magic
// packet, nothing more; the card turns online if the device wakes
document.addEventListener("click", async e => {
  const el = e.target.closest("[data-wake]");
  if (!el || el.disabled) return;
  el.disabled = true;
  const r = await fetch("api/wake", {method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({mac: el.dataset.wake})}).catch(() => null);
  bubble(el, r?.ok ? "Sent" : "Failed");
  el.disabled = false;
});

// Scan now, then refresh quickly until the round is over
document.getElementById("scan-now").addEventListener("click", async () => {
  probe = {...probe, running: true};
  renderScan();
  await fetch("api/probe", {method: "POST"});
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000));
    await refresh();
    if (!probe.running) break;
  }
});

// Theme: auto follows the system, light and dark stick (per browser)
function setTheme(theme) {
  if (theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try { theme === "auto" ? localStorage.removeItem("theme") : localStorage.setItem("theme", theme); } catch (e) {}
  document.querySelectorAll(".theme button").forEach(b => b.setAttribute("aria-pressed", b.dataset.theme === theme));
}
document.querySelectorAll(".theme button").forEach(b => b.addEventListener("click", () => setTheme(b.dataset.theme)));
setTheme(document.documentElement.dataset.theme || "auto");

document.getElementById("filter").addEventListener("input", render);
refresh(); setInterval(refresh, 15000);
fetch("api/icons").then(r => r.json()).then(r => { icons = new Set(r.icons); commonIcons = r.common; render(); })
  .catch(() => {});
