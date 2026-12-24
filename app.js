// Northern line live map for phones. Talks to TfL directly, so it works
// anywhere with signal and doesn't need the Raspberry Pi.
"use strict";
const NS = "http://www.w3.org/2000/svg";
const TFL = "https://api.tfl.gov.uk";
const ARRIVALS_EVERY = 20;   // seconds between asking TfL for trains
const STATUS_EVERY = 60;     // seconds between asking TfL for line status
const DRAW_EVERY = 5;        // trains glide between TfL updates
const STALE_SECONDS = 240;   // hide trains and line status after 4 minutes without fresh data
const TFL_TIMEOUT = 15;      // give up on a request after this many seconds
const BOARD_ROWS = 4;        // trains per board (per platform at Camden, Euston, Kennington)
const FIRST_TRAIN = "05:30", FIRST_TRAIN_SUNDAY = "07:00";

const HOME_STATION = "Kentish Town", HOME_DIRECTION = "south";   // the board when the app opens
const HOME_AFTER = 300;      // back to that after this many seconds in the background

const params = new URLSearchParams(location.search);
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
};
const settings = {
  key: store.get("tflKey", ""),
  demo: params.get("demo") === "1" || store.get("demo", "0") === "1",
  station: params.get("station") || HOME_STATION,       // always starts here, whatever was picked last time
  direction: params.get("direction") || HOME_DIRECTION,
};
const sim = settings.demo ? params.get("sim") : null;   // ?sim=closed|stale|disruption|disruptions, demo only

let layout = null;
const stations = {};
// statusAt = when TfL last gave us the line status; statusFailed = the latest try didn't work.
const data = {arrivals: [], fetchedAt: 0, status: null, disruptions: [], error: null, statusAt: 0, statusFailed: false};
// Remembered between redraws: typical station-to-station times, and where each
// train was last drawn so it waits rather than jumping backwards.
const trainMemory = {};

function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}
function html(tag, attrs, parent, text) {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text !== undefined) e.textContent = text;
  if (parent) parent.appendChild(e);
  return e;
}

// ---- Drawing the map ------------------------------------------------------

// National Rail "Double Arrow" (outline from Simple Icons, CC0), in rail red.
const NR_PATH = "M6.195 6.158l6.076 2.794H2.835v1.884h9.499l-4.616 2.246H2.835v1.868h4.883" +
  "l5.778 2.795h4.333l-6.092-2.795h9.469v-1.868h-9.453l4.616-2.246h4.837V8.952h-4.868" +
  "l-5.777-2.794H6.195Z";

// Width of the coloured line tags (and National Rail symbol) after a name.
function tagsWidth(conn) {
  const lines = conn.filter(l => l !== "nr");
  const cols = lines.length > 2 ? Math.ceil(lines.length / 2) : lines.length;
  return (cols ? 5 + cols * 9 : 0) + (conn.includes("nr") ? 18 : 0);
}
function drawTags(g, conn, x0) {
  let x = x0;
  const lines = conn.filter(l => l !== "nr");
  const stack = lines.length > 2;
  if (lines.length) x += 5;
  lines.forEach((line, i) => {
    const row = stack ? i % 2 : 0;
    el("rect", {x, y: stack ? -10 + row * 5.5 : -6.5, width: 8, height: 4.5, fill: layout.lineColours[line]}, g);
    if (!stack || row === 1 || i === lines.length - 1) x += 9;
  });
  if (conn.includes("nr")) {
    const n = el("g", {transform: `translate(${x + 9},-4.6) scale(0.9) translate(-11.98,-11.95)`}, g);
    el("path", {class: "nr", d: NR_PATH}, n);
  }
}

async function drawMap() {
  try { await document.fonts.load('13px "Metropolitan Line"'); } catch (e) {}
  const svg = document.getElementById("map");
  svg.setAttribute("viewBox", `0 0 ${layout.width} ${layout.height}`);
  const tracks = el("g", {}, svg), ticks = el("g", {}, svg), labels = el("g", {}, svg);
  el("g", {id: "here"}, svg);
  el("g", {id: "trains"}, svg);
  const taps = el("g", {}, svg);
  layout.stations.forEach(s => stations[s.key] = s);
  layout.edges.forEach(e => el("path", {d: e.d, class: "track"}, tracks));
  layout.links.forEach(([a, b]) => {
    const p = stations[a], q = stations[b];
    el("line", {x1: p.x, y1: p.y, x2: q.x, y2: q.y, stroke: "var(--ink)", "stroke-width": 10}, ticks);
  });

  layout.stations.forEach(s => {
    const right = s.label !== "left";
    if (s.interchange) el("circle", {cx: s.x, cy: s.y, r: 5.8, class: "ichange"}, ticks);
    else if (s.terminus) el("line", {x1: s.x - 8, y1: s.y, x2: s.x + 8, y2: s.y, class: "tick"}, ticks);
    else el("line", {x1: s.x, y1: s.y, x2: s.x + (right ? 8 : -8), y2: s.y, class: "tick"}, ticks);
    if (s.label === "none") return;

    // Names read across. On the left, the line tags sit between the name and the line.
    const gap = 20;
    const conn = s.connections || [];
    const g = el("g", {class: "station", "data-name": s.name}, labels);
    const name = el("g", {}, g), tags = el("g", {}, g);
    const box = el("rect", {class: "home-box", x: -5, y: -8.5, height: 17.5, rx: 2.5}, name);
    const t = el("text", {class: "label", y: 4.5}, name);
    t.textContent = s.short || s.name;
    const w = t.getComputedTextLength();
    const tw = tagsWidth(conn);
    box.setAttribute("width", w + 10);
    // When boxed, move things a little to keep the box clear of the trains and tags.
    name.style.setProperty("--nudge", right ? "4px" : tw ? "-8px" : "-4px");
    tags.style.setProperty("--nudge", !right ? "0px" : conn[0] === "nr" ? "12px" : "8px");
    if (right) {
      g.setAttribute("transform", `translate(${s.x + gap},${s.y})`);
      drawTags(tags, conn, w);
    } else {
      g.setAttribute("transform", `translate(${s.x - gap - tw - w},${s.y})`);
      drawTags(tags, conn, w);
    }
    // A generous invisible box, so a station is easy to tap.
    const x0 = right ? s.x - 10 : s.x - gap - tw - w - 4;
    const r = el("rect", {class: "tap", x: x0, y: s.y - 12, width: w + tw + gap + 14, height: 24}, taps);
    r.addEventListener("click", () => pickStation(s.name));
  });
  markBoardStation();
}

// ---- Trains -----------------------------------------------------------------

const DEST = {
  "high barnet":    {colour: "#35c3ff", name: "High Barnet"},
  "edgware":        {colour: "#ff6fae", name: "Edgware"},
  "mill hill east": {colour: "#b28cff", name: "Mill Hill East"},
  "morden":         {colour: "#ffb000", name: "Morden"},
  "battersea":      {colour: "#4fdc84", name: "Battersea"},
  "kennington":     {colour: "#ff7043", name: "Kennington"},
};
const EXTRA_COLOURS = ["#ffe14d", "#f0f0f0", "#ff8a8a", "#a8f0ff"];
const MAIN_ROUTES = [
  ["high barnet", "bank"], ["high barnet", "cx"], ["edgware", "bank"], ["edgware", "cx"],
  ["mill hill east", "cx"], ["morden", "bank"], ["morden", "cx"], ["battersea", "cx"], ["kennington", "cx"],
];
const ARROW = "M8,0 L-7,-6.5 L-3.5,0 L-7,6.5 Z";

function destInfo(t) {
  if (DEST[t.terminus]) return DEST[t.terminus];
  const name = (t.destination || "Other").replace(" Underground Station", "");
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return {colour: EXTRA_COLOURS[h % EXTRA_COLOURS.length], name};
}

function arrow(parent, colour, hollow, rotate) {
  const tf = `rotate(${rotate})`;
  const p = el("path", {d: ARROW, transform: tf}, parent);
  p.style.fill = colour;
  if (hollow) el("path", {d: ARROW, class: "hole", transform: tf + " translate(-1.8,0) scale(0.36)"}, parent);
}

const drawn = {};
function drawTrains(list, stale) {
  const layer = document.getElementById("trains");
  layer.classList.toggle("stale", stale);
  const seen = new Set();
  list.forEach(t => {
    seen.add(t.id);
    const look = destInfo(t).colour + (t.via === "cx" ? "o" : "") + t.dir;
    // Northbound trains run just left of the line, southbound just right.
    const x = t.x + (t.dir === "north" ? -9 : 9);
    let g = drawn[t.id];
    if (g && g.dataset.look !== look) { g.remove(); g = null; }
    if (!g) {
      g = el("g", {class: "train"});
      g.dataset.look = look;
      arrow(g, destInfo(t).colour, t.via === "cx", t.dir === "north" ? -90 : 90);
      g.style.transform = `translate(${x}px,${t.y}px)`;
      layer.appendChild(g);
      drawn[t.id] = g;
    }
    g.style.transform = `translate(${x}px,${t.y}px)`;
  });
  for (const id in drawn) if (!seen.has(id)) { drawn[id].remove(); delete drawn[id]; }
}

let keyId = null;
function drawKey(list) {
  const groups = new Map();
  const add = (k, info, via) => {
    if (!groups.has(info.name)) groups.set(info.name, {info, vias: []});
    const g = groups.get(info.name);
    if (!g.vias.includes(via)) g.vias.push(via);
  };
  MAIN_ROUTES.forEach(([k, via]) => add(k, DEST[k], via));
  list.forEach(t => add(t.terminus, destInfo(t), t.via));
  const id = JSON.stringify([...groups.values()].map(g => [g.info.name, g.vias]));
  if (id === keyId) return;
  keyId = id;
  const key = document.getElementById("key");
  key.innerHTML = "";
  groups.forEach(({info, vias}) => {
    html("span", {class: "dest"}, key, "To " + info.name);
    const v = html("span", {class: "vias"}, key);
    vias.forEach(via => {
      const s = html("span", {}, v);
      const svg = el("svg", {width: 18, height: 18, viewBox: "-9 -9 18 18"}, s);
      svg.classList.add("key");
      arrow(svg, info.colour, via === "cx", 90);
      s.appendChild(document.createTextNode(via === "bank" ? "via Bank" : via === "cx" ? "via Charing X" : "other"));
    });
  });
  html("span", {class: "note"}, key,
       "Solid arrow: via Bank. Open arrow: via Charing Cross. Trains left of the line head north, right of it south.");
}

// ---- Departure board ----------------------------------------------------------

function pickStation(name) {
  settings.station = name;
  markBoardStation();
  render();
  document.getElementById("board").scrollIntoView({behavior: "smooth", block: "center"});
}
function markBoardStation() {
  document.querySelectorAll(".station").forEach(t => t.classList.toggle("picked", t.dataset.name === settings.station));
  const here = document.getElementById("here");
  if (!here) return;
  here.innerHTML = "";
  layout.stations.filter(s => s.name === settings.station).forEach(s =>
    el("circle", {cx: s.x, cy: s.y, r: 10, class: "here"}, here));
}

// Names for the separate platform boards at Camden Town, Euston and Kennington.
const PLATFORM_NAMES = {
  edgware: "Edgware branch platform", barnet: "High Barnet branch platform",
  bank: "Bank branch platform", cx: "Charing Cross branch platform",
};

function drawBoard(rows, state) {
  document.getElementById("board-station").textContent = settings.station;
  document.getElementById("board-dir").textContent =
    (settings.direction === "north" ? "Northbound" : "Southbound") + " ⇅";
  const box = document.getElementById("board-rows");
  box.innerHTML = "";
  let ol = html("ol", {}, box);
  const line = (a, b, cls) => {
    const li = html("li", cls ? {class: cls} : {}, ol);
    html("span", {}, li, a);
    if (b) html("span", {}, li, b);
  };
  const list = items => items.forEach((d, i) => {
    const dest = d.destination.replace(" Power Station", "") + (d.via ? ` via ${d.via}` : "");
    line(`${i + 1} ${dest}`, d.seconds < 60 ? "due" : `${d.minutes} min`);
  });
  if (state.closed) { line("Service closed", "", "empty"); line(`First train about ${state.firstTrain}`, "", "empty"); return; }
  if (state.stale) { line("No live train data", "", "empty"); line("Retrying…", "", "empty"); return; }
  const groups = Trains.splitGroups(settings.station);
  if (!groups) {
    if (!rows.length) line(state.loading ? "Loading…" : "No trains listed right now", "", "empty");
    list(rows);
    return;
  }
  // One board per platform pair.
  box.removeChild(ol);
  groups.forEach(g => {
    html("h3", {class: "platform"}, box, PLATFORM_NAMES[g]);
    ol = html("ol", {}, box);
    const mine = rows.filter(d => d.group === g);
    if (!mine.length) line(state.loading ? "Loading…" : "No trains listed right now", "", "empty");
    list(mine);
  });
}

// ---- Status, closures, disruptions ----------------------------------------------

function londonNow() {
  const parts = new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/London", hour: "2-digit", minute: "2-digit",
    weekday: "short", hour12: false}).formatToParts(new Date());
  const get = t => parts.find(p => p.type === t).value;
  return {mins: (+get("hour") % 24) * 60 + +get("minute"), sunday: get("weekday") === "Sun"};
}
const hhmmToMins = s => +s.split(":")[0] * 60 + +s.split(":")[1];
function closedInfo(haveTrains, status) {
  const now = londonNow();
  const first = now.sunday ? FIRST_TRAIN_SUNDAY : FIRST_TRAIN;
  const overnight = now.mins >= 30 && now.mins < hhmmToMins(first);
  const closed = (status || "").toLowerCase() === "service closed" || (overnight && !haveTrains);
  return {closed: closed && !haveTrains, firstTrain: first};
}
function cleanReason(text) {
  text = (text || "").replace(/^\s*northern line\s*:\s*/i, "").trim();
  if (text && text === text.toUpperCase()) text = text.charAt(0) + text.slice(1).toLowerCase();
  return text.split(/\s+/).join(" ");
}
function disruptionsFrom(statuses) {
  const out = [], seen = new Set();
  for (const st of statuses || []) {
    const sev = st.statusSeverityDescription || "";
    if (["good service", "service closed", ""].includes(sev.toLowerCase())) continue;
    const reason = cleanReason(st.reason);
    if (!seen.has(sev + "|" + reason)) { seen.add(sev + "|" + reason); out.push({severity: sev, reason}); }
  }
  return out;
}
const hhmm = sec => new Date(sec * 1000).toLocaleTimeString("en-GB",
  {hour: "2-digit", minute: "2-digit", timeZone: "Europe/London"});

// ---- Talking to TfL -------------------------------------------------------------

async function tfl(path) {
  const url = TFL + path + (settings.key ? "?app_key=" + encodeURIComponent(settings.key) : "");
  // Without a time limit, one request that never finishes would stop all later updates.
  const r = await fetch(url, {cache: "no-store", signal: AbortSignal.timeout(TFL_TIMEOUT * 1000)});
  if (!r.ok) throw new Error(r.status === 429 ? "TfL is busy (too many requests)" : `TfL error ${r.status}`);
  return r.json();
}

let nextArrivals = 0, nextStatus = 0, busy = false;
async function refresh(force) {
  if (document.hidden) return;
  if (busy) return render();
  const now = Date.now() / 1000;
  busy = true;
  try {
    if (settings.demo) {
      data.arrivals = Demo.arrivals(layout, now);
      data.fetchedAt = data.statusAt = now; data.status = "Demo mode"; data.error = null; data.disruptions = [];
    } else {
      if (force || now >= nextArrivals) {
        try {
          data.arrivals = await tfl("/Line/northern/Arrivals");
          data.fetchedAt = Date.now() / 1000; data.error = null;
          nextArrivals = now + ARRIVALS_EVERY;
        } catch (e) {
          data.error = navigator.onLine === false ? "No internet connection" : (e.message || "Can't reach TfL");
          nextArrivals = now + 10;
        }
      }
      if (force || now >= nextStatus) {
        try {
          const st = (await tfl("/Line/northern/Status"))[0].lineStatuses;
          data.disruptions = disruptionsFrom(st);
          // TfL can list several statuses at once: a problem outranks Good Service.
          data.status = data.disruptions.length ? data.disruptions[0].severity : st[0].statusSeverityDescription;
          data.statusAt = Date.now() / 1000; data.statusFailed = false;
          nextStatus = now + STATUS_EVERY;
        } catch (e) {
          data.statusFailed = true;
          nextStatus = now + 10;
        }
      }
    }
  } finally { busy = false; }
  render();
}

function render() {
  if (!layout) return;
  const now = Date.now() / 1000;
  let arrivals = data.arrivals, fetchedAt = data.fetchedAt, status = data.status;
  let disruptions = data.disruptions, error = data.error;
  // An old "Good Service" is worse than none, so don't keep showing it.
  if (now - data.statusAt > STALE_SECONDS) { status = null; disruptions = []; }
  if (sim === "closed") { arrivals = []; status = "Service Closed"; }
  if (sim === "stale") { fetchedAt -= 600; error = "TfL not responding"; }
  if (sim === "disruption" || sim === "disruptions") {
    status = "Minor Delays";
    disruptions = [{severity: "Minor Delays", reason: "Minor delays between Camden Town and Kennington via " +
      "Charing Cross due to an earlier signal failure at Euston. Good service on the rest of the line."}];
    if (sim === "disruptions") disruptions.push(
      {severity: "Part Closure", reason: "No service between Kennington and Battersea Power Station this weekend " +
        "due to planned engineering work. Replacement buses operate."},
      {severity: "Special Service", reason: "Trains are not stopping at Mornington Crescent."});
  }
  const loading = !fetchedAt && !error;
  const elapsed = Math.max(0, Math.min(now - fetchedAt, 90));
  const list = Trains.positions(arrivals, elapsed, data.fetchedAt, trainMemory);
  const night = closedInfo(list.length > 0, status);
  const stale = !loading && !night.closed && now - fetchedAt > STALE_SECONDS;

  drawTrains(list, stale);
  drawKey(list);
  drawBoard(Trains.departures(arrivals, settings.station, settings.direction, elapsed, BOARD_ROWS, data.fetchedAt, true),
            {closed: night.closed, firstTrain: night.firstTrain, stale, loading});

  const st = document.getElementById("status");
  st.textContent = loading ? "Loading…" : (status || (data.statusFailed ? "Status unavailable" : "…"));
  st.classList.toggle("bad", status ? !/good service|demo/i.test(status) : !loading && data.statusFailed);

  const notice = document.getElementById("notice");
  notice.hidden = !(night.closed || stale);
  notice.innerHTML = "";
  if (night.closed) {
    notice.textContent = "Service closed for the night";
    html("small", {}, notice, `First trains from about ${night.firstTrain}`);
  } else if (stale) {
    notice.textContent = error && /internet/.test(error) ? "No internet connection" : "Live train data unavailable";
    html("small", {}, notice, fetchedAt ? `Last update ${hhmm(fetchedAt)} · retrying` : "Can't reach TfL · retrying");
  }

  drawDisruptions(night.closed || stale ? [] : disruptions || []);

  let info = night.closed || stale || loading ? "" : `${list.length} trains`;
  if (settings.demo) info += " · demo data";
  else if (fetchedAt && !stale) info += ` · updated ${hhmm(fetchedAt)}`;
  if (error && !stale && !settings.demo) info += " · data delayed";
  document.getElementById("info").textContent = info;
}

// Several messages share one card, side by side: it moves on to the next by itself,
// and can be swiped. A single message just sits still.
let shownDisruptions = "", slideTimer = null;
function drawDisruptions(list) {
  const same = JSON.stringify(list);
  if (same === shownDisruptions) return;   // redrawing would jump back to the first message
  shownDisruptions = same;
  clearTimeout(slideTimer);
  const card = document.getElementById("disruption");
  card.hidden = !list.length;
  card.innerHTML = "";
  const slides = html("div", {class: "slides"}, card);
  list.forEach(d => { const p = html("p", {}, slides); html("b", {}, p, "⚠ " + d.severity); p.append(d.reason || ""); });
  if (list.length < 2) return;

  const dots = html("div", {class: "dots", "aria-hidden": "true"}, card);
  list.forEach(() => html("i", {}, dots));
  const current = () => Math.round(slides.scrollLeft / (slides.clientWidth || 1));
  const mark = () => [...dots.children].forEach((dot, i) => dot.classList.toggle("on", i === current()));
  // Long enough to read each message: at least 6 seconds, more for long ones.
  const readingTime = () => {
    const d = list[current()] || list[0];
    return Math.max(6, 2 + (d.severity + d.reason).length / 15) * 1000;
  };
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;   // then swipe only
  const wait = ms => {
    clearTimeout(slideTimer);
    if (!still) slideTimer = setTimeout(next, ms);
  };
  const next = () => {
    const to = (current() + 1) % list.length;
    if (!document.hidden) slides.scrollTo({left: to * slides.clientWidth, behavior: "smooth"});
    wait(1000 + readingTime());
  };
  slides.addEventListener("scroll", () => { mark(); wait(readingTime()); }, {passive: true});
  slides.addEventListener("touchstart", () => clearTimeout(slideTimer), {passive: true});   // hold to keep reading
  for (const e of ["touchend", "touchcancel"]) slides.addEventListener(e, () => wait(readingTime()), {passive: true});
  mark();
  wait(readingTime());
}

// ---- Settings -------------------------------------------------------------------

function setupControls() {
  document.getElementById("board-dir").addEventListener("click", () => {
    settings.direction = settings.direction === "north" ? "south" : "north";
    render();
  });
  const dlg = document.getElementById("settings");
  document.getElementById("open-settings").addEventListener("click", () => {
    document.getElementById("app-key").value = settings.key;
    document.getElementById("demo").checked = settings.demo;
    dlg.showModal();
  });
  dlg.addEventListener("close", () => {
    if (dlg.returnValue !== "save") return;
    settings.key = document.getElementById("app-key").value.trim();
    settings.demo = document.getElementById("demo").checked;
    store.set("tflKey", settings.key);
    store.set("demo", settings.demo ? "1" : "0");
    data.fetchedAt = 0; data.arrivals = [];
    refresh(true);
  });
}

function tick() {
  document.getElementById("clock").textContent = new Date().toLocaleTimeString("en-GB",
    {hour: "2-digit", minute: "2-digit", timeZone: "Europe/London"});
}

async function start() {
  tick(); setInterval(tick, 1000);
  setupControls();
  layout = await (await fetch("layout.json", {cache: "no-cache"})).json();
  Trains.setLayout(layout);
  await drawMap();
  render();
  refresh(true);
  setInterval(() => refresh(false).catch(() => {}), DRAW_EVERY * 1000);
  // Phones pause pages in the background: catch up as soon as it's opened again.
  // After a while away, that counts as opening it afresh: go back to the home board.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > HOME_AFTER * 1000) {
      settings.station = HOME_STATION;
      settings.direction = HOME_DIRECTION;
      markBoardStation();
    }
    refresh(true);
  });
}
start();

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
