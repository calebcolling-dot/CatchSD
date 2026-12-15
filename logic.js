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

  function wrap360(degrees) {
    const value = degrees % 360;
    return value < 0 ? value + 360 : value;
  }

  function windFrom(degrees) {
    if (!Number.isFinite(degrees)) return "";
    const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const index = Math.round(wrap360(degrees) / 45) % 8;
    return names[index];
  }

  function windName(degrees) {
    if (!Number.isFinite(degrees)) return "";
    const names = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
    const index = Math.round(wrap360(degrees) / 45) % 8;
    return names[index];
  }

  function pressureTrend(currentHpa, earlierHpa) {
    if (!Number.isFinite(currentHpa) || !Number.isFinite(earlierHpa)) return "unknown";
    const delta = (currentHpa - earlierHpa) * 0.02953;
    if (delta <= -0.03) return "falling";
    if (delta >= 0.03) return "rising";
    return "steady";
  }

  function weatherLabel(code) {
    if (!Number.isFinite(code)) return "";
    if (code === 0) return "Clear";
    if (code <= 3) return "Partly cloudy";
    if (code === 45 || code === 48) return "Fog";
    if (code <= 57) return "Drizzle";
    if (code <= 67) return "Rain";
    if (code <= 77) return "Snow";
    if (code <= 82) return "Showers";
    if (code <= 86) return "Snow showers";
    if (code >= 95) return "Thunderstorm";
    return "Cloudy";
  }

  function moonTopo(date, lat, lng) {
    const days = date.getTime() / 86400000 - 10958;
    const rad = Math.PI / 180;
    const ecliptic = rad * 23.4397;
    const L = rad * (218.316 + 13.176396 * days);
    const M = rad * (134.963 + 13.064993 * days);
    const F = rad * (93.272 + 13.22935 * days);
    const lon = L + rad * 6.289 * Math.sin(M);
    const latE = rad * 5.128 * Math.sin(F);
    const distance = 385001 - 20905 * Math.cos(M);
    const ra = Math.atan2(Math.sin(lon) * Math.cos(ecliptic) - Math.tan(latE) * Math.sin(ecliptic), Math.cos(lon));
    const dec = Math.asin(Math.sin(latE) * Math.cos(ecliptic) + Math.cos(latE) * Math.sin(ecliptic) * Math.sin(lon));
    const hourAngle = rad * (280.16 + 360.9856235 * days) - rad * lng - ra;
    const latR = lat * rad;
    let altitude = Math.asin(Math.sin(latR) * Math.sin(dec) + Math.cos(latR) * Math.cos(dec) * Math.cos(hourAngle));
    const parallax = Math.asin(6371 / distance);
    altitude -= parallax * Math.cos(altitude);
    return { altitude: (altitude * 180) / Math.PI, hourAngle: ((hourAngle * 180) / Math.PI + 360) % 360 };
  }

  function localStamp(date, timeZone) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(date);
    const read = (type) => Number(parts.find((part) => part.type === type).value);
    return { year: read("year"), month: read("month"), day: read("day"), hour: read("hour"), minute: read("minute") };
  }

  function dateAtLocal(timeZone, year, month, day, hour, minute) {
    let utc = Date.UTC(year, month - 1, day, hour + 6, minute);
    for (let step = 0; step < 4; step += 1) {
      const stamp = localStamp(new Date(utc), timeZone);
      const wanted = Date.UTC(year, month - 1, day, hour, minute);
      const got = Date.UTC(stamp.year, stamp.month - 1, stamp.day, stamp.hour, stamp.minute);
      utc += wanted - got;
    }
    return new Date(utc);
  }

  function crossing(before, after, target) {
    const span = after.altitude - before.altitude;
    const fraction = span === 0 ? 0 : (target - before.altitude) / span;
    return new Date(before.date.getTime() + (after.date.getTime() - before.date.getTime()) * Math.min(1, Math.max(0, fraction)));
  }

  function solunarDay(lat, lng, year, month, day, timeZone) {
    const start = dateAtLocal(timeZone, year, month, day, 0, 0);
    const end = new Date(start.getTime() + 24 * 3600000);
    const samples = [];
    for (let t = start.getTime() - 3 * 3600000; t <= end.getTime() + 3 * 3600000; t += 2 * 60000) {
      const date = new Date(t);
      samples.push({ date, ...moonTopo(date, lat, lng) });
    }
    let moonrise = null;
    let moonset = null;
    let overhead = null;
    let underfoot = null;
    let peak = -Infinity;
    let trough = Infinity;
    const noon = new Date(start.getTime() + 12 * 3600000);
    const closer = (current, candidate, target) => {
      if (!candidate || candidate < start - 90 * 60000 || candidate > end.getTime() + 90 * 60000) return current;
      if (!current) return candidate;
      return Math.abs(candidate.getTime() - target) < Math.abs(current.getTime() - target) ? candidate : current;
    };
    samples.forEach((sample, index) => {
      if (sample.date >= start && sample.date < end) {
        if (sample.altitude > peak) {
          peak = sample.altitude;
          overhead = sample.date;
        }
        if (sample.altitude < trough) {
          trough = sample.altitude;
          underfoot = sample.date;
        }
      }
      if (!index) return;
      const previous = samples[index - 1];
      if (previous.altitude < -0.125 && sample.altitude >= -0.125) {
        moonrise = closer(moonrise, crossing(previous, sample, -0.125), noon.getTime());
      }
      if (previous.altitude >= -0.125 && sample.altitude < -0.125) {
        moonset = closer(moonset, crossing(previous, sample, -0.125), end.getTime());
      }
    });
    const windowFor = (center, minutes, kind, name) => {
      if (!center) return null;
      const half = (minutes * 60000) / 2;
      const period = { kind, name, start: new Date(center.getTime() - half), end: new Date(center.getTime() + half) };
      if (period.end <= start || period.start >= end) return null;
      return period;
    };
    const periods = [
      windowFor(overhead, 120, "major", "Moon overhead"),
      windowFor(underfoot, 120, "major", "Moon underfoot"),
      windowFor(moonrise, 60, "minor", "Moonrise"),
      windowFor(moonset, 60, "minor", "Moonset"),
    ]
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);
    return { moonrise, moonset, overhead, underfoot, periods };
  }

  function sameMoment(now, when, minutes) {
    if (!when) return false;
    return Math.abs(now.getTime() - when.getTime()) <= minutes * 60000;
  }

  function biteOutlook({ now, periods, sunrise, sunset, windMph, pressure }) {
    const reasons = [];
    let score = 0;
    const active = (periods || []).find((period) => now >= period.start && now < period.end);
    if (active && active.kind === "major") {
      score += 2;
      reasons.push(`You are in a major period (${active.name}).`);
    } else if (active) {
      score += 1;
      reasons.push(`You are in a minor period (${active.name}).`);
    } else {
      const next = (periods || []).find((period) => period.start > now);
      reasons.push(next ? `Next ${next.kind} period is ${next.name}.` : "No solunar period left today.");
    }
    if (sameMoment(now, sunrise, 45) || sameMoment(now, sunset, 45)) {
      score += 1;
      reasons.push("It is within 45 minutes of sunrise or sunset.");
    }
    if (!Number.isFinite(windMph)) reasons.push("Wind is not saved on this device yet.");
    else if (windMph >= 25) {
      score -= 1;
      reasons.push(`Wind is ${Math.round(windMph)} mph. That is rough for a bank or a small boat.`);
    } else reasons.push(`Wind is ${Math.round(windMph)} mph.`);
    if (pressure === "falling") {
      score += 1;
      reasons.push("The barometer is falling. Anglers often like that. It is a rule of thumb, not a promise of fish.");
    } else if (pressure === "rising") reasons.push("The barometer is rising. That rule of thumb is less kind.");
    else if (pressure === "steady") reasons.push("The barometer is steady.");
    else reasons.push("No saved pressure trend yet.");
    const label = score >= 3 ? "Favorable" : score >= 1 ? "Decent" : "Quiet";
    return { label, score, reasons };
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
    windFrom,
    windName,
    pressureTrend,
    weatherLabel,
    solunarDay,
    biteOutlook,
    LIMIT_GROUPS,
  };
});
