// Turns TfL arrival predictions into train positions on the phone map.
// A line-by-line copy of trains.py (the Pi version), so both place trains the
// same way. If you change one, change the other.
(function (root) {
  "use strict";
  const TYPICAL_GAP_SECONDS = 120;
  // Ignore station-to-station times outside this range (odd or missing predictions).
  const MIN_GAP_SECONDS = 40, MAX_GAP_SECONDS = 420;
  // Roughly how long a train stands at each platform. A stretch's time from TfL
  // includes this stop, so the train is drawn waiting at the station first.
  const DWELL_SECONDS = 20;
  // A fresh prediction that puts a train only slightly behind where it was last
  // drawn is treated as "held up": it waits rather than sliding backwards.
  const HOLD_BACK = 0.35;
  const TERMINI = ["high barnet", "edgware", "mill hill east", "morden", "battersea", "kennington"];

  let STATIONS = {}, NEIGHBOURS = {}, BY_NAME = {}, NAMES_LONGEST_FIRST = [], EDGES = {}, BRANCH = {}, NORTH_BRANCH = {};

  function norm(name) {
    let s = name.toLowerCase();
    for (const junk of ["underground station", "(northern line)", "rail station"]) s = s.split(junk).join("");
    s = s.split("&").join("and").split("'").join("").split(".").join("").split("-").join(" ");
    return s.split(/\s+/).filter(Boolean).join(" ");
  }

  function setLayout(layout) {
    STATIONS = {}; NEIGHBOURS = {}; BY_NAME = {}; EDGES = {};
    layout.stations.forEach(s => { STATIONS[s.key] = s; NEIGHBOURS[s.key] = new Set(); });
    layout.edges.forEach(e => {
      NEIGHBOURS[e.a].add(e.b); NEIGHBOURS[e.b].add(e.a);
      EDGES[e.a + "|" + e.b] = e.pts;
    });
    layout.stations.forEach(s => {
      const n = norm(s.name);
      (BY_NAME[n] = BY_NAME[n] || []).push(s.key);
    });
    // Longest first, keeping the original order for equal lengths (as Python's sort does).
    NAMES_LONGEST_FIRST = Object.keys(BY_NAME).map((n, i) => [n, i])
      .sort((p, q) => q[0].length - p[0].length || p[1] - q[1]).map(p => p[0]);
    BRANCH = {cx: new Set(layout.branches.cx), bank: new Set(layout.branches.bank)};
    NORTH_BRANCH = {};
    layout.branches.edgware.forEach(k => NORTH_BRANCH[k] = "edgware");
    layout.branches.barnet.forEach(k => NORTH_BRANCH[k] = "barnet");
    NORTH_BRANCH["mill hill east"] = "barnet";
  }

  function branchHint(text) {
    const t = (text || "").toLowerCase();
    if (t.includes("via bank") || t.endsWith("bank")) return "bank";
    if (t.includes("via cx") || t.includes("charing cross") || t.includes("via charing")) return "cx";
    return null;
  }

  function resolve(name, hint, near) {
    if (!name) return null;
    const keys = BY_NAME[norm(name)];
    if (!keys) return null;
    if (keys.length === 1) return keys[0];
    if (near) for (const k of keys) if (NEIGHBOURS[k].has(near)) return k;
    if (hint) for (const k of keys) if (k.startsWith(hint + ":")) return k;
    return keys[0];
  }

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function findNames(text) {
    const t = norm((text || "").replace(/platform\s*\w+/gi, " "));
    const found = [];
    for (const name of NAMES_LONGEST_FIRST) {
      const re = new RegExp("\\b" + escapeRe(name) + "\\b", "g");
      let m;
      while ((m = re.exec(t))) {
        const s = m.index, e = m.index + m[0].length;
        if (!found.some(([fs, fe]) => s < fe && fs < e)) found.push([s, e, name]);
      }
    }
    return found.sort((p, q) => p[0] - q[0]).map(f => f[2]);
  }

  // A point part-way (0..1) along the track from station a to b, walking the
  // drawn curve by distance so trains move evenly.
  function edgePoint(a, b, frac) {
    if (a === b) return [STATIONS[a].x, STATIONS[a].y];
    let pts = EDGES[a + "|" + b];
    if (!pts) { pts = EDGES[b + "|" + a]; frac = 1 - frac; }
    if (!pts) return [STATIONS[b].x, STATIONS[b].y];
    const seg = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      seg.push(d); total += d;
    }
    let target = total * frac;
    for (let i = 0; i < seg.length; i++) {
      if (target <= seg[i] && seg[i] > 0) {
        const r = target / seg[i];
        return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * r, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * r];
      }
      target -= seg[i];
    }
    return pts[pts.length - 1];
  }

  function guessPrevious(nxt, after, hint) {
    let options = [...NEIGHBOURS[nxt]].filter(n => n !== after);
    if (after && options.length) {
      const goingSouth = STATIONS[after].along > STATIONS[nxt].along;
      const same = options.filter(n => (STATIONS[n].along < STATIONS[nxt].along) === goingSouth);
      options = same.length ? same : options;
    }
    if (options.length > 1 && hint) {
      const hinted = options.filter(n => n.startsWith(hint + ":") || BRANCH[hint].has(n));
      options = hinted.length ? hinted : options;
    }
    if (options.length === 1) return options[0];
    return options.length ? options.slice().sort()[0] : null;
  }

  function trainKey(a) {
    const vid = (a.vehicleId || "").trim();
    const dest = a.destinationName || a.towards || "";
    return vid && vid.replace(/0/g, "") ? `v${vid}|${dest}` : `l${a.currentLocation || ""}|${dest}`;
  }

  function groupTrains(arrivals) {
    const groups = new Map();
    for (const a of arrivals) {
      const key = trainKey(a);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
    for (const preds of groups.values()) preds.sort((p, q) => (p.timeToStation || 0) - (q.timeToStation || 0));
    return groups;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Seconds since 1970 for a TfL time like "2026-12-12T09:36:03.1234567Z".
  function timestamp(text) {
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?/.exec(text || "");
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 + (m[7] ? +("0." + m[7]) : 0);
  }

  // How old TfL's prediction already was when we fetched it. TfL works out each
  // prediction at "timestamp" and then serves it from a cache for a while.
  function predictionAge(p, fetchedAt) {
    if (!fetchedAt) return 0;
    const ts = timestamp(p.timestamp);
    return ts === null ? 0 : clamp(fetchedAt - ts, 0, 60);
  }

  // Typical time from one station to the next, in each direction, from TfL's own
  // predictions: each train says when it reaches every station ahead, so the gap
  // between two neighbouring stations is that stretch's running time (plus the stop).
  function segmentTimes(groups) {
    const samples = {};
    for (const preds of groups.values()) {
      const first = preds[0];
      const hint = branchHint(first.towards) || branchHint(first.destinationName);
      let last = null, lastT = null;
      for (const p of preds) {
        const k = resolve(p.stationName, hint, last);
        const t = p.timeToStation || 0;
        if (last && k && k !== last && NEIGHBOURS[last].has(k)) {
          const d = t - lastT;
          if (d >= MIN_GAP_SECONDS && d <= MAX_GAP_SECONDS) (samples[last + "|" + k] = samples[last + "|" + k] || []).push(d);
        }
        if (k) { last = k; lastT = t; }
      }
    }
    const out = {};
    for (const [seg, v] of Object.entries(samples)) { v.sort((a, b) => a - b); out[seg] = v[Math.floor(v.length / 2)]; }
    return out;
  }

  const gapFor = (frm, to, times) => times[frm + "|" + to] || times[to + "|" + frm] || TYPICAL_GAP_SECONDS;

  function positionTrain(key, preds, elapsed, times, fetchedAt) {
    preds = preds.map(p => Object.assign({}, p, {timeToStation:
      Math.max(0, (p.timeToStation || 0) - (elapsed || 0) - predictionAge(p, fetchedAt))}));
    preds.sort((p, q) => p.timeToStation - q.timeToStation);
    const first = preds[0];
    const hint = branchHint(first.towards) || branchHint(first.destinationName);
    let nxt = resolve(first.stationName, hint);
    let after = null;
    for (const p of preds.slice(1)) {
      after = resolve(p.stationName, hint, nxt);
      if (after && after !== nxt) break;
    }
    if (nxt) nxt = resolve(first.stationName, hint, after) || nxt;
    const tts = first.timeToStation || 0;
    const loc = (first.currentLocation || "").trim();
    const locL = loc.toLowerCase();
    const names = findNames(loc);

    // Place the train by its time to the next station: the same number the
    // departure board shows. TfL's location text often lags behind, so it is
    // only used to tell which station the train is coming from.
    if (!nxt) return null;
    let prev = null;
    const atNext = locL.startsWith("at ") && names.length > 0 && resolve(names[0], hint, after) === nxt;
    if (!atNext) {
      for (const n of names) {
        const s = resolve(n, hint, nxt);
        if (s && s !== nxt && s !== after && NEIGHBOURS[nxt].has(s)) { prev = s; break; }
      }
      if (prev === null && (tts > 30 || after)) prev = guessPrevious(nxt, after, hint);
    }
    let frm, to, frac;
    if (prev) {
      // How long this stretch usually takes, so a train on a long stretch
      // (say Finchley Central - Mill Hill East) moves slower than on a short one.
      const gap = gapFor(prev, nxt, times || {});
      const run = Math.max(gap - DWELL_SECONDS, gap * 0.6);
      frm = prev; to = nxt; frac = 1 - Math.min(tts, run) / run;
      // TfL says it has set off, so don't draw it in the platform.
      if (frac < 0.1 && /^(between|left|departed|leaving)/.test(locL)) frac = 0.1;
    }
    else { frm = nxt; to = nxt; frac = 1.0; }

    const [x, y] = edgePoint(frm, to, frac);

    // Direction of travel: further along the line = southbound.
    const target = frm !== to ? to : (after && after !== to ? after : nxt);
    let south;
    if (target && target !== to) south = STATIONS[target].along > STATIONS[to].along;
    else if (frm !== to) south = STATIONS[to].along > STATIONS[frm].along;
    else {
      const plat = (first.platformName || "").toLowerCase();
      south = plat.includes("south") || (first.direction === "inbound" && !plat.includes("north"));
    }

    const dest = (first.destinationName || first.towards || "").replace(/\s*Underground Station/g, "");
    return {
      id: key, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10,
      dir: south ? "south" : "north",
      destination: dest, terminus: terminusKey(dest),
      via: branchHint(first.towards) || branchHint(first.destinationName),
      location: loc,
      nextStation: nxt ? STATIONS[nxt].name : null,
      secondsToNext: Math.trunc(tts),
      edge: [frm, to, Math.round(frac * 1000) / 1000],
    };
  }

  function terminusKey(dest) {
    const d = (dest || "").toLowerCase();
    for (const t of TERMINI) if (d.includes(t)) return t;
    return "other";
  }

  // Where every train is now. elapsed: seconds since the predictions were fetched;
  // fetchedAt: when (to allow for TfL's cache delay); memory: an object kept between
  // calls, to remember stretch times and stop trains jumping backwards.
  function positions(arrivals, elapsed, fetchedAt, memory) {
    const groups = groupTrains(arrivals);
    let times = segmentTimes(groups);
    if (memory) times = memory.times = Object.assign(memory.times || {}, times);
    const out = [];
    for (const [key, preds] of groups) {
      let t = null;
      try { t = positionTrain(key, preds, elapsed || 0, times, fetchedAt); } catch (e) { t = null; }
      if (t) out.push(memory ? noBacksliding(t, memory) : t);
    }
    if (memory) {
      const seen = new Set(out.map(t => t.id));
      for (const k of Object.keys(memory.last || {})) if (!seen.has(k)) delete memory.last[k];
    }
    return out;
  }

  function noBacksliding(t, memory) {
    const last = memory.last = memory.last || {};
    let [frm, to, frac] = t.edge;
    const old = last[t.id];
    if (old && old[0] === frm && old[1] === to && frm !== to && frac < old[2] && old[2] <= frac + HOLD_BACK) {
      frac = old[2];
      const [x, y] = edgePoint(frm, to, frac);
      t.x = Math.round(x * 10) / 10; t.y = Math.round(y * 10) / 10;
      t.edge = [frm, to, frac];
    }
    last[t.id] = [frm, to, frac];
    return t;
  }

  // Stations where the branches have their own platforms: the board can show
  // one list per platform pair. Camden Town splits by northern branch
  // (Edgware / High Barnet), Euston and Kennington by central branch (Bank / CX).
  const SPLIT_STATIONS = {"camden town": ["edgware", "barnet"], "euston": ["bank", "cx"],
                          "kennington": ["bank", "cx"]};

  function platformGroup(station, direction, dest, via, origin) {
    if (station === "camden town") {
      if (direction === "north") return NORTH_BRANCH[resolve(dest)] || null;
      return origin || null;
    }
    if (via) return via;
    const d = resolve(dest);
    if (d === "battersea power station" || d === "nine elms") return "cx";
    return null;
  }

  function origins(arrivals, elapsed, fetchedAt) {
    const out = {};
    const groups = groupTrains(arrivals), times = segmentTimes(groups);
    for (const [key, preds] of groups) {
      let t = null;
      try { t = positionTrain(key, preds, elapsed, times, fetchedAt); } catch (e) { t = null; }
      if (!t) continue;
      const b = new Set([t.edge[0], t.edge[1]].map(k => NORTH_BRANCH[k]).filter(Boolean));
      if (b.size === 1) out[key] = [...b][0];
    }
    return out;
  }

  function departures(arrivals, station, direction, elapsed, count, split, fetchedAt) {
    count = count || 5; elapsed = elapsed || 0;
    const want = norm(station);
    const here = resolve(station);
    const groups = SPLIT_STATIONS[want];
    const orig = want === "camden town" && direction === "south" ? origins(arrivals, elapsed, fetchedAt) : {};
    let out = [];
    for (const a of arrivals) {
      if (norm(a.stationName || "") !== want) continue;
      const plat = (a.platformName || "").toLowerCase();
      const dest = (a.destinationName || a.towards || "").replace(/\s*Underground Station/g, "");
      let going;
      if (plat.includes("south") || plat.includes("north")) going = plat.includes("south") ? "south" : "north";
      else {
        const d = resolve(dest);
        if (!(d && here)) continue;
        going = STATIONS[d].along > STATIONS[here].along ? "south" : "north";
      }
      if (going !== direction) continue;
      const via = branchHint(a.towards) || branchHint(a.destinationName);
      const secs = Math.trunc(Math.max(0, (a.timeToStation || 0) - elapsed - predictionAge(a, fetchedAt)));
      const group = groups ? platformGroup(want, direction, dest, via, orig[trainKey(a)]) : null;
      out.push({destination: dest, via: {bank: "Bank", cx: "CX"}[via] || null, seconds: secs,
                minutes: Math.floor(secs / 60), platform: a.platformName, group});
    }
    out.sort((p, q) => p.seconds - q.seconds);
    if (elapsed > 30) out = out.filter(d => d.seconds > 0);
    if (groups) {
      // Unsure which platform? Go by TfL's platform name, as used by the others.
      const byPlatform = {};
      out.forEach(d => { if (d.group && d.platform && !(d.platform in byPlatform)) byPlatform[d.platform] = d.group; });
      out.forEach(d => { if (!d.group) d.group = byPlatform[d.platform] || groups[0]; });
    }
    if (!(split && groups)) return out.slice(0, count);
    const kept = {};
    groups.forEach(g => kept[g] = 0);
    return out.filter(d => (kept[d.group] ?? count) < count && ++kept[d.group]);
  }

  const splitGroups = station => SPLIT_STATIONS[norm(station)] || null;

  const api = {setLayout, norm, positions, timestamp, departures, splitGroups, branchHint, terminusKey, findNames};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Trains = api;
})(this);
