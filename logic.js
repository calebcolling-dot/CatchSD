/* Pure helpers for CastSD. No DOM.
 * Sunrise and sunset use the NOAA solar calculator equations
 * (public-domain U.S. government work), iterated once.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.CastLogic = api;
})(typeof window !== "undefined" ? window : null, function () {
  const CONTRADICTIONS = [
    ["jaw-past", "jaw-short"],
    ["forked-tail", "round-tail"],
    ["spines-7", "spines-6"],
    ["upper-jaw", "lower-jaw"],
    ["cheek-scaled", "cheek-bare"],
    ["black-gums", "white-gums"],
    ["dorsal-blotch", "dorsal-spot-rows"],
    ["dorsal-blotch", "dorsal-bars"],
    ["dorsal-spot-rows", "dorsal-bars"],
  ];

  const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[character]));
  }

  function milesBetween(a, b) {
    const earth = 3958.8;
    const toRad = (degrees) => (degrees * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function formatMiles(miles) {
    if (!Number.isFinite(miles)) return "";
    if (miles < 1) return "<1 mi";
    return `${Math.round(miles)} mi`;
  }

  function parseAcres(value) {
    const digits = String(value ?? "").replace(/[^\d]/g, "");
    const number = Number(digits);
    return Number.isFinite(number) ? number : 0;
  }

  function contradictoryMarks(pickedIds, pairs = CONTRADICTIONS) {
    const picked = new Set(pickedIds);
    return pairs.filter(([left, right]) => picked.has(left) && picked.has(right));
  }

  function scoreIdentification(speciesList, pickedIds) {
    const picked = [...pickedIds];
    const conflicts = contradictoryMarks(picked);
    const ranked = speciesList
      .map((species) => {
        const hits = species.marks.filter((markId) => picked.includes(markId)).length;
        if (!hits) return null;
        const precision = picked.length ? hits / picked.length : 0;
        const recall = species.marks.length ? hits / species.marks.length : 0;
        return {
          id: species.id,
          name: species.name,
          hits,
          picked: picked.length,
          marks: species.marks.length,
          score: hits + precision + recall * 0.25,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || b.hits - a.hits || a.name.localeCompare(b.name))
      .slice(0, 3);

    const top = ranked[0];
    const second = ranked[1];
    const separated = !second || top.score >= second.score + 0.75;
    const low = conflicts.length > 0 || !top || top.hits < 2 || !separated;
    return { ranked, conflicts, low };
  }

  function speciesRecord(getSpecies, id) {
    return typeof getSpecies === "function" ? getSpecies(id) : getSpecies[id];
  }

  function waterMatchesPrime(water, getSpecies, month) {
    return water.species.some((id) => {
      const species = speciesRecord(getSpecies, id);
      return Boolean(species && Array.isArray(species.prime) && species.prime.includes(month));
    });
  }

  function filterWaters(waters, getSpecies, options) {
    const query = String(options.query || "").trim().toLowerCase();
    const saved = new Set(options.savedIds || []);
    return waters.filter((water) => {
      if (options.region && options.region !== "all" && water.region !== options.region) return false;
      if (options.species && options.species !== "all" && !water.species.includes(options.species)) return false;
      if (options.savedOnly && !saved.has(water.id)) return false;
      if (options.primeOnly && !waterMatchesPrime(water, getSpecies, options.month)) return false;
      if (!query) return true;
      const names = water.species
        .map((id) => speciesRecord(getSpecies, id)?.name || id)
        .join(" ");
      const haystack = [water.name, water.county, water.kind, water.region, names].join(" ").toLowerCase();
      return haystack.includes(query);
    });
  }

  function sortWaters(list, options) {
    const copy = list.slice();
    const sort = options.sort;
    if (sort === "near" && options.origin) {
      copy.sort(
        (a, b) => milesBetween(options.origin, a) - milesBetween(options.origin, b) || a.name.localeCompare(b.name)
      );
    } else if (sort === "name") {
      copy.sort((a, b) => a.name.localeCompare(b.name));
    } else if (sort === "size") {
      copy.sort((a, b) => parseAcres(b.acres) - parseAcres(a.acres) || a.name.localeCompare(b.name));
    }
    return copy;
  }

  function zoneForLongitude(lng) {
    return lng <= -102 ? "America/Denver" : "America/Chicago";
  }

  function civilDate(timeZone, now) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(now);
    const read = (type) => Number(parts.find((part) => part.type === type).value);
    return { year: read("year"), month: read("month"), day: read("day") };
  }

  function radToDeg(radians) {
    return (180 * radians) / Math.PI;
  }

  function degToRad(degrees) {
    return (Math.PI * degrees) / 180;
  }

  function julianDay(year, month, day) {
    let y = year;
    let m = month;
    if (m <= 2) {
      y -= 1;
      m += 12;
    }
    const A = Math.floor(y / 100);
    const B = 2 - A + Math.floor(A / 4);
    return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + B - 1524.5;
  }

  function calcTimeJulianCent(jd) {
    return (jd - 2451545.0) / 36525.0;
  }

  function calcGeomMeanLongSun(t) {
    let longitude = 280.46646 + t * (36000.76983 + t * 0.0003032);
    longitude %= 360;
    if (longitude < 0) longitude += 360;
    return longitude;
  }

  function calcGeomMeanAnomalySun(t) {
    return 357.52911 + t * (35999.05029 - 0.0001537 * t);
  }

  function calcEccentricityEarthOrbit(t) {
    return 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  }

  function calcSunEqOfCenter(t) {
    const anomaly = calcGeomMeanAnomalySun(t);
    const mrad = degToRad(anomaly);
    return (
      Math.sin(mrad) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
      Math.sin(mrad * 2) * (0.019993 - 0.000101 * t) +
      Math.sin(mrad * 3) * 0.000289
    );
  }

  function calcSunTrueLong(t) {
    return calcGeomMeanLongSun(t) + calcSunEqOfCenter(t);
  }

  function calcSunApparentLong(t) {
    const omega = 125.04 - 1934.136 * t;
    return calcSunTrueLong(t) - 0.00569 - 0.00478 * Math.sin(degToRad(omega));
  }

  function calcMeanObliquityOfEcliptic(t) {
    const seconds = 21.448 - t * (46.815 + t * (0.00059 - t * 0.001813));
    return 23 + (26 + seconds / 60) / 60;
  }

  function calcObliquityCorrection(t) {
    const omega = 125.04 - 1934.136 * t;
    return calcMeanObliquityOfEcliptic(t) + 0.00256 * Math.cos(degToRad(omega));
  }

  function calcSunDeclination(t) {
    const obliquity = calcObliquityCorrection(t);
    const lambda = calcSunApparentLong(t);
    const sint = Math.sin(degToRad(obliquity)) * Math.sin(degToRad(lambda));
    return radToDeg(Math.asin(sint));
  }

  function calcEquationOfTime(t) {
    const epsilon = calcObliquityCorrection(t);
    const meanLong = calcGeomMeanLongSun(t);
    const eccentricity = calcEccentricityEarthOrbit(t);
    const anomaly = calcGeomMeanAnomalySun(t);
    let y = Math.tan(degToRad(epsilon) / 2);
    y *= y;
    const sin2l0 = Math.sin(2 * degToRad(meanLong));
    const sinm = Math.sin(degToRad(anomaly));
    const cos2l0 = Math.cos(2 * degToRad(meanLong));
    const sin4l0 = Math.sin(4 * degToRad(meanLong));
    const sin2m = Math.sin(2 * degToRad(anomaly));
    const etime =
      y * sin2l0 -
      2 * eccentricity * sinm +
      4 * eccentricity * y * sinm * cos2l0 -
      0.5 * y * y * sin4l0 -
      1.25 * eccentricity * eccentricity * sin2m;
    return radToDeg(etime) * 4;
  }

  function hourAngleSunrise(lat, solarDec) {
    const latRad = degToRad(lat);
    const decRad = degToRad(solarDec);
    const argument =
      Math.cos(degToRad(90.833)) / (Math.cos(latRad) * Math.cos(decRad)) - Math.tan(latRad) * Math.tan(decRad);
    if (argument < -1 || argument > 1) return null;
    return Math.acos(argument);
  }

  function eventMinutes(jd, lat, lng, sunset) {
    const t = calcTimeJulianCent(jd);
    const eqTime = calcEquationOfTime(t);
    const declination = calcSunDeclination(t);
    const angle = hourAngleSunrise(lat, declination);
    if (angle == null) return null;
    const signed = sunset ? -angle : angle;
    const delta = lng + radToDeg(signed);
    return 720 - 4 * delta - eqTime;
  }

  function sunTimes(lat, lng, year, month, day) {
    const noon = julianDay(year, month, day);
    let rise = eventMinutes(noon, lat, lng, false);
    let set = eventMinutes(noon, lat, lng, true);
    if (rise == null || set == null) return { sunrise: null, sunset: null };
    rise = eventMinutes(noon + rise / 1440, lat, lng, false);
    set = eventMinutes(noon + set / 1440, lat, lng, true);
    if (rise == null || set == null) return { sunrise: null, sunset: null };
    return {
      sunrise: new Date(Date.UTC(year, month - 1, day, 0, 0, 0) + rise * 60000),
      sunset: new Date(Date.UTC(year, month - 1, day, 0, 0, 0) + set * 60000),
    };
  }

  function formatClock(date, timeZone) {
    if (!date) return "—";
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(date);
  }

  function monthName(month) {
    return MONTHS[month - 1] || "";
  }

  function sanitizeBackup(data, knownWaterIds, knownSpeciesIds) {
    if (!data || data.castsd !== 1) return null;
    const waters = knownWaterIds instanceof Set ? knownWaterIds : new Set(knownWaterIds);
    const species = knownSpeciesIds instanceof Set ? knownSpeciesIds : new Set(knownSpeciesIds);
    const favorites = Array.isArray(data.favorites)
      ? [...new Set(data.favorites.filter((id) => waters.has(id)))]
      : [];
    const notes = {};
    if (data.notes && typeof data.notes === "object") {
      Object.entries(data.notes).forEach(([id, text]) => {
        if (waters.has(id) && typeof text === "string") notes[id] = text.slice(0, 500);
      });
    }
    const log = Array.isArray(data.log)
      ? data.log
          .filter((entry) => entry && typeof entry.id === "string")
          .slice(0, 200)
          .map((entry) => ({
            id: String(entry.id).slice(0, 80),
            at: typeof entry.at === "string" ? entry.at.slice(0, 10) : "",
            waterId: waters.has(entry.waterId) ? entry.waterId : "",
            speciesId: species.has(entry.speciesId) ? entry.speciesId : "",
            kept: Boolean(entry.kept),
            note: typeof entry.note === "string" ? entry.note.slice(0, 500) : "",
            created: Number.isFinite(entry.created) ? entry.created : 0,
          }))
      : [];
    return { favorites, notes, log, lowLight: Boolean(data.lowLight) };
  }

  function isPrimeMonth(species, month) {
    return Array.isArray(species?.prime) && species.prime.includes(month);
  }

  const LIMIT_GROUPS = {
    walleye: ["walleye", "sauger", "saugeye"],
    sauger: ["walleye", "sauger", "saugeye"],
    saugeye: ["walleye", "sauger", "saugeye"],
    largemouth: ["largemouth", "smallmouth"],
    smallmouth: ["largemouth", "smallmouth"],
    crappie: ["crappie", "whitecrappie"],
    whitecrappie: ["crappie", "whitecrappie"],
    channelcat: ["channelcat", "flathead"],
    flathead: ["channelcat", "flathead"],
    rainbow: ["rainbow", "chinook", "laketrout"],
    chinook: ["rainbow", "chinook", "laketrout"],
    laketrout: ["rainbow", "chinook", "laketrout"],
  };

  function keptLimit(log, speciesList, draft) {
    if (!draft || !draft.kept || !draft.speciesId || !draft.at) return null;
    const species = speciesList.find((item) => item.id === draft.speciesId);
    const daily = species?.limits?.daily;
    if (typeof daily !== "number") return null;
    const group = LIMIT_GROUPS[draft.speciesId] || [draft.speciesId];
    const count =
      log.filter(
        (entry) => entry.kept && entry.at === draft.at && group.includes(entry.speciesId) && entry.id !== draft.id
      ).length + 1;
    const label = group
      .map((id) => speciesList.find((item) => item.id === id)?.name || id)
      .join(" / ");
    return { over: count > daily, count, daily, label };
  }

  function moonPhase(date) {
    const synodic = 29.530588853;
    const knownNew = Date.UTC(2000, 0, 6, 18, 14, 0);
    const days = (date.getTime() - knownNew) / 86400000;
    let age = days % synodic;
    if (age < 0) age += synodic;
    const names = [
      "New moon",
      "Waxing crescent",
      "First quarter",
      "Waxing gibbous",
      "Full moon",
      "Waning gibbous",
      "Last quarter",
      "Waning crescent",
    ];
    const index = Math.round((age / synodic) * 8) % 8;
    const illumination = (1 - Math.cos((2 * Math.PI * age) / synodic)) / 2;
    return { age, name: names[index], illumination };
  }

  return {
    CONTRADICTIONS,
    MONTHS,
    escapeHtml,
    milesBetween,
    formatMiles,
    parseAcres,
    contradictoryMarks,
    scoreIdentification,
    filterWaters,
    sortWaters,
    zoneForLongitude,
    civilDate,
    sunTimes,
    formatClock,
    monthName,
    isPrimeMonth,
    sanitizeBackup,
    keptLimit,
    moonPhase,
    LIMIT_GROUPS,
  };
});
