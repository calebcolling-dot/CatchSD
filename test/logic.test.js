const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const logic = require("../logic.js");

function loadFieldSet() {
  const source = fs.readFileSync(path.join(__dirname, "..", "data.js"), "utf8");
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.CASTSD;
}

test("escapeHtml encodes markup", () => {
  assert.equal(logic.escapeHtml(`<a href="x">&'`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
});

test("miles and acre parsing", () => {
  const mitchell = { lat: 43.71, lng: -98.03 };
  assert.equal(logic.milesBetween(mitchell, mitchell), 0);
  assert.ok(logic.milesBetween(mitchell, { lat: 43.732, lng: -98.038 }) < 5);
  assert.ok(logic.milesBetween(mitchell, { lat: 44.451, lng: -100.398 }) > 100);
  assert.equal(logic.formatMiles(0.4), "<1 mi");
  assert.equal(logic.formatMiles(12.4), "12 mi");
  assert.equal(logic.parseAcres("370,000+"), 370000);
  assert.equal(logic.parseAcres("55"), 55);
});

test("identifier ranks walleye and flags contradictions", () => {
  const field = loadFieldSet();
  const walleye = field.species.find((species) => species.id === "walleye");
  const scored = logic.scoreIdentification(field.species, walleye.marks);
  assert.equal(scored.ranked[0].id, "walleye");
  assert.equal(scored.low, false);

  const mixed = logic.scoreIdentification(field.species, ["dorsal-blotch", "dorsal-spot-rows"]);
  assert.equal(mixed.conflicts.length, 1);
  assert.equal(mixed.low, true);

  const none = logic.scoreIdentification(field.species, []);
  assert.equal(none.ranked.length, 0);
  assert.equal(none.low, true);
});

test("water filters combine region, species, text, saved, and prime month", () => {
  const field = loadFieldSet();
  const byId = (id) => field.species.find((species) => species.id === id);
  const pactola = logic.filterWaters(field.waters, byId, { query: "pactola" });
  assert.equal(pactola.map((water) => String(water.id)).join(","), "pactola");

  const hillsTrout = logic.filterWaters(field.waters, byId, {
    region: "Black Hills",
    species: "rainbow",
  });
  assert.ok(hillsTrout.every((water) => water.region === "Black Hills"));
  assert.ok(hillsTrout.some((water) => water.id === "pactola"));

  const saved = logic.filterWaters(field.waters, byId, {
    savedOnly: true,
    savedIds: ["andes"],
    query: "andes",
  });
  assert.equal(saved.map((water) => String(water.id)).join(","), "andes");

  const june = logic.filterWaters(field.waters, byId, { primeOnly: true, month: 6, species: "bluegill" });
  assert.ok(june.some((water) => water.id === "mitchell"));
  assert.ok(june.every((water) => water.species.includes("bluegill")));

  const bySize = logic.sortWaters(field.waters, { sort: "size" });
  assert.equal(String(bySize[0].id), "oahe");
  assert.ok(logic.parseAcres(bySize[0].acres) >= logic.parseAcres(bySize.at(-1).acres));
});

test("sun times stay within a few minutes of the published almanac", () => {
  const june = logic.sunTimes(43.732, -98.038, 2026, 6, 21);
  const rise = Date.parse("2026-06-21T10:50:24Z");
  const set = Date.parse("2026-06-22T02:17:40Z");
  assert.ok(Math.abs(june.sunrise.getTime() - rise) < 2 * 60 * 1000, june.sunrise.toISOString());
  assert.ok(Math.abs(june.sunset.getTime() - set) < 2 * 60 * 1000, june.sunset.toISOString());

  const december = logic.sunTimes(43.732, -98.038, 2026, 12, 21);
  assert.ok(december.sunset - december.sunrise < june.sunset - june.sunrise);
  assert.ok(december.sunset > december.sunrise);

  const hills = logic.sunTimes(44.072, -103.492, 2026, 6, 21);
  const hillsRise = Date.parse("2026-06-21T11:10:55Z");
  assert.ok(Math.abs(hills.sunrise.getTime() - hillsRise) < 2 * 60 * 1000, hills.sunrise.toISOString());
  assert.equal(logic.zoneForLongitude(-103.492), "America/Denver");
  assert.equal(logic.zoneForLongitude(-98.038), "America/Chicago");
  assert.match(logic.formatClock(june.sunrise, "America/Chicago"), /5:50/);
});

test("wind, pressure, and the solunar clock stay close to the almanac", () => {
  assert.equal(logic.windFrom(0), "N");
  assert.equal(logic.windFrom(45), "NE");
  assert.equal(logic.windFrom(220), "SW");
  assert.equal(logic.windName(0), "north");
  assert.equal(logic.windName(220), "southwest");
  assert.equal(logic.pressureTrend(1000, 1002), "falling");
  assert.equal(logic.pressureTrend(1000, 1000), "steady");
  assert.equal(logic.pressureTrend(1003, 1000), "rising");
  assert.equal(logic.weatherLabel(0), "Clear");
  assert.equal(logic.weatherLabel(95), "Thunderstorm");

  const day = logic.solunarDay(43.732, -98.038, 2026, 6, 21, "America/Chicago");
  const rise = Date.parse("2026-06-21T16:36:00Z");
  const set = Date.parse("2026-06-22T04:52:00Z");
  const overhead = Date.parse("2026-06-21T22:40:00Z");
  assert.ok(Math.abs(day.moonrise.getTime() - rise) < 25 * 60 * 1000, day.moonrise.toISOString());
  assert.ok(Math.abs(day.moonset.getTime() - set) < 25 * 60 * 1000, day.moonset.toISOString());
  assert.ok(Math.abs(day.overhead.getTime() - overhead) < 30 * 60 * 1000, day.overhead.toISOString());
  assert.equal(day.periods.length, 4);
  const major = day.periods.find((period) => period.kind === "major");
  assert.equal(major.end - major.start, 2 * 60 * 60 * 1000);

  const outlook = logic.biteOutlook({
    now: new Date(major.start.getTime() + 10 * 60 * 1000),
    periods: day.periods,
    sunrise: logic.sunTimes(43.732, -98.038, 2026, 6, 21).sunrise,
    sunset: logic.sunTimes(43.732, -98.038, 2026, 6, 21).sunset,
    windMph: 8,
    pressure: "falling",
  });
  assert.equal(outlook.label, "Favorable");
  assert.ok(outlook.reasons.some((reason) => reason.includes("major period")));
});

test("a backup file keeps known waters and drops anything else", () => {
  const waters = new Set(["oahe"]);
  const species = new Set(["walleye"]);
  assert.equal(logic.sanitizeBackup({ castsd: 2 }, waters, species), null);
  const clean = logic.sanitizeBackup(
    {
      castsd: 1,
      favorites: ["oahe", "nope", "oahe"],
      notes: { oahe: "west side", nope: "ignore", mitchell: 4 },
      log: [
        { id: "a", at: "2026-12-07", waterId: "oahe", speciesId: "walleye", kept: true, note: "jig", created: 5 },
        { id: "b", waterId: "missing", speciesId: "missing", note: "still mine" },
        { nope: true },
      ],
      lowLight: true,
    },
    waters,
    species
  );
  assert.deepEqual(clean.favorites, ["oahe"]);
  assert.deepEqual(clean.notes, { oahe: "west side" });
  assert.equal(clean.log.length, 2);
  assert.equal(clean.log[0].kept, true);
  assert.equal(clean.log[1].waterId, "");
  assert.equal(clean.log[1].speciesId, "");
  assert.equal(clean.lowLight, true);
});

test("kept fish are checked against combination daily limits", () => {
  const species = [
    { id: "walleye", name: "Walleye", limits: { daily: 4 } },
    { id: "sauger", name: "Sauger", limits: { daily: 4 } },
    { id: "whitebass", name: "White bass", limits: { daily: "No limit" } },
  ];
  const log = [
    { id: "1", at: "2026-06-01", speciesId: "walleye", kept: true },
    { id: "2", at: "2026-06-01", speciesId: "sauger", kept: true },
    { id: "3", at: "2026-06-01", speciesId: "walleye", kept: false },
    { id: "4", at: "2026-06-02", speciesId: "walleye", kept: true },
  ];
  const under = logic.keptLimit(log, species, { id: "new", at: "2026-06-01", speciesId: "walleye", kept: true });
  assert.equal(under.count, 3);
  assert.equal(under.over, false);
  log.push({ id: "5", at: "2026-06-01", speciesId: "walleye", kept: true });
  log.push({ id: "6", at: "2026-06-01", speciesId: "sauger", kept: true });
  const over = logic.keptLimit(log, species, { id: "new", at: "2026-06-01", speciesId: "walleye", kept: true });
  assert.equal(over.over, true);
  assert.equal(logic.keptLimit(log, species, { id: "new", at: "2026-06-01", speciesId: "whitebass", kept: true }), null);
});

test("moon phase is new at the reference new moon and full about half a cycle later", () => {
  const known = new Date(Date.UTC(2000, 0, 6, 18, 14, 0));
  assert.equal(logic.moonPhase(known).name, "New moon");
  const full = new Date(known.getTime() + 14.765 * 86400000);
  const phase = logic.moonPhase(full);
  assert.equal(phase.name, "Full moon");
  assert.ok(phase.illumination > 0.95);
});

test("notebook prime months follow the season lines and skip year-round notes", () => {
  const field = loadFieldSet();
  const byId = (id) => field.species.find((species) => species.id === id);
  assert.ok(logic.isPrimeMonth(byId("walleye"), 5));
  assert.equal(logic.isPrimeMonth(byId("walleye"), 7), false);
  assert.equal(JSON.stringify(byId("bluegill").prime), "[6]");
  assert.equal(byId("saugeye").prime, undefined);
  assert.equal(byId("paddlefish").prime, undefined);
  assert.equal(logic.monthName(6), "June");
});
