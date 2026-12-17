"use strict";
const KEY = "dwc-2027-ticks";
const RATINGS = "dwc-2027-ratings"; // kept apart, so an accidental untick keeps the stars
const STAMPS = "dwc-2027-stamps"; // when each tick or rating last changed, to settle who is newer
const PASS = "dwc-2027-pass";
const W = 390, H = 500, M = 111320;
const deck = document.getElementById("deck");
const jump = document.getElementById("jump");
let ticks = load(KEY), ratings = load(RATINGS), taps = [], cards = [], here = null;
let stamps = load(STAMPS), pass = load(PASS).value || "";
let syncNote = "", syncing = false, again = false, timer;

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { alert("This browser is not saving ticks (private mode?)."); }
}

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}

async function start() {
  taps = await (await fetch("taprooms.json")).json();
  const areas = new Map();
  for (const t of taps) {
    if (!areas.has(t.slug)) areas.set(t.slug, { slug: t.slug, title: t.area, taps: [] });
    areas.get(t.slug).taps.push(t);
  }
  // West to east, so that swiping moves roughly across the city.
  const mean = a => a.taps.reduce((s, t) => s + t.lon, 0) / a.taps.length;
  const sorted = [...areas.values()].sort((a, b) => mean(a) - mean(b));
  cards = [{ slug: "all", title: "All London", taps, overview: true }, ...sorted];
  cards.forEach(build);
  const seen = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) show(cards[+e.target.dataset.i]);
  }, { root: deck, rootMargin: "0px 50%" });
  cards.forEach(c => seen.observe(c.section));
  refresh();
  sync();
}

function build(card, i) {
  card.canvas = el("canvas");
  card.count = el("p");
  card.items = new Map();
  const list = el("ol");
  card.taps.forEach((t, n) => {
    const tick = el("button", { textContent: "✓", ariaLabel: `Tick ${t.name}` });
    tick.onclick = () => toggle(t.id);
    const go = el("a", { textContent: "go", target: "_blank", rel: "noopener noreferrer",
      href: `https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lon}` });
    const stars = el("div", { className: "stars", role: "group", ariaLabel: `Rating for ${t.name}` });
    for (let s = 1; s <= 5; s++) {
      const star = el("button", { textContent: "★", ariaLabel: `${s} of 5 stars` });
      star.onclick = () => rate(t.id, s);
      stars.append(star);
    }
    const li = el("li", {}, el("b", { textContent: n + 1 }), el("span", { textContent: t.name }), stars, go, tick);
    card.items.set(t.id, li);
    list.append(li);
  });
  const credit = el("div", { className: "credit", textContent: "© OpenStreetMap contributors" });
  const head = el("header", {}, el("h1", { textContent: card.title }), card.count);
  if (card.overview) head.append(el("button", { className: "sync", onclick: askPass }),
    el("a", { className: "sync", href: "others.html", textContent: "Other pubs →" }));
  card.section = el("section", {}, el("div", { className: "frame" }, head, card.canvas, credit), list);
  card.section.dataset.i = i;
  deck.append(card.section);
  jump.append(el("option", { value: i, textContent: card.title }));
  card.canvas.onclick = ev => tapMap(card, ev);
}

function toggle(id) {
  if (ticks[id]) delete ticks[id];
  else ticks[id] = new Date().toISOString().slice(0, 10);
  save(KEY, ticks);
  changed("t", id);
}

// Tapping the current rating again clears it.
function rate(id, stars) {
  if (ratings[id] === stars) delete ratings[id];
  else ratings[id] = stars;
  save(RATINGS, ratings);
  changed("r", id);
}

function changed(field, id) {
  stamps[`${field}:${id}`] = Date.now();
  save(STAMPS, stamps);
  refresh();
  clearTimeout(timer);
  timer = setTimeout(sync, 500);
}

// Ticks made before syncing existed have no stamp; time 1 lets anything newer win.
const stamp = (field, id, value) => stamps[`${field}:${id}`] || (value ? 1 : 0);

// Send everything this phone knows, then take back the merged copy. It is tiny.
async function sync() {
  if (!pass || !taps.length) return note(pass ? "" : "Sync phones");
  if (syncing) { again = true; return; }
  syncing = true;
  note("Syncing…");
  const changes = {};
  for (const { id } of taps) {
    const t = stamp("t", id, ticks[id]), r = stamp("r", id, ratings[id]);
    if (t || r) changes[id] = { ...(t && { t: [ticks[id] || null, t] }), ...(r && { r: [ratings[id] || 0, r] }) };
  }
  try {
    const res = await fetch("api/sync", { method: "POST", body: JSON.stringify({ changes }),
      headers: { Authorization: `Bearer ${encodeURIComponent(pass)}` } });
    if (res.ok) {
      apply((await res.json()).state);
      note(`Synced ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`);
    } else {
      note({ 401: "Wrong passphrase", 429: "Too many tries, wait 10 minutes", 503: "Sync not set up yet" }[res.status] || "Sync failed");
    }
  } catch { note("Offline, will sync later"); }
  syncing = false;
  if (again) { again = false; sync(); }
}

function apply(state) {
  for (const [id, entry] of Object.entries(state)) {
    for (const [field, target] of [["t", ticks], ["r", ratings]]) {
      if (!entry[field]) continue;
      const [value, at] = entry[field];
      if (at < stamp(field, id, target[id])) continue; // changed here while the request was out
      if (value) target[id] = value;
      else delete target[id];
      stamps[`${field}:${id}`] = at;
    }
  }
  save(KEY, ticks);
  save(RATINGS, ratings);
  save(STAMPS, stamps);
  refresh();
}

function note(text) {
  syncNote = text || syncNote;
  const button = document.querySelector("button.sync");
  if (button) button.textContent = `⇄ ${syncNote}`;
}

function askPass() {
  const dialog = document.getElementById("ask"), input = document.getElementById("pass");
  input.value = pass;
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "ok") return;
    pass = input.value.trim();
    save(PASS, { value: pass });
    sync();
  };
  dialog.showModal();
}

function refresh() {
  for (const [i, card] of cards.entries()) {
    const done = card.taps.filter(t => ticks[t.id]).length;
    card.count.textContent = `${done} of ${card.taps.length} stamped`;
    jump.options[i].textContent = `${card.title} · ${done}/${card.taps.length}`;
    for (const [id, li] of card.items) {
      li.classList.toggle("done", !!ticks[id]);
      li.querySelector(".stars").classList.toggle("rated", id in ratings);
      li.querySelectorAll(".stars button").forEach((b, n) => {
        const on = n < (ratings[id] || 0);
        b.classList.toggle("on", on);
        b.ariaPressed = String(on);
      });
    }
    if (card.drawing !== undefined) draw(card);
  }
}

async function show(card) {
  if (card.drawing !== undefined) return;
  card.drawing = null;
  draw(card);
  try {
    const r = await fetch(`maps/${card.slug}.json`);
    if (r.ok) card.drawing = await r.json();
  } catch { /* offline or not built yet: pins still draw on plain paper */ }
  draw(card);
}

// Bounds used to place pins: the drawing's own, or one fitted to the pins.
function frame(card) {
  if (card.drawing) return card.drawing.box;
  const pts = card.overview ? card.taps.filter(t => t.lon > -0.7) : card.taps;
  const lats = pts.map(t => t.lat), lons = pts.map(t => t.lon);
  const lat = (Math.min(...lats) + Math.max(...lats)) / 2, lon = (Math.min(...lons) + Math.max(...lons)) / 2;
  const k = Math.cos(lat * Math.PI / 180);
  const h = Math.max((Math.max(...lats) - Math.min(...lats)) * M * 1.3,
    (Math.max(...lons) - Math.min(...lons)) * M * k * 1.3 * H / W, 700);
  const dLat = h / 2 / M, dLon = h * W / H / 2 / M / k;
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

function projector([s, w, n, e]) {
  return (lat, lon) => [(lon - w) / (e - w) * W, (n - lat) / (n - s) * H];
}

function draw(card) {
  const c = card.canvas, dpr = Math.min(devicePixelRatio || 1, 3);
  c.width = W * dpr; c.height = H * dpr;
  const g = c.getContext("2d");
  g.scale(dpr, dpr);
  g.fillStyle = "#f3ead3"; g.fillRect(0, 0, W, H);
  g.lineCap = g.lineJoin = "round";
  if (card.drawing) drawMap(g, card.drawing);
  drawPins(g, card);
}

function drawMap(g, d) {
  const u = W / 1000;
  const path = a => {
    g.beginPath();
    g.moveTo(a[0] * u, a[1] * u);
    for (let i = 2; i < a.length; i += 2) g.lineTo(a[i] * u, a[i + 1] * u);
  };
  const fill = (list, colour, edge) => list.forEach(a => {
    path(a); g.fillStyle = colour; g.fill();
    if (edge) { g.strokeStyle = edge; g.lineWidth = .45; g.stroke(); }
  });
  const stroke = (list, colour, width) => list.forEach(a => {
    path(a); g.strokeStyle = colour; g.lineWidth = width; g.stroke();
  });
  const far = d.level !== "street";
  fill(d.green, "#c5cf9f", "#7d8a5a");
  fill(d.water, "#a9c6c4");
  if (d.level === "overview") {
    // Banks first, then water, so that the joins between segments do not show.
    const lea = d.tributary || [];
    stroke(lea, "#6f9a9b", 3); stroke(d.river, "#6f9a9b", 7.5);
    stroke(lea, "#a9c6c4", 1.8); stroke(d.river, "#a9c6c4", 6);
  } else {
    stroke(d.river, "#a9c6c4", 7);
  }
  // Greater London: a soft band with a dot-and-dash line, beneath buildings and roads.
  const edge = d.boundary || [];
  g.globalAlpha = .3; stroke(edge, "#b5654d", far ? 5 : 9); g.globalAlpha = 1;
  g.setLineDash([7, 3, 1.5, 3]); stroke(edge, "#8e4a38", 1.3); g.setLineDash([]);
  fill(d.building, "#dcab93", "#8c5a49");
  // Street maps cover 700 m to 2.4 km, so road widths shrink as the map takes in more ground.
  const metres = (d.box[2] - d.box[0]) * 111320;
  const k = far ? 1 : Math.max(.5, Math.min(1, 1100 / metres));
  const roads = [[d.lane, far ? 1 : 3 * k], [d.street, far ? 2 : 6 * k], [d.major, far ? 3.5 : 10 * k]];
  if (d.level === "overview") {
    stroke(d.major, "#cdbf9f", .6); // faint roads, so that the river and the pins stand out
  } else {
    for (const [list, w] of roads) stroke(list, "#5a4a3a", w + (far ? .8 : 1.4 * k));
    for (const [list, w] of roads) stroke(list, "#fdf8e8", w);
  }
  // One slim dashed line per track: keeps the viaducts visible without swamping the page.
  stroke(d.rail, "#3b3128", 1.6);
  g.setLineDash([3, 3]); stroke(d.rail, "#f3ead3", .7); g.setLineDash([]);
  g.font = "italic 9px Georgia, serif"; g.textAlign = "center"; g.textBaseline = "middle";
  for (const [label, x, y, angle] of d.names) {
    let a = angle;
    if (a > Math.PI / 2) a -= Math.PI;
    if (a < -Math.PI / 2) a += Math.PI;
    g.save(); g.translate(x * u, y * u); g.rotate(a);
    g.strokeStyle = "#f3ead3"; g.lineWidth = 2.5; g.strokeText(label, 0, 0);
    g.fillStyle = "#3b3128"; g.fillText(label, 0, 0);
    g.restore();
  }
}

function drawPins(g, card) {
  const at = projector(frame(card));
  const r = card.overview ? 4.5 : 11, gap = r * 2 + 1;
  const pins = card.taps.map((t, i) => {
    const [x, y] = at(t.lat, t.lon);
    return { id: t.id, n: i + 1, x, y, ox: x, oy: y };
  });
  // Push overlapping pins apart; a leader line keeps the true spot.
  if (!card.overview) {
    for (let it = 0; it < 200; it++) {
      for (let i = 0; i < pins.length; i++) for (let j = i + 1; j < pins.length; j++) {
        const a = pins[i], b = pins[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= gap) continue;
        if (!dist) { dx = 1; dy = 0; } else { dx /= dist; dy /= dist; }
        const push = (gap - dist) / 2;
        a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push;
      }
    }
  }
  card.pins = pins;
  g.textAlign = "center"; g.textBaseline = "middle";
  for (const p of pins) {
    const done = !!ticks[p.id];
    if (!card.overview) {
      g.beginPath(); g.moveTo(p.ox, p.oy); g.lineTo(p.x, p.y);
      g.strokeStyle = "#2b2118"; g.lineWidth = 1; g.stroke();
    }
    g.beginPath(); g.arc(p.x, p.y, r, 0, 7);
    g.fillStyle = done ? "#1f3d63" : "#fdf8e8"; g.fill();
    g.strokeStyle = done ? "#1f3d63" : "#8e2f22"; g.lineWidth = card.overview ? 1.5 : 2; g.stroke();
    if (card.overview) continue;
    if (done) { // stamp ring, number stays readable
      g.beginPath(); g.arc(p.x, p.y, r - 3, 0, 7); g.strokeStyle = "#fdf8e8"; g.lineWidth = 1; g.stroke();
    }
    g.fillStyle = done ? "#fdf8e8" : "#8e2f22"; g.font = "bold 10px Georgia, serif";
    g.fillText(p.n, p.x, p.y + .5);
  }
  if (here) {
    const [x, y] = at(here[0], here[1]);
    g.beginPath(); g.arc(x, y, 6, 0, 7); g.fillStyle = "#2f7de1"; g.fill();
    g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke();
  }
}

// Tapping a pin highlights its row; ticking is only done from the list, to avoid accidents.
function tapMap(card, ev) {
  const box = card.canvas.getBoundingClientRect();
  const x = (ev.clientX - box.left) / box.width * W, y = (ev.clientY - box.top) / box.height * H;
  const near = (card.pins || []).map(p => [Math.hypot(p.x - x, p.y - y), p]).sort((a, b) => a[0] - b[0])[0];
  if (!near || near[0] > 18) return;
  if (card.overview) {
    const slug = taps.find(t => t.id === near[1].id).slug;
    go(cards.findIndex(c => c.slug === slug));
    return;
  }
  const li = card.items.get(near[1].id);
  li.classList.add("lit");
  li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  setTimeout(() => li.classList.remove("lit"), 1500);
}

const current = () => Math.round(deck.scrollLeft / deck.clientWidth);
function go(i) {
  i = Math.max(0, Math.min(cards.length - 1, i));
  deck.scrollTo({ left: i * deck.clientWidth });
  jump.value = i;
}
deck.addEventListener("scroll", () => { jump.value = current(); }, { passive: true });
jump.onchange = () => go(+jump.value);
document.getElementById("prev").onclick = () => go(current() - 1);
document.getElementById("next").onclick = () => go(current() + 1);
document.getElementById("locate").onclick = () => {
  if (!navigator.geolocation) return alert("No location on this device.");
  // The position stays in this page; it is never stored or sent anywhere.
  navigator.geolocation.getCurrentPosition(pos => {
    here = [pos.coords.latitude, pos.coords.longitude];
    refresh();
  }, () => alert("Couldn't get your location."));
};

start();
addEventListener("online", sync);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
