// Fake TfL arrivals, shaped like the real API, for trying the app without live data.
// Open the app with ?demo=1 to use it. A copy of demo.py.
(function (root) {
  "use strict";
  const STOP_SECONDS = 30, RUN_SECONDS = 90, LEG = STOP_SECONDS + RUN_SECONDS, TRAINS_PER_ROUTE = 6;

  function arrivals(layout, now) {
    now = now === undefined ? Date.now() / 1000 : now;
    const B = layout.branches;
    const name = {};
    layout.stations.forEach(s => name[s.key] = s.name);
    const ROUTES = [
      [[...B.barnet, "camden town", ...B.bank, "bank:kennington", "kennington", ...B.morden], "Morden", "Morden via Bank"],
      [[...B.edgware, "camden town", ...B.cx, "kennington", ...B.battersea], "Battersea Power Station", "Battersea via CX"],
      [[...B.edgware, "camden town", ...B.bank, "bank:kennington", "kennington", ...B.morden], "Morden", "Morden via Bank"],
      [["mill hill east", "finchley central", ...B.barnet.slice(5), "camden town", ...B.cx, "kennington"], "Kennington", "Kennington via CX"],
      [[...B.barnet, "camden town", ...B.cx, "kennington", ...B.morden], "Morden", "Morden via CX"],
      [[...B.edgware.slice(5), "camden town", ...B.cx, "kennington"], "Kennington", "Kennington via CX"],
    ];
    const out = [];
    let vid = 100;
    ROUTES.forEach(([route, dest, towards], r) => {
      for (const direction of ["south", "north"]) {
        const stops = direction === "south" ? route : route.slice().reverse();
        const via = towards.split(" via ")[1];
        const dName = direction === "south" ? dest : name[route[0]];
        const dTowards = `${dName.replace(" Power Station", "")} via ${via}`;
        const period = LEG * (stops.length - 1);
        for (let k = 0; k < TRAINS_PER_ROUTE; k++) {
          vid += 1;
          const t = (((now + k * period / TRAINS_PER_ROUTE + r * 37 + (direction === "south" ? 0 : 211)) % period) + period) % period;
          const i = Math.floor(t / LEG), into = t - i * LEG;
          let loc, nextI, toNext;
          if (into < STOP_SECONDS) {
            loc = `At ${name[stops[i]]} Platform ${direction === "south" ? 1 : 2}`;
            nextI = i + 1; toNext = (STOP_SECONDS - into) + RUN_SECONDS;
          } else {
            loc = `Between ${name[stops[i]]} and ${name[stops[i + 1]]}`;
            nextI = i + 1; toNext = LEG - into;
          }
          for (let j = nextI; j < Math.min(nextI + 20, stops.length); j++) {
            out.push({
              vehicleId: String(vid),
              stationName: name[stops[j]] + " Underground Station",
              destinationName: dName + " Underground Station",
              towards: dTowards,
              currentLocation: loc,
              timeToStation: Math.trunc(toNext + (j - nextI) * LEG),
              platformName: (direction === "south" ? "Southbound" : "Northbound") + " - Platform 1",
              lineId: "northern",
            });
          }
        }
      }
    });
    return out;
  }

  const api = {arrivals};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Demo = api;
})(this);
