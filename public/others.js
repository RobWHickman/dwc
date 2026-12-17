"use strict";
const PUBS = "dwc-others", PASS = "dwc-2027-pass";
const M = 111320, MAX_ZOOM = 14;
const $ = id => document.getElementById(id);
const canvas = $("map");
let pubs = load(PUBS), pass = load(PASS).value || "";
let drawing = null, view = null, here = null, picking = null, lit = null;
let syncing = false, again = false, timer, queued = false;

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { alert("This browser is not saving (private mode?)."); }
}
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}
const live = () => Object.entries(pubs).filter(([, p]) => !p.gone).sort((a, b) => a[1].name.localeCompare(b[1].name));

function change(id, patch) {
  pubs[id] = { ...pubs[id], ...patch, at: Date.now() };
  save(PUBS, pubs);
  refresh();
  clearTimeout(timer);
  timer = setTimeout(sync, 500);
}

function refresh() {
  const all = live();
  $("count").textContent = `${all.length} saved`;
  $("list").replaceChildren(...all.map(([id, p], n) => {
    const stars = el("div", { className: p.stars ? "stars rated" : "stars", role: "group", ariaLabel: `Rating for ${p.name}` });
    for (let s = 1; s <= 5; s++) {
      stars.append(el("button", { textContent: "★", className: s <= p.stars ? "on" : "", ariaLabel: `${s} of 5 stars`,
        onclick: () => change(id, { stars: p.stars === s ? 0 : s }) }));
    }
    const name = el("span", { textContent: p.name, onclick: () => focus(p, id) });
    const go = el("a", { textContent: "go", target: "_blank", rel: "noopener noreferrer",
      href: `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}` });
    const drop = el("button", { className: "drop", textContent: "×", ariaLabel: `Remove ${p.name}`,
      onclick: () => { if (confirm(`Remove ${p.name}?`)) change(id, { gone: true }); } });
    return el("li", { className: id === lit ? "lit" : "" }, el("b", { textContent: n + 1 }), name, stars, go, drop);
  }));
  if (!all.length) $("list").append(el("li", { className: "empty", textContent: "No pubs yet." }));
  paint();
}

// --- map: positions are in "drawing units", view = top left corner and pixels per unit ---
function size() {
  const box = canvas.getBoundingClientRect();
  return [box.width, box.height];
}
function units() {
  const [s, w, n, e] = drawing.box;
  const k = Math.cos((s + n) / 2 * Math.PI / 180), scale = drawing.width / ((e - w) * M * k);
  return { at: (lat, lon) => [(lon - w) * M * k * scale, (n - lat) * M * scale],
    back: (x, y) => [n - y / M / scale, w + x / M / k / scale], height: (n - s) * M * scale };
}
const fit = () => Math.max(size()[0] / drawing.width, size()[1] / units().height);
function clamp() {
  const [w, h] = size(), min = fit();
  view.z = Math.min(min * MAX_ZOOM, Math.max(min, view.z));
  view.x = Math.min(drawing.width - w / view.z, Math.max(0, view.x));
  view.y = Math.min(units().height - h / view.z, Math.max(0, view.y));
}
function zoom(factor, px = size()[0] / 2, py = size()[1] / 2) {
  if (!drawing) return;
  const x = view.x + px / view.z, y = view.y + py / view.z;
  view.z = Math.min(fit() * MAX_ZOOM, Math.max(fit(), view.z * factor));
  view.x = x - px / view.z;
  view.y = y - py / view.z;
  clamp();
  paint();
}
function centre(lat, lon, level) {
  if (!drawing) return;
  const [x, y] = units().at(lat, lon), [w, h] = size();
  view.z = Math.max(view.z, fit() * level);
  view.x = x - w / view.z / 2;
  view.y = y - h / view.z / 2;
  clamp();
  paint();
}
function focus(p, id) {
  lit = id;
  centre(p.lat, p.lon, 6);
  refresh();
  canvas.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function paint() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; draw(); });
}

function bounds(a) {
  let x0 = a[0], x1 = a[0], y0 = a[1], y1 = a[1];
  for (let i = 2; i < a.length; i += 2) {
    x0 = Math.min(x0, a[i]); x1 = Math.max(x1, a[i]);
    y0 = Math.min(y0, a[i + 1]); y1 = Math.max(y1, a[i + 1]);
  }
  return [x0, y0, x1, y1];
}

function draw() {
  const dpr = Math.min(devicePixelRatio || 1, 2), [w, h] = size();
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext("2d");
  g.scale(dpr, dpr);
  g.fillStyle = "#f3ead3"; g.fillRect(0, 0, w, h);
  if (!drawing) return;
  const { x, y, z } = view, sx = u => (u - x) * z, sy = v => (v - y) * z;
  const trace = list => {
    g.beginPath();
    for (const { a, b } of list) {
      if (b[2] < x || b[0] > x + w / z || b[3] < y || b[1] > y + h / z) continue;
      g.moveTo(sx(a[0]), sy(a[1]));
      for (let i = 2; i < a.length; i += 2) g.lineTo(sx(a[i]), sy(a[i + 1]));
    }
  };
  const fill = (list, colour) => { trace(list); g.fillStyle = colour; g.fill(); };
  const stroke = (list, colour, width) => { trace(list); g.strokeStyle = colour; g.lineWidth = width; g.stroke(); };
  const grow = Math.sqrt(z / fit());
  g.lineCap = g.lineJoin = "round";
  fill(drawing.green, "#c5cf9f");
  fill(drawing.water, "#a9c6c4");
  stroke(drawing.river, "#a9c6c4", 2.5 * grow);
  stroke(drawing.boundary, "#8e4a38", 1.3);
  const far = grow < 1.6; // zoomed out: faint lines only, so the river and pins stand out
  if (far) {
    stroke(drawing.major, "#cdbf9f", .6);
  } else {
    stroke(drawing.major, "#8a7760", 1.1 * grow + .8);
    stroke(drawing.major, "#fdf8e8", 1.1 * grow - .4);
  }
  stroke(drawing.rail, far ? "#a2947c" : "#3b3128", far ? .6 : 1);
  // Area names, skipping any that would collide at this zoom.
  g.font = "italic 11px Georgia, serif"; g.textAlign = "center"; g.textBaseline = "middle";
  const used = [];
  for (const [label, u, v] of drawing.places) {
    const px = sx(u), py = sy(v), half = g.measureText(label).width / 2 + (far ? 16 : 6);
    if (px < 0 || px > w || py < 0 || py > h) continue;
    if (used.some(([qx, qy, qh]) => Math.abs(px - qx) < half + qh && Math.abs(py - qy) < (far ? 36 : 18))) continue;
    used.push([px, py, half]);
    g.strokeStyle = "#f3ead3"; g.lineWidth = 3; g.strokeText(label, px, py);
    g.fillStyle = "#3b3128"; g.fillText(label, px, py);
  }
  const at = units().at;
  const dot = (lat, lon, r, colour) => {
    const [u, v] = at(lat, lon);
    g.beginPath(); g.arc(sx(u), sy(v), r, 0, 7); g.fillStyle = colour; g.fill();
    g.strokeStyle = "#fdf8e8"; g.lineWidth = 2; g.stroke();
  };
  live().forEach(([id, p], n) => {
    dot(p.lat, p.lon, id === lit ? 12 : 10, id === lit ? "#8e2f22" : "#1f3d63");
    g.fillStyle = "#fdf8e8"; g.font = "bold 10px Georgia, serif";
    const [u, v] = at(p.lat, p.lon);
    g.fillText(n + 1, sx(u), sy(v) + .5);
  });
  if (here) dot(here[0], here[1], 6, "#2f7de1");
}

// Drag to pan, pinch to zoom, tap to choose.
const fingers = new Map();
let travelled = 0;
const local = ev => { const b = canvas.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; };
canvas.addEventListener("pointerdown", ev => {
  canvas.setPointerCapture(ev.pointerId);
  if (!fingers.size) travelled = 0;
  fingers.set(ev.pointerId, local(ev));
});
canvas.addEventListener("pointermove", ev => {
  if (!drawing || !fingers.has(ev.pointerId)) return;
  const before = [...fingers.values()], old = fingers.get(ev.pointerId), now = local(ev);
  fingers.set(ev.pointerId, now);
  const after = [...fingers.values()];
  travelled += Math.hypot(now[0] - old[0], now[1] - old[1]);
  const mid = p => p.reduce((s, q) => [s[0] + q[0] / p.length, s[1] + q[1] / p.length], [0, 0]);
  const [ax, ay] = mid(before), [bx, by] = mid(after);
  view.x -= (bx - ax) / view.z;
  view.y -= (by - ay) / view.z;
  if (after.length === 2) {
    travelled += 100; // a pinch is never a tap
    const gap = p => Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) || 1;
    zoom(gap(after) / gap(before), bx, by);
  }
  clamp();
  paint();
});
canvas.addEventListener("pointercancel", ev => fingers.delete(ev.pointerId));
canvas.addEventListener("pointerup", ev => {
  fingers.delete(ev.pointerId);
  if (!drawing || fingers.size || travelled > 10) return;
  const [px, py] = local(ev), { at, back } = units();
  if (picking) {
    const [lat, lon] = back(view.x + px / view.z, view.y + py / view.z);
    const name = picking;
    pick(null);
    add(name, lat, lon);
    return;
  }
  const hit = live().find(([, p]) => {
    const [u, v] = at(p.lat, p.lon);
    return Math.hypot((u - view.x) * view.z - px, (v - view.y) * view.z - py) < 18;
  });
  lit = hit ? hit[0] : null;
  refresh();
});

function pick(name) {
  picking = name;
  canvas.classList.toggle("picking", !!name);
  $("hint").hidden = !name;
  $("hint").textContent = name ? `Zoom in, then tap where ${name} is.` : "";
}

function add(name, lat, lon) {
  const id = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  lit = id;
  change(id, { name, lat: +lat.toFixed(5), lon: +lon.toFixed(5), stars: 0, gone: false });
  centre(lat, lon, 6);
}

function locate(then) {
  if (!navigator.geolocation) return alert("No location on this device.");
  navigator.geolocation.getCurrentPosition(pos => then(pos.coords.latitude, pos.coords.longitude),
    () => alert("Couldn't get your location."), { enableHighAccuracy: true, timeout: 15000 });
}

// The only thing sent to another site: a postcode you typed, to postcodes.io, to find its position.
async function lookup(postcode) {
  const r = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(postcode)}`, { referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error("not found");
  return (await r.json()).result;
}

$("new").onclick = () => {
  const dialog = $("add");
  pick(null);
  $("name").value = $("postcode").value = "";
  dialog.returnValue = "";
  dialog.onclose = async () => {
    const how = dialog.returnValue, name = $("name").value.trim(), postcode = $("postcode").value.trim();
    if (!how || how === "cancel") return;
    if (!name) return alert("Give the pub a name.");
    if (how === "here") locate((lat, lon) => add(name, lat, lon));
    else if (how === "pick") pick(name);
    else {
      try {
        const found = await lookup(postcode);
        add(name, found.latitude, found.longitude);
      } catch { alert("Couldn't find that postcode."); }
    }
  };
  dialog.showModal();
};
$("name").addEventListener("keydown", ev => { if (ev.key === "Enter") ev.preventDefault(); });
$("in").onclick = () => zoom(1.6);
$("out").onclick = () => zoom(1 / 1.6);
$("locate").onclick = () => locate((lat, lon) => { here = [lat, lon]; centre(lat, lon, 6); });

// --- sharing: the same store and passphrase as the passport page ---
const note = text => { $("sync").textContent = `⇄ ${text}`; };
async function sync() {
  if (!pass) return note("Sync phones");
  if (syncing) { again = true; return; }
  syncing = true;
  note("Syncing…");
  try {
    const res = await fetch("api/sync", { method: "POST", body: JSON.stringify({ pubs }),
      headers: { Authorization: `Bearer ${encodeURIComponent(pass)}` } });
    if (res.ok) {
      for (const [id, p] of Object.entries((await res.json()).pubs)) {
        if (!pubs[id] || p.at >= pubs[id].at) pubs[id] = p;
      }
      save(PUBS, pubs);
      refresh();
      note(`Synced ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`);
    } else {
      note({ 401: "Wrong passphrase", 429: "Too many tries, wait 10 minutes", 503: "Sync not set up yet" }[res.status] || "Sync failed");
    }
  } catch { note("Offline, will sync later"); }
  syncing = false;
  if (again) { again = false; sync(); }
}
$("sync").onclick = () => {
  const dialog = $("ask");
  $("pass").value = pass;
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "ok") return;
    pass = $("pass").value.trim();
    save(PASS, { value: pass });
    sync();
  };
  dialog.showModal();
};
addEventListener("online", sync);
addEventListener("resize", () => { if (drawing) { clamp(); paint(); } });
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });

async function start() {
  refresh();
  sync();
  try {
    const d = await (await fetch("maps/central.json")).json();
    for (const layer of ["green", "water", "river", "boundary", "major", "rail"]) {
      d[layer] = (d[layer] || []).map(a => ({ a, b: bounds(a) }));
    }
    d.width = 4000;
    drawing = d;
    view = { x: 0, y: 0, z: fit() };
    const [w, h] = size();
    view.x = (d.width - w / view.z) / 2;
    view.y = (units().height - h / view.z) / 2;
    paint();
  } catch { $("hint").hidden = false; $("hint").textContent = "The map isn't available yet."; }
}
start();
