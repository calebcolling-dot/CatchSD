const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const MITCHELL = { lat: 43.71, lng: -98.03, zoom: 9 };
const USA = { lat: 39.5, lng: -98.35, zoom: 3.4 };
const MARK_GROUPS = ["Body", "Fins & tail", "Mouth & head", "Eye"];
const STORE_KEY = "castsd.v1";
const SESSION_KEY = "castsd.session";
const VIEWS = ["map", "guide", "id", "log", "about"];
const STAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.6 14.4 9l5.8.5-4.4 3.7 1.4 5.6L12 16.8 6.8 18.8l1.4-5.6L3.8 9.5 9.6 9z"/></svg>`;

const { escapeHtml, formatMiles, milesBetween } = CastLogic;

const state = {
  view: "map",
  region: "all",
  species: "all",
  queries: { map: "", guide: "" },
  marks: new Set(),
  origin: null,
  savedOnly: false,
  primeOnly: false,
  guidePrime: false,
  sort: "listed",
  todayWaterId: "",
  logKept: false,
  logDraftWater: "",
};

const store = {
  favorites: [],
  notes: {},
  log: [],
  lowLight: false,
};

let map = null;
let mapReady = false;
let markers = [];
let markerKey = "";
const markerById = new Map();
let hereMarker = null;
let pendingMapId = null;
let afterClose = null;
let lastFocus = null;
let panelKind = null;
let panelId = null;
let photoUrl = null;
let toastTimer = 0;
let fitTimer = 0;
let booting = true;
let pendingDelete = null;
let pendingDeleteTimer = 0;
let activePopup = null;
let selectedWaterId = null;
let selectionToken = 0;
let mapSaved = false;
let editingLogId = null;
let sheetBeforeCard = null;

function speciesById(id) {
  return CASTSD.species.find((species) => species.id === id);
}

function speciesName(id) {
  return speciesById(id)?.name || id;
}

function waterById(id) {
  return CASTSD.waters.find((water) => water.id === id);
}

function markLabel(id) {
  return CASTSD.marks.find((mark) => mark.id === id)?.label || id;
}

function plural(count, singular, pluralWord) {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function prefersReduced() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function currentMonth() {
  return new Date().getMonth() + 1;
}

function isSaved(id) {
  return store.favorites.includes(id);
}

function filtersActive() {
  return Boolean(
    state.region !== "all" ||
      state.species !== "all" ||
      state.queries.map.trim() ||
      state.savedOnly ||
      state.primeOnly
  );
}

function loadStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
    const favorites = Array.isArray(raw.favorites) ? raw.favorites.filter((id) => waterById(id)) : [];
    const notes = raw.notes && typeof raw.notes === "object" ? raw.notes : {};
    const log = Array.isArray(raw.log)
      ? raw.log.filter((entry) => entry && typeof entry.id === "string").slice(0, 200)
      : [];
    store.favorites = favorites;
    store.notes = notes;
    store.log = log;
    store.lowLight = Boolean(raw.lowLight);
  } catch (error) {
    /* Private mode can throw. The in-memory store still works for this visit. */
  }
}

function persistStore() {
  try {
    localStorage.setItem(
      STORE_KEY,
      JSON.stringify({
        favorites: store.favorites,
        notes: store.notes,
        log: store.log,
        lowLight: store.lowLight,
      })
    );
  } catch (error) {
    /* Ignore quota and private-mode failures. */
  }
}

function persistSession() {
  if (booting) return;
  try {
    sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        view: state.view,
        region: state.region,
        species: state.species,
        mapQuery: state.queries.map,
        guideQuery: state.queries.guide,
        marks: [...state.marks],
        savedOnly: state.savedOnly,
        primeOnly: state.primeOnly,
        guidePrime: state.guidePrime,
        sort: state.sort,
        todayWaterId: state.todayWaterId,
        origin: state.origin,
      })
    );
  } catch (error) {
    /* Session storage is a convenience, not the source of truth. */
  }
}

function restoreSession() {
  let raw;
  try {
    raw = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
  } catch (error) {
    return;
  }
  if (!raw || typeof raw !== "object") return;
  const fromUrl = parseLocation();
  if (!fromUrl.kind && location.pathname === "/" && !location.hash && VIEWS.includes(raw.view)) state.view = raw.view;
  if (typeof raw.region === "string") state.region = raw.region;
  if (typeof raw.species === "string" && (raw.species === "all" || speciesById(raw.species))) state.species = raw.species;
  if (typeof raw.mapQuery === "string") state.queries.map = raw.mapQuery;
  if (typeof raw.guideQuery === "string") state.queries.guide = raw.guideQuery;
  if (Array.isArray(raw.marks)) {
    raw.marks.forEach((id) => {
      if (CASTSD.marks.some((mark) => mark.id === id)) state.marks.add(id);
    });
  }
  state.savedOnly = Boolean(raw.savedOnly);
  state.primeOnly = Boolean(raw.primeOnly);
  state.guidePrime = Boolean(raw.guidePrime);
  if (["listed", "name", "size", "near"].includes(raw.sort)) state.sort = raw.sort;
  if (raw.origin && Number.isFinite(raw.origin.lat) && Number.isFinite(raw.origin.lng)) state.origin = raw.origin;
  if (typeof raw.todayWaterId === "string" && waterById(raw.todayWaterId)) state.todayWaterId = raw.todayWaterId;
  if (state.sort === "near" && !state.origin) state.sort = "listed";
}

function applyLowLight() {
  document.documentElement.classList.toggle("low-light", store.lowLight);
  const button = $("#low-light");
  button.setAttribute("aria-pressed", store.lowLight ? "true" : "false");
  button.textContent = store.lowLight ? "On" : "Off";
  button.classList.toggle("on", store.lowLight);
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.content = store.lowLight ? "#121916" : "#1a2420";
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.textContent = "";
  }, 2400);
}

async function copyText(text, message) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      toast(message);
      return;
    }
  } catch (error) {
    /* Fall through to the selection copy. */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (error) {
    ok = false;
  }
  area.remove();
  toast(ok ? message : "Could not copy. Select the text and try again.");
}

async function shareLink(title, url) {
  if (navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
  }
  await copyText(url, "Link copied");
}

function handbookLink(label = "SD GFP handbook") {
  return `<a href="${CASTSD.handbook}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
}

function limitsHtml(species) {
  const limits = species.limits;
  if (!limits || (limits.daily == null && limits.possession == null && !limits.note)) {
    return handbookLink();
  }
  const parts = [];
  if (limits.daily != null) parts.push(`Daily ${limits.daily}`);
  if (limits.possession != null) parts.push(`possession ${limits.possession}`);
  const note = limits.note ? `${parts.length ? ". " : ""}${limits.note}` : "";
  return `${escapeHtml(parts.join(" · "))}${escapeHtml(note)} ${handbookLink("See the handbook")}`;
}

function limitBadge(species) {
  const daily = species.limits?.daily;
  if (daily == null || daily === "") return "";
  const label = daily === "No limit" ? "No daily limit" : `Daily ${daily}`;
  return `<span class="badge">${escapeHtml(label)}</span>`;
}

function primeBadge(species) {
  if (!CastLogic.isPrimeMonth(species, currentMonth())) return "";
  return `<span class="badge" title="Notebook timing for this month, not the legal season">Prime now</span>`;
}

function filteredWaters() {
  const list = CastLogic.filterWaters(CASTSD.waters, speciesById, {
    region: state.region,
    species: state.species,
    query: state.queries.map,
    savedOnly: state.savedOnly,
    savedIds: store.favorites,
    primeOnly: state.primeOnly,
    month: currentMonth(),
  });
  const sort = state.sort === "near" && !state.origin ? "listed" : state.sort;
  return CastLogic.sortWaters(list, { sort, origin: state.origin });
}

function visibleSpecies() {
  const query = state.queries.guide.trim().toLowerCase();
  const month = currentMonth();
  return CASTSD.species.filter((species) => {
    if (state.guidePrime && !CastLogic.isPrimeMonth(species, month)) return false;
    if (!query) return true;
    return `${species.name} ${species.latin} ${species.group}`.toLowerCase().includes(query);
  });
}

function refreshMap() {
  if (!map) return;
  window.clearTimeout(refreshMap.timer);
  refreshMap.timer = window.setTimeout(() => {
    if (map) map.resize();
  }, 50);
}

function watchMapSize() {
  const wrap = document.querySelector(".map-wrap");
  if (!wrap || typeof ResizeObserver === "undefined") {
    window.addEventListener("resize", refreshMap);
    return;
  }
  let width = 0;
  let height = 0;
  const observer = new ResizeObserver((entries) => {
    const box = entries[0].contentRect;
    const nextWidth = Math.round(box.width);
    const nextHeight = Math.round(box.height);
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    refreshMap();
  });
  observer.observe(wrap);
}

function setTitle(text) {
  document.title = text ? `${text} — CastSD` : "CastSD — South Dakota fishing companion";
}

function pathForView(name) {
  return { map: "/", guide: "/guide", id: "/identify", log: "/log", about: "/about" }[name] || "/";
}

function pathForPanel(kind, id) {
  return kind === "water" ? `/waters/${id}` : `/species/${id}`;
}

function setView(name, options = {}) {
  if (!VIEWS.includes(name)) name = "map";
  state.view = name;
  $$(".view").forEach((view) => view.classList.toggle("active", view.dataset.view === name));
  $$(".tab").forEach((tab) => {
    const on = tab.dataset.view === name;
    tab.classList.toggle("on", on);
    if (on) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (name === "map") refreshMap();
  if (!$("#detail").classList.contains("open")) setTitle("");
  if (options.history !== false && !$("#detail").classList.contains("open")) {
    const path = pathForView(name);
    if (location.pathname !== path || location.hash) history.replaceState({ view: name }, "", path);
  }
  persistSession();
}

function setCardOpen(open) {
  if (open) closeMapPopup();
  document.body.classList.toggle("card-open", open);
  const app = $(".app");
  const panel = $("#detail");
  if (open) {
    app.setAttribute("inert", "");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "detail-title");
  } else {
    app.removeAttribute("inert");
    panel.removeAttribute("role");
    panel.removeAttribute("aria-modal");
    panel.removeAttribute("aria-labelledby");
  }
}

function hidePanel() {
  const panel = $("#detail");
  const wasOpen = panel.classList.contains("open");
  panel.classList.remove("open");
  panel.innerHTML = "";
  panelKind = null;
  panelId = null;
  hideSheetCard();
  setCardOpen(false);
  setTitle("");
  refreshMap();
  if (wasOpen && lastFocus && typeof lastFocus.focus === "function") {
    lastFocus.focus();
  }
  lastFocus = null;
}

function rememberFocus() {
  const active = document.activeElement;
  if (active && active !== document.body && !$("#detail").contains(active)) lastFocus = active;
}

function focusPanel() {
  const back = $("#detail .back");
  if (back) back.focus();
}

function starButton(id, name) {
  const on = isSaved(id);
  return `<button class="icon-btn save" type="button" data-save="${escapeHtml(id)}" aria-pressed="${on ? "true" : "false"}" aria-label="${on ? "Saved" : "Save"} ${escapeHtml(name)}">${STAR}</button>`;
}

function speciesChips(ids) {
  return `<div class="link-row">${ids
    .map(
      (id) =>
        `<button class="tag tag-btn" type="button" data-open-species="${escapeHtml(id)}">${escapeHtml(speciesName(id))}</button>`
    )
    .join("")}</div>`;
}

function waterChips(waters) {
  if (!waters.length) return handbookLink();
  return `<div class="link-row">${waters
    .map(
      (water) =>
        `<button class="tag tag-btn" type="button" data-open-water="${escapeHtml(water.id)}">${escapeHtml(water.name)}</button>`
    )
    .join("")}</div>`;
}

function noteFor(id) {
  const text = store.notes?.[id];
  return typeof text === "string" ? text : "";
}

function coordText(water) {
  return `${Number(water.lat).toFixed(5)}, ${Number(water.lng).toFixed(5)}`;
}

function directionsUrl(water) {
  return `https://www.google.com/maps/dir/?api=1&destination=${water.lat},${water.lng}`;
}

function weatherUrl(water) {
  return `https://forecast.weather.gov/MapClick.php?lat=${encodeURIComponent(water.lat)}&lon=${encodeURIComponent(water.lng)}`;
}

function panelUrl(kind, id) {
  const url = new URL(location.href);
  url.pathname = pathForPanel(kind, id);
  url.hash = "";
  return url.toString();
}

function nearestWater(origin) {
  return CASTSD.waters
    .slice()
    .sort((a, b) => milesBetween(origin, a) - milesBetween(origin, b))[0];
}

function todayWater() {
  const chosen = waterById(state.todayWaterId);
  if (chosen) return chosen;
  if (state.origin) return nearestWater(state.origin);
  return waterById("mitchell") || CASTSD.waters[0];
}

const WX_KEY = "castsd.wx.v1";

function readWx() {
  try {
    const raw = JSON.parse(localStorage.getItem(WX_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (error) {
    return {};
  }
}

function cachedWx(id) {
  const row = readWx()[id];
  if (!row || !Number.isFinite(row.tempF)) return null;
  return row;
}

function saveWx(id, row) {
  const all = readWx();
  all[id] = row;
  try {
    localStorage.setItem(WX_KEY, JSON.stringify(all));
  } catch (error) {
    /* The calculated sun and moon still work without the saved weather. */
  }
}

function skyNow(water, wx) {
  const zone = CastLogic.zoneForLongitude(water.lng);
  const now = new Date();
  const civil = CastLogic.civilDate(zone, now);
  const sun = CastLogic.sunTimes(water.lat, water.lng, civil.year, civil.month, civil.day);
  const moon = CastLogic.moonPhase(now);
  const solunar = CastLogic.solunarDay(water.lat, water.lng, civil.year, civil.month, civil.day, zone);
  const outlook = CastLogic.biteOutlook({
    now,
    periods: solunar.periods,
    sunrise: sun.sunrise,
    sunset: sun.sunset,
    windMph: wx ? wx.windMph : null,
    pressure: wx ? wx.pressure : "unknown",
  });
  return { zone, now, sun, moon, solunar, outlook };
}

function clock(date, zone) {
  return escapeHtml(CastLogic.formatClock(date, zone));
}

function periodLine(period, zone, now) {
  if (!period) return "";
  const live = now >= period.start && now < period.end;
  return `<li class="${live ? "on" : ""}"><b>${escapeHtml(period.kind === "major" ? "Major" : "Minor")} · ${escapeHtml(period.name)}</b><span>${clock(period.start, zone)} – ${clock(period.end, zone)}</span></li>`;
}

function periodSummary(sky) {
  const zone = sky.zone;
  const active = sky.solunar.periods.find((period) => sky.now >= period.start && sky.now < period.end);
  if (active) return `Now: ${active.name} until ${CastLogic.formatClock(active.end, zone)}`;
  const next = sky.solunar.periods.find((period) => period.start > sky.now);
  if (!next) return "No solunar period left today.";
  return `Next ${next.kind}: ${next.name}, ${CastLogic.formatClock(next.start, zone)}`;
}

function tempText(wx) {
  return wx && Number.isFinite(wx.tempF) ? `${Math.round(wx.tempF)}°` : "—";
}

function windText(wx) {
  if (!wx || !Number.isFinite(wx.windMph)) return "Wind not saved yet";
  const from = CastLogic.windName(wx.windDeg);
  return from ? `${Math.round(wx.windMph)} mph from the ${from}` : `${Math.round(wx.windMph)} mph`;
}

function pressureText(wx) {
  if (!wx || !Number.isFinite(wx.pressureHpa)) return "Not saved yet";
  const trend = wx.pressure && wx.pressure !== "unknown" ? `, ${wx.pressure}` : "";
  return `${(wx.pressureHpa * 0.02953).toFixed(2)} inHg${trend}`;
}

function popupWeatherLine(water, wx) {
  const sky = skyNow(water, wx);
  if (!wx || !Number.isFinite(wx.tempF)) return `${sky.outlook.label} bite · sun and moon are ready`;
  return `${tempText(wx)} · ${windText(wx)} · ${sky.outlook.label} bite`;
}

function conditionsHtml(water, wx, status, full) {
  const sky = skyNow(water, wx);
  const zone = sky.zone;
  const skyName = wx ? CastLogic.weatherLabel(wx.code) : "";
  const windLine = skyName ? `${skyName} · ${windText(wx)}` : windText(wx);
  const saved = wx && Number.isFinite(wx.at) ? `Saved ${CastLogic.formatClock(new Date(wx.at), zone)}.` : "";
  const statusText = [saved, status].filter(Boolean).join(" ");
  const outlook = `${sky.outlook.label} bite`;
  const summary = periodSummary(sky);
  if (!full) {
    return `<section class="conditions conditions-short" aria-label="Today at ${escapeHtml(water.name)}">
      <p class="kicker">Today · ${escapeHtml(water.name)}</p>
      <div class="conditions-headline">
        <p class="conditions-temp">${escapeHtml(tempText(wx))}</p>
        <div>
          <p class="conditions-wind">${escapeHtml(windLine)}</p>
          <p class="outlook outlook-${escapeHtml(sky.outlook.label.toLowerCase())}">${escapeHtml(outlook)}</p>
        </div>
      </div>
      <p class="period-now">${escapeHtml(summary)}</p>
      ${statusText ? `<p class="fine" role="status">${escapeHtml(statusText)}</p>` : ""}
      <div class="id-actions">
        <button class="primary" type="button" data-open-water="${escapeHtml(water.id)}">Day plan</button>
        <button class="ghost" type="button" data-wx-refresh="${escapeHtml(water.id)}">Refresh weather</button>
      </div>
      <p class="fine">${wx ? `Wind and pressure: <a href="https://open-meteo.com/">Open-Meteo</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>.` : "Sun and moon are calculated on this device."}</p>
    </section>`;
  }
  return `<section class="conditions conditions-full" aria-label="Day plan at ${escapeHtml(water.name)}">
    <div class="conditions-top">
      <p class="kicker">Today · ${escapeHtml(water.name)}</p>
      <p class="conditions-temp">${escapeHtml(tempText(wx))}</p>
      <p class="conditions-wind">${escapeHtml(windLine)}</p>
      <p class="outlook outlook-${escapeHtml(sky.outlook.label.toLowerCase())}">${escapeHtml(outlook)}</p>
    </div>
    <p class="period-now">${escapeHtml(summary)}</p>
    <ul class="outlook-reasons">${sky.outlook.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>
    <div class="sun-row">
      <div><b>Sunrise</b>${clock(sky.sun.sunrise, zone)}</div>
      <div><b>Sunset</b>${clock(sky.sun.sunset, zone)}</div>
      <div><b>Moon</b>${escapeHtml(sky.moon.name)}</div>
      <div><b>Pressure</b>${escapeHtml(pressureText(wx))}</div>
    </div>
    <ul class="solunar">${sky.solunar.periods.map((period) => periodLine(period, zone, sky.now)).join("")}</ul>
    <p class="fine">${escapeHtml(statusText)} Sun, moon, and solunar times are calculated on this device. Wind and pressure are <a href="https://open-meteo.com/">Open-Meteo</a> data, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. The outlook is a notebook, not a promise of fish.</p>
    <div class="id-actions">
      <button class="ghost" type="button" data-wx-refresh="${escapeHtml(water.id)}">Refresh weather</button>
      <a class="ghost" href="${weatherUrl(water)}" target="_blank" rel="noopener">NWS forecast</a>
    </div>
    <div class="fact"><b>Fish in this guide</b>${speciesChips(water.species)}</div>
  </section>`;
}

function wxStatus(water, wx, error) {
  const stale = wx && Number.isFinite(wx.at) && Date.now() - wx.at > 3 * 3600000;
  if (error && wx) return stale ? "Could not refresh. The last save is over 3 hours old." : "Could not refresh. Showing the last save.";
  if (error || (!wx && !navigator.onLine)) return "Weather needs one connection. Sun, moon, and the bite clock still work.";
  if (!wx) return "Checking the wind…";
  if (stale) return "This save is over 3 hours old. Refresh when you have a signal.";
  return "";
}

async function fetchConditions(water, force) {
  const cached = cachedWx(water.id);
  const fresh = cached && Date.now() - cached.at < 30 * 60 * 1000;
  if (cached && fresh && !force) return { wx: cached, error: false };
  if (!navigator.onLine) return { wx: cached, error: force || !cached };
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(water.lat));
  url.searchParams.set("longitude", String(water.lng));
  url.searchParams.set("current", "temperature_2m,weather_code,surface_pressure,wind_speed_10m,wind_direction_10m");
  url.searchParams.set("hourly", "surface_pressure");
  url.searchParams.set("past_hours", "6");
  url.searchParams.set("forecast_hours", "1");
  url.searchParams.set("temperature_unit", "fahrenheit");
  url.searchParams.set("wind_speed_unit", "mph");
  url.searchParams.set("timezone", "auto");
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error("weather");
    const data = await response.json();
    const current = data.current || {};
    const times = data.hourly && data.hourly.time ? data.hourly.time : [];
    const pressures = data.hourly && data.hourly.surface_pressure ? data.hourly.surface_pressure : [];
    const target = Date.now() - 3 * 3600000;
    let earlier = null;
    let closest = Infinity;
    times.forEach((stamp, index) => {
      const delta = Math.abs(Date.parse(stamp) - target);
      if (delta < closest && Number.isFinite(pressures[index])) {
        closest = delta;
        earlier = pressures[index];
      }
    });
    const row = {
      at: Date.now(),
      tempF: current.temperature_2m,
      code: current.weather_code,
      windMph: current.wind_speed_10m,
      windDeg: current.wind_direction_10m,
      pressureHpa: current.surface_pressure,
      pressure: CastLogic.pressureTrend(current.surface_pressure, earlier),
    };
    saveWx(water.id, row);
    return { wx: row, error: false };
  } catch (error) {
    return { wx: cached, error: true };
  }
}

function paintConditions(root, water, wx, error, full) {
  if (!root || !water) return;
  root.innerHTML = conditionsHtml(water, wx, wxStatus(water, wx, error), full);
}

function todayPeekText(water, wx, outlook) {
  const bite = `${outlook.label} bite`;
  if (!wx || !Number.isFinite(wx.tempF)) return `${water.name} · ${bite}`;
  const dir = CastLogic.windFrom(wx.windDeg);
  const wind = Number.isFinite(wx.windMph) ? `${Math.round(wx.windMph)} mph${dir ? ` ${dir}` : ""}` : "wind saved";
  return `${water.name} · ${Math.round(wx.tempF)}° · ${wind} · ${bite}`;
}

function todayHint(water) {
  if (state.origin) {
    return nearestWater(state.origin).id === water.id ? "Nearest water to you." : "The water you picked.";
  }
  if (!state.todayWaterId) return "Location is off, so this starts at Lake Mitchell.";
  return "Location is off. This is the water you picked.";
}

function paintToday() {
  const water = todayWater();
  const wx = cachedWx(water.id);
  const sky = skyNow(water, wx);
  const peek = $("#today-peek-main");
  const peekBtn = $("#today-peek");
  if (peek) peek.textContent = todayPeekText(water, wx, sky.outlook);
  if (peekBtn) {
    peekBtn.dataset.water = water.id;
    peekBtn.setAttribute("aria-label", `Open the day plan for ${water.name}. ${todayPeekText(water, wx, sky.outlook)}`);
  }
  const panel = $("#today-panel");
  if (!panel) return;
  const select = $("#today-water");
  if (!select || select.value !== water.id || !$("#today-body")) {
    panel.innerHTML = `<div class="today-tools">
      <label class="species-filter">Water
        <select id="today-water" aria-label="Water for today's conditions">${CASTSD.waters
          .map((item) => `<option value="${escapeHtml(item.id)}"${item.id === water.id ? " selected" : ""}>${escapeHtml(item.name)}</option>`)
          .join("")}</select>
      </label>
      <button class="ghost" type="button" id="today-locate">Use my location</button>
    </div>
    <p class="fine" id="today-hint"></p>
    <div id="today-body"></div>`;
  }
  const hint = $("#today-hint");
  if (hint) hint.textContent = todayHint(water);
  const offlineMiss = !wx && navigator.onLine === false;
  paintConditions($("#today-body"), water, wx, offlineMiss, false);
}

function refreshToday(force) {
  const water = todayWater();
  paintToday();
  const button = document.querySelector("#today-panel [data-wx-refresh]");
  if (force && button) {
    button.disabled = true;
    button.textContent = "Refreshing…";
  }
  fetchConditions(water, force).then((result) => {
    if (todayWater().id !== water.id) return;
    paintToday();
    paintConditions($("#today-body"), water, result.wx, result.error, false);
    const open = $("#wx-card");
    if (open && panelId === water.id) paintConditions(open, water, result.wx, result.error, true);
    paintPopupWeather(water, result.wx);
  });
}

function renderWater(id, target) {
  const water = waterById(id);
  const panel = target || $("#detail");
  const embedded = Boolean(target);
  if (!water) {
    if (!embedded) hidePanel();
    return;
  }
  panelKind = "water";
  panelId = id;
  const miles = state.origin ? formatMiles(milesBetween(state.origin, water)) : "";
  const alert = water.alert ? `<p class="alert-banner">${escapeHtml(water.alert)}</p>` : "";
  const access = water.access ? `<div class="fact"><b>Public access</b>${escapeHtml(water.access)}</div>` : "";
  if (!embedded) {
    panel.classList.add("open");
    setCardOpen(true);
    setTitle(water.name);
  }
  panel.innerHTML = `
    <div class="detail-bar">
      <button class="back" type="button">Back</button>
      <div class="detail-actions">
        ${starButton(water.id, water.name)}
        <button class="ghost" type="button" data-share>Share</button>
      </div>
    </div>
    <p class="kicker">${escapeHtml(water.region)} · ${escapeHtml(water.kind)}</p>
    <h1 id="detail-title">${escapeHtml(water.name)}</h1>
    <p class="latin">${escapeHtml(water.county)}</p>
    ${alert}
    <div id="wx-card"></div>
    <p class="prose">${escapeHtml(water.notes)}</p>
    <div class="badges">
      <span class="badge">${escapeHtml(water.acres)} ac</span>
      <span class="badge">Checked ${escapeHtml(water.checked)}</span>
      ${miles ? `<span class="badge">${escapeHtml(miles)} away</span>` : ""}
    </div>
    <label class="form-field">Private note
      <textarea id="water-note" data-note="${escapeHtml(water.id)}" maxlength="500" placeholder="Ramp, wind, what worked. Stays on this device.">${escapeHtml(noteFor(water.id))}</textarea>
    </label>
    <div class="grid-facts">
      ${access}
      <div class="fact"><b>Coordinates</b>${escapeHtml(coordText(water))} <button class="text-btn" type="button" data-copy-coord>Copy</button></div>
      <div class="fact"><b>Source</b><a href="${water.sourceUrl}" target="_blank" rel="noopener">${escapeHtml(water.source)}</a></div>
      <div class="fact"><b>Field note</b>Confirm seasons and limits in the ${handbookLink()} before you keep fish.</div>
    </div>
    <div class="id-actions">
      <button class="primary" type="button" data-show-map="${escapeHtml(water.id)}">Show on map</button>
      <a class="ghost" href="${directionsUrl(water)}" target="_blank" rel="noopener">Directions</a>
      <a class="ghost" href="${weatherUrl(water)}" target="_blank" rel="noopener">Weather</a>
      <button class="ghost" type="button" data-log-water="${escapeHtml(water.id)}">Log a catch</button>
      <button class="ghost" type="button" data-save-sat="${escapeHtml(water.id)}">${satelliteButtonLabel(water)}</button>
    </div>`;
  const slot = panel.querySelector("#wx-card");
  const cached = cachedWx(water.id);
  paintConditions(slot, water, cached, false, true);
  state.todayWaterId = water.id;
  fetchConditions(water, false).then((result) => {
    if (panelId !== water.id) return;
    paintConditions(panel.querySelector("#wx-card"), water, result.wx, result.error, true);
    paintToday();
  });
  if (!embedded) focusPanel();
  else panel.querySelector(".back")?.focus();
}

function renderSpeciesDetail(id) {
  const species = speciesById(id);
  const panel = $("#detail");
  if (!species) {
    hidePanel();
    return;
  }
  panelKind = "species";
  panelId = id;
  const waters = CASTSD.waters.filter((water) => water.species.includes(id));
  const markLabels = species.marks.map((markId) => escapeHtml(markLabel(markId))).join(" · ");
  panel.classList.add("open");
  setCardOpen(true);
  setTitle(species.name);
  panel.innerHTML = `
    <div class="detail-bar">
      <button class="back" type="button">Back</button>
      <div class="detail-actions">
        <button class="ghost" type="button" data-share>Share</button>
      </div>
    </div>
    <p class="kicker">${escapeHtml(species.group)}</p>
    <h1 id="detail-title">${escapeHtml(species.name)}</h1>
    <p class="latin">${escapeHtml(species.latin)}</p>
    ${speciesFigure(species)}
    <p class="prose">${escapeHtml(species.sd)}</p>
    <div class="badges">${limitBadge(species)}${primeBadge(species)}</div>
    <div class="grid-facts">
      <div class="fact"><b>Field marks</b>${markLabels}</div>
      <div class="fact"><b>Where it lives</b>${escapeHtml(species.habitat)}</div>
      <div class="fact"><b>How to fish it</b>${escapeHtml(species.how)}</div>
      <div class="fact"><b>Season</b>${escapeHtml(species.season)}</div>
      <div class="fact"><b>Statewide limit</b>${limitsHtml(species)}</div>
      <div class="fact"><b>Waters in this guide</b>${waterChips(waters)}</div>
    </div>
    <div class="id-actions">
      <button class="primary" type="button" data-filter-species="${escapeHtml(species.id)}">Waters with this fish</button>
    </div>`;
  focusPanel();
}

function renderPanel(kind, id) {
  if (kind === "water" && sheetEnabled()) {
    showSheetWater(id);
    return;
  }
  rememberFocus();
  if (kind === "water") renderWater(id);
  else renderSpeciesDetail(id);
}

function openPanel(kind, id) {
  if (kind === "water" && sheetEnabled()) {
    showSheetWater(id);
    const current = history.state;
    if (!current || current.castsd !== kind || current.id !== id) {
      const depth = (current && current.depth ? current.depth : 0) + 1;
      history.pushState({ castsd: kind, id, depth, view: "map", sheet: true }, "", pathForPanel(kind, id));
    }
    return;
  }
  renderPanel(kind, id);
  const current = history.state;
  if (!current || current.castsd !== kind || current.id !== id) {
    const depth = (current && current.depth ? current.depth : 0) + 1;
    history.pushState({ castsd: kind, id, depth, view: state.view }, "", pathForPanel(kind, id));
  }
}

function leavePanels(next) {
  const depth = history.state?.depth || 0;
  if (depth > 0) {
    afterClose = typeof next === "function" ? next : function () {};
    history.go(-depth);
    return;
  }
  if (history.state?.castsd) {
    history.replaceState({ view: state.view }, "", pathForView(state.view));
  }
  hidePanel();
  if (next) next();
}

function closePanelFromUI() {
  leavePanels(null);
}

function showOnMap(id) {
  if (sheetEnabled()) snapSheet("collapsed", true);
  pendingMapId = id;
  const depth = history.state?.depth || 0;
  if (depth > 0) {
    history.go(-depth);
    return;
  }
  if (history.state?.castsd) {
    history.replaceState({ view: "map" }, "", "/");
  }
  focusWater(id);
}

function focusWater(id) {
  pendingMapId = null;
  hidePanel();
  setView("map");
  const water = waterById(id);
  if (!map || !water) return;
  window.setTimeout(() => {
    if (!map) return;
    map.resize();
    selectWater(id, { frame: true });
  }, 60);
}

function paintPopupWeather(water, wx) {
  if (!activePopup || selectedWaterId !== water.id) return;
  const root = activePopup.getElement();
  if (!root) return;
  const line = root.querySelector(".popup-wx");
  if (line) line.textContent = popupWeatherLine(water, wx);
  const existing = root.querySelector(".popup-credit");
  if (wx && line && !existing) {
    const credit = document.createElement("p");
    credit.className = "popup-credit";
    credit.innerHTML = `<a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>`;
    line.insertAdjacentElement("afterend", credit);
  }
  if (!wx && existing) existing.remove();
}

function popupHtml(water) {
  const subtitle = water.region || water.kind;
  const miles = state.origin
    ? `<p class="popup-sub">${escapeHtml(formatMiles(milesBetween(state.origin, water)))} away</p>`
    : "";
  const wx = cachedWx(water.id);
  const sky = popupWeatherLine(water, wx);
  const credit = wx
    ? `<p class="popup-credit"><a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></p>`
    : "";
  return `<p class="popup-name">${escapeHtml(water.name)}</p><p class="popup-sub">${escapeHtml(subtitle)}</p><p class="popup-sub popup-wx">${escapeHtml(sky)}</p>${credit}${miles}<button class="popup-go" type="button">Open card</button>`;
}

function moveMap(lng, lat, zoom) {
  const camera = { center: [lng, lat], zoom };
  if (prefersReduced()) map.jumpTo(camera);
  else map.easeTo({ ...camera, duration: 450 });
}

function fitWaters(list) {
  if (!map || !list.length) return;
  if (list.length === 1) {
    moveMap(list[0].lng, list[0].lat, 11);
    return;
  }
  const bounds = new maplibregl.LngLatBounds();
  list.forEach((water) => bounds.extend([water.lng, water.lat]));
  map.fitBounds(bounds, {
    padding: { top: 88, bottom: 36, left: 28, right: 28 },
    maxZoom: 11,
    duration: prefersReduced() ? 0 : 450,
  });
}

function scheduleFit() {
  window.clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    if (!map) return;
    const animate = !prefersReduced();
    if (!filtersActive()) {
      if (state.origin) moveMap(state.origin.lng, state.origin.lat, Math.max(map.getZoom(), 9));
      else moveMap(USA.lng, USA.lat, USA.zoom);
      return;
    }
    fitWaters(filteredWaters());
  }, 160);
}

function emptyWatersHtml() {
  if (state.savedOnly && !store.favorites.length && state.region === "all" && state.species === "all" && !state.queries.map.trim() && !state.primeOnly) {
    return `<p class="empty">No saved waters yet. Open a lake and tap the star.</p>`;
  }
  return `<p class="empty">No waters match. <button type="button" class="text-btn" data-clear-filters>Clear filters</button></p>`;
}

let waterListKey = "";

function renderWaters() {
  const list = filteredWaters();
  $("#water-count").textContent = plural(list.length, "water", "waters");
  const origin = state.origin ? `${state.origin.lat.toFixed(3)},${state.origin.lng.toFixed(3)}` : "";
  const stars = store.favorites.join(",");
  const nextKey = `${origin}|${state.sort}|${stars}|${list.map((water) => water.id).join(",")}`;
  if (nextKey !== waterListKey) {
    waterListKey = nextKey;
    paintWaterList(list);
  }
  syncMarkers(list);
}

function paintWaterList(list) {
  if (!list.length) {
    $("#water-list").innerHTML = emptyWatersHtml();
  } else {
    $("#water-list").innerHTML = list
      .map((water) => {
        const miles = state.origin ? `<span class="badge">${formatMiles(milesBetween(state.origin, water))}</span>` : "";
        const alert = water.alert ? `<span class="badge alert">${escapeHtml(water.alert)}</span>` : "";
        return `<article class="water-card">
          <button class="card-main" data-water="${escapeHtml(water.id)}" type="button">
            <h3>${escapeHtml(water.name)}</h3>
            <div class="meta">${escapeHtml(water.kind)} · ${escapeHtml(water.county)}</div>
            <div class="badges">
              <span class="badge">${escapeHtml(water.acres)} ac</span>
              <span class="badge">Checked ${escapeHtml(water.checked)}</span>
              ${miles}
              ${alert}
            </div>
            <div class="tags">${water.species
              .slice(0, 4)
              .map((id) => `<span class="tag">${escapeHtml(speciesName(id))}</span>`)
              .join("")}</div>
          </button>
          ${starButton(water.id, water.name)}
        </article>`;
      })
      .join("");
  }
}

function closeMapPopup() {
  if (activePopup) {
    activePopup.remove();
    activePopup = null;
  }
}

function openMapPopup(lng, lat, html, onReady) {
  closeMapPopup();
  activePopup = new maplibregl.Popup({
    closeButton: true,
    closeOnClick: false,
    offset: 18,
    maxWidth: "260px",
    anchor: "bottom",
    className: "cast-popup",
  })
    .setLngLat([lng, lat])
    .setHTML(html)
    .addTo(map);
  const root = activePopup.getElement();
  const button = root?.querySelector(".popup-go");
  const close = root?.querySelector(".maplibregl-popup-close-button");
  if (close) close.setAttribute("aria-label", "Clear selection");
  if (button && onReady) onReady(button);
  if (button) button.focus();
  if (map.isMoving()) map.once("moveend", nudgePopup);
  else nudgePopup();
  return activePopup;
}

function emptyHighlight() {
  return { type: "FeatureCollection", features: [] };
}

function featureLabel(properties) {
  const props = properties || {};
  return String(props.name_en || props["name:en"] || props["name:latin"] || props.name || "").trim();
}

function looseName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\b(lake|reservoir|river|creek)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function namesMatch(left, right) {
  const a = looseName(left);
  const b = looseName(right);
  if (!a || !b || a.length < 3 || b.length < 3) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function eachPosition(geometry, visit) {
  const walk = (coords) => {
    if (!coords) return;
    if (typeof coords[0] === "number") {
      visit(coords[0], coords[1]);
      return;
    }
    coords.forEach(walk);
  };
  walk(geometry && geometry.coordinates);
}

function ringContains(ring, lng, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = (yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function geometryContains(geometry, lng, lat) {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  return polygons.some((polygon) => polygon[0] && ringContains(polygon[0], lng, lat) && !polygon.slice(1).some((hole) => ringContains(hole, lng, lat)));
}

function geometryBounds(geometry) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  eachPosition(geometry, (lng, lat) => {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  });
  if (!Number.isFinite(west)) return null;
  return [[west, south], [east, north]];
}

function ringArea(ring) {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(area) / 2;
}

function geometryArea(geometry) {
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  return polygons.reduce((sum, polygon) => sum + (polygon[0] ? ringArea(polygon[0]) : 0), 0);
}

function nearestMiles(geometry, lng, lat) {
  let best = Infinity;
  eachPosition(geometry, (x, y) => {
    const miles = milesBetween({ lng: x, lat: y }, { lng, lat });
    if (miles < best) best = miles;
  });
  return best;
}

function chooseWaterPolygon(water) {
  if (!map.getSource("sd")) return null;
  let features = [];
  try {
    features = map.querySourceFeatures("sd", {
      sourceLayer: "water",
      filter: ["any", ["==", "$type", "Polygon"], ["==", "$type", "MultiPolygon"]],
    });
  } catch (error) {
    return null;
  }
  const groups = new Map();
  features.forEach((feature) => {
    if (!feature.geometry || !feature.properties) return;
    const kind = feature.properties.class || "";
    if (kind === "ocean" || kind === "dock") return;
    const id = feature.properties.id;
    if (id == null) return;
    let group = groups.get(id);
    if (!group) group = groups.set(id, { id, kind, features: [], contains: false, miles: Infinity, named: false }).get(id);
    group.features.push(feature);
    group.named = group.named || namesMatch(featureLabel(feature.properties), water.name);
    if (geometryContains(feature.geometry, water.lng, water.lat)) {
      group.contains = true;
      group.miles = 0;
    } else {
      group.miles = Math.min(group.miles, nearestMiles(feature.geometry, water.lng, water.lat));
    }
  });
  const list = [...groups.values()];
  const named = list.filter((group) => group.named && (group.contains || group.miles < 25));
  named.sort((a, b) => a.miles - b.miles);
  if (named.length) return named[0];
  const inside = list.filter((group) => group.contains && group.kind !== "river");
  if (inside.length) return inside[0];
  const nearby = list.filter((group) => group.miles < 8 && group.kind !== "river" && group.kind !== "stream");
  nearby.forEach((group) => {
    group.area = group.features.reduce((sum, feature) => sum + geometryArea(feature.geometry), 0);
  });
  if (!nearby.length) return null;
  const closest = nearby.slice().sort((a, b) => a.miles - b.miles)[0];
  const biggest = nearby.slice().sort((a, b) => b.area - a.area)[0];
  if (closest.miles < 1.5 && closest.area > biggest.area * 0.25) return closest;
  return biggest;
}

function setWaterHighlight(group) {
  const source = map && map.getSource("water-highlight");
  if (!source) return;
  source.setData(group
    ? {
      type: "FeatureCollection",
      features: group.features.map((feature) => ({ type: "Feature", properties: {}, geometry: feature.geometry })),
    }
    : emptyHighlight());
}

function rememberSelectedDot(id) {
  if (!map || !map.getSource("waters")) return;
  if (selectedWaterId && selectedWaterId !== id) map.removeFeatureState({ source: "waters", id: selectedWaterId });
  if (id) map.setFeatureState({ source: "waters", id }, { selected: true });
}

function clearWaterSelection() {
  selectionToken += 1;
  const previous = selectedWaterId;
  selectedWaterId = null;
  if (map && previous && map.getSource("waters")) map.removeFeatureState({ source: "waters", id: previous });
  setWaterHighlight(null);
  closeMapPopup();
}

function easeToSelection(water, group, frame) {
  if (frame && group) {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    group.features.forEach((feature) => {
      const bounds = geometryBounds(feature.geometry);
      if (!bounds) return;
      west = Math.min(west, bounds[0][0]);
      south = Math.min(south, bounds[0][1]);
      east = Math.max(east, bounds[1][0]);
      north = Math.max(north, bounds[1][1]);
    });
    const bounds = Number.isFinite(west) ? [[west, south], [east, north]] : null;
    if (bounds) {
      map.fitBounds(bounds, {
        padding: { top: 92, bottom: sheetEnabled() ? 150 : 48, left: 36, right: 36 },
        maxZoom: 12,
        duration: prefersReduced() ? 0 : 550,
      });
      return;
    }
  }
  const current = map.getZoom();
  const zoom = frame ? Math.max(current, 11) : current < 6 ? 7.2 : current;
  const camera = { center: [water.lng, water.lat], zoom };
  if (prefersReduced()) map.jumpTo(camera);
  else map.easeTo({ ...camera, duration: 550 });
}

function selectWater(id, options = {}) {
  const water = waterById(id);
  if (!map || !water) return;
  const token = ++selectionToken;
  rememberSelectedDot(id);
  selectedWaterId = id;
  const feature = chooseWaterPolygon(water);
  setWaterHighlight(feature);
  easeToSelection(water, options.frame ? feature : null, Boolean(options.frame));
  const popup = openMapPopup(water.lng, water.lat, popupHtml(water), (button) => {
    button.onclick = () => openPanel("water", water.id);
  });
  if (popup) {
    popup.once("close", () => {
      if (token !== selectionToken) return;
      const previous = selectedWaterId;
      selectedWaterId = null;
      if (previous && map && map.getSource("waters")) map.removeFeatureState({ source: "waters", id: previous });
      setWaterHighlight(null);
      activePopup = null;
    });
  }
  const refresh = () => {
    if (token !== selectionToken || selectedWaterId !== id) return;
    const next = chooseWaterPolygon(water);
    if (next) setWaterHighlight(next);
  };
  map.once("idle", refresh);
  fetchConditions(water, false).then((result) => {
    if (selectedWaterId !== id || !activePopup) return;
    paintPopupWeather(water, result.wx);
    if (panelId === id) paintConditions(document.querySelector("#wx-card"), water, result.wx, result.error, true);
    if (todayWater().id === id) paintToday();
  });
}

function nudgePopup() {
  const popup = activePopup?.getElement();
  const overlay = document.querySelector(".map-overlay");
  if (!popup || !overlay || !map) return;
  const overlap = overlay.getBoundingClientRect().bottom - popup.getBoundingClientRect().top + 12;
  if (overlap > 0) map.panBy([0, -overlap], { duration: prefersReduced() ? 0 : 200 });
}

function watersGeoJSON(list) {
  return {
    type: "FeatureCollection",
    features: list.map((water) => ({
      type: "Feature",
      id: water.id,
      properties: { id: water.id, name: water.name },
      geometry: { type: "Point", coordinates: [water.lng, water.lat] },
    })),
  };
}

function syncMarkers(list) {
  if (!map || !map.getSource("waters")) return;
  const origin = state.origin ? `${state.origin.lat.toFixed(3)},${state.origin.lng.toFixed(3)}` : "";
  const nextKey = `${origin}|${list.map((water) => water.id).join(",")}`;
  if (nextKey === markerKey) return;
  markerKey = nextKey;
  map.getSource("waters").setData(watersGeoJSON(list));
  if (selectedWaterId) map.setFeatureState({ source: "waters", id: selectedWaterId }, { selected: true });
}

function renderSpecies() {
  const list = visibleSpecies();
  $("#guide-status").textContent = plural(list.length, "species", "species");
  if (!list.length) {
    $("#species-grid").innerHTML = `<p class="empty">No species match. <button type="button" class="text-btn" data-clear-guide>Clear</button></p>`;
    return;
  }
  $("#species-grid").innerHTML = list
    .map(
      (species) => `<button class="sp-card" data-sp="${escapeHtml(species.id)}" type="button">
        <h3>${escapeHtml(species.name)}</h3>
        <div class="meta">${escapeHtml(species.latin)}</div>
        <div class="tags"><span class="tag">${escapeHtml(species.group)}</span>${limitBadge(species)}${primeBadge(species)}</div>
      </button>`
    )
    .join("");
}

function renderMarks() {
  const byGroup = new Map(MARK_GROUPS.map((group) => [group, []]));
  CASTSD.marks.forEach((mark) => {
    if (!byGroup.has(mark.group)) byGroup.set(mark.group, []);
    byGroup.get(mark.group).push(mark);
  });
  $("#marks").innerHTML = MARK_GROUPS.map((group) => {
    const chips = (byGroup.get(group) || [])
      .map((mark) => {
        const on = state.marks.has(mark.id);
        return `<button class="mark-chip${on ? " on" : ""}" type="button" data-mark="${escapeHtml(mark.id)}" aria-pressed="${on ? "true" : "false"}">${escapeHtml(mark.label)}</button>`;
      })
      .join("");
    return `<section class="mark-group"><h3>${escapeHtml(group)}</h3><div class="marks">${chips}</div></section>`;
  }).join("");
}

function speciesFigure(species) {
  const photo = typeof SPECIES_PHOTOS !== "undefined" ? SPECIES_PHOTOS[species.id] : null;
  if (!photo) return "";
  const alt = `${species.name} (${species.latin})`;
  const sizes = "(min-width: 860px) 640px, calc(100vw - 36px)";
  return `<figure class="species-photo">
    <button class="species-photo-open" type="button" data-photo="${escapeHtml(species.id)}" aria-label="View the ${escapeHtml(species.name)} photo larger">
      <picture>
        <source type="image/avif" srcset="/species/${species.id}-640.avif 640w, /species/${species.id}-1280.avif 1280w" sizes="${sizes}" />
        <source type="image/webp" srcset="/species/${species.id}-640.webp 640w, /species/${species.id}-1280.webp 1280w" sizes="${sizes}" />
        <img src="/species/${species.id}.jpg" width="${photo.width}" height="${photo.height}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" />
      </picture>
    </button>
    <figcaption>Photo: ${escapeHtml(photo.credit)}. <a href="${photo.licenseUrl}" target="_blank" rel="noopener">${escapeHtml(photo.license)}</a>. <a href="${photo.source}" target="_blank" rel="noopener">Source</a>.</figcaption>
  </figure>`;
}

function openSpeciesPhoto(id) {
  const species = speciesById(id);
  const photo = species && typeof SPECIES_PHOTOS !== "undefined" ? SPECIES_PHOTOS[id] : null;
  const dialog = $("#photo-view");
  if (!species || !photo || !dialog) return;
  const image = $("#photo-view-img");
  image.src = `/species/${id}.jpg`;
  image.width = photo.width;
  image.height = photo.height;
  image.alt = `${species.name} (${species.latin})`;
  $("#photo-view-credit").innerHTML = `Photo: ${escapeHtml(photo.credit)}. <a href="${photo.licenseUrl}" target="_blank" rel="noopener">${escapeHtml(photo.license)}</a>. <a href="${photo.source}" target="_blank" rel="noopener">Source</a>.`;
  if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
  $("#photo-view-close").focus();
}

function scoreId() {
  const box = $("#id-result");
  const clear = $("#clear-marks");
  clear.hidden = state.marks.size === 0;
  if (!state.marks.size) {
    box.classList.remove("show");
    box.innerHTML = "";
    return;
  }
  const result = CastLogic.scoreIdentification(CASTSD.species, [...state.marks]);
  box.classList.add("show");
  const conflictText = result.conflicts.map(([left, right]) => `${markLabel(left)} and ${markLabel(right)}`).join("; ");
  const banner = result.low
    ? `<p class="low-conf">Low confidence. Check with the ${handbookLink()}.</p>`
    : "";
  const conflict = conflictText ? `<p class="fine">These marks disagree: ${escapeHtml(conflictText)}.</p>` : "";
  const heading = result.low ? "Low confidence" : "Best match";
  const empty = result.ranked.length ? "" : `<p class="empty">No species in this guide shares those marks.</p>`;
  const rowsLinked = result.ranked
    .map(
      (entry) => `<button class="rank" type="button" data-sp="${escapeHtml(entry.id)}">
        <span>${escapeHtml(entry.name)}<br><small class="meta">${entry.hits} of ${entry.picked} marks you picked · ${entry.hits} of ${entry.marks} field marks</small></span>
        <span class="rank-open">Open card</span>
      </button>`
    )
    .join("");
  box.innerHTML = `${banner}${conflict}
    <p class="kicker">Field match</p>
    <h2 class="result-title">${heading}</h2>
    ${rowsLinked || empty}
    <p class="prose result-note">This matches the marks you tapped. It does not read the photo.</p>`;
}

function clearMarks() {
  state.marks.clear();
  renderMarks();
  scoreId();
  persistSession();
}

function showMapMessage(text) {
  const status = $("#map-status");
  status.hidden = false;
  status.textContent = text;
}

function hideMapMessage() {
  if (!mapReady) return;
  $("#map-status").hidden = true;
}

function placeHereMarker() {
  if (!map || !map.getSource("here")) return;
  const features = state.origin
    ? [{ type: "Feature", geometry: { type: "Point", coordinates: [state.origin.lng, state.origin.lat] }, properties: {} }]
    : [];
  map.getSource("here").setData({ type: "FeatureCollection", features });
}

function mapStyle(fileUrl) {
  const road = ["match", ["get", "class"], "motorway", "#8a5a32", "trunk", "#8a5a32", "primary", "#6e4e2e", "secondary", "#5c564e", "tertiary", "#5c564e", "#7a7268"];
  const labelLayout = {
    "text-font": ["Outfit Regular"],
    "text-field": ["coalesce", ["get", "name_en"], ["get", "name"]],
  };
  const labelPaint = {
    "text-color": "#1a2420",
    "text-halo-color": "rgba(239, 230, 212, 0.92)",
    "text-halo-width": 1.2,
  };
  return {
    version: 8,
    name: "CastSD",
    glyphs: `${location.origin}/maps/glyphs/{fontstack}/{range}.pbf`,
    sources: {
      us: { type: "geojson", data: `${location.origin}/maps/us-context.geojson` },
      sd: {
        type: "vector",
        url: `pmtiles://${fileUrl}`,
        attribution: '&copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      },
      usgs: {
        type: "raster",
        tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"],
        tileSize: 256,
        maxzoom: 16,
        attribution: 'Imagery: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS National Map</a> (public domain)',
      },
      terrain: {
        type: "raster-dem",
        tiles: [`${location.origin}/tiles/terrain/{z}/{x}/{y}`],
        encoding: "terrarium",
        tileSize: 256,
        maxzoom: 12,
        attribution: 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a> (CC BY 4.0)',
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#c5d6de" } },
      { id: "us-land", type: "fill", source: "us", filter: ["==", ["get", "layer"], "land"], paint: { "fill-color": "#e7eee2" } },
      { id: "us-lakes", type: "fill", source: "us", filter: ["==", ["get", "layer"], "lake"], paint: { "fill-color": "#3f7f8c" } },
      { id: "us-rivers", type: "line", source: "us", filter: ["==", ["get", "layer"], "river"], paint: { "line-color": "#3f7f8c", "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.4, 7, 1.6] } },
      { id: "landcover", type: "fill", source: "sd", "source-layer": "landcover", paint: { "fill-color": "#d5e2cc", "fill-opacity": 0.85 } },
      { id: "landuse", type: "fill", source: "sd", "source-layer": "landuse", paint: { "fill-color": "#e4dcc8", "fill-opacity": 0.55 } },
      { id: "park", type: "fill", source: "sd", "source-layer": "park", paint: { "fill-color": "#c5d6b4" } },
      { id: "water", type: "fill", source: "sd", "source-layer": "water", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#1f6f82" } },
      { id: "waterway", type: "line", source: "sd", "source-layer": "waterway", paint: { "line-color": "#1a6274", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 14, 3] } },
      { id: "hillshade", type: "hillshade", source: "terrain", layout: { visibility: "none" }, paint: { "hillshade-exaggeration": 0.45, "hillshade-shadow-color": "#2c3a34", "hillshade-highlight-color": "#fff8ea", "hillshade-accent-color": "#6a7a62" } },
      { id: "satellite", type: "raster", source: "usgs", layout: { visibility: "none" }, paint: { "raster-fade-duration": 0 } },
      { id: "roads", type: "line", source: "sd", "source-layer": "transportation", filter: ["==", "$type", "LineString"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": road, "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.4, 10, 1.6, 14, 5] } },
      { id: "buildings", type: "fill", source: "sd", "source-layer": "building", minzoom: 13, paint: { "fill-color": "#f4ecda", "fill-outline-color": "#b7a88a" } },
      { id: "us-states", type: "line", source: "us", filter: ["==", ["get", "layer"], "state"], paint: { "line-color": "#24312c", "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.6, 6, 1.8] } },
      { id: "us-state-names", type: "symbol", source: "us", filter: ["==", ["get", "layer"], "state"], minzoom: 3, maxzoom: 7, layout: { ...labelLayout, "text-field": ["get", "name"], "text-size": ["interpolate", ["linear"], ["zoom"], 3, 10, 6, 14] }, paint: labelPaint },
      { id: "us-cities", type: "symbol", source: "us", filter: ["==", ["get", "layer"], "city"], minzoom: 4, maxzoom: 8, layout: { ...labelLayout, "text-field": ["get", "name"], "text-size": 12 }, paint: labelPaint },
      { id: "road-names", type: "symbol", source: "sd", "source-layer": "transportation_name", minzoom: 12, layout: { ...labelLayout, "symbol-placement": "line", "text-size": 12 }, paint: labelPaint },
      { id: "water-names", type: "symbol", source: "sd", "source-layer": "water_name", minzoom: 7, layout: { ...labelLayout, "text-size": ["interpolate", ["linear"], ["zoom"], 7, 11, 12, 16], "text-max-width": 8 }, paint: { ...labelPaint, "text-color": "#08343c" } },
      { id: "places", type: "symbol", source: "sd", "source-layer": "place", minzoom: 6, layout: { ...labelLayout, "text-size": ["interpolate", ["linear"], ["zoom"], 6, 11, 12, 16] }, paint: labelPaint },
    ],
  };
}

const VECTOR_FOR_MAP = ["us-land", "us-lakes", "us-rivers", "landcover", "landuse", "park", "water", "waterway", "roads", "buildings"];

function applyBasemap() {
  if (!map) return;
  if (!map.isStyleLoaded()) {
    if (!applyBasemap.pending) {
      applyBasemap.pending = true;
      map.once("idle", () => {
        applyBasemap.pending = false;
        applyBasemap();
      });
    }
    return;
  }
  const satellite = state.basemap === "satellite";
  VECTOR_FOR_MAP.forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", satellite ? "none" : "visible");
  });
  if (map.getLayer("satellite")) map.setLayoutProperty("satellite", "visibility", satellite ? "visible" : "none");
  if (map.getLayer("hillshade")) map.setLayoutProperty("hillshade", "visibility", state.terrain && !satellite ? "visible" : "none");
  $("#basemap-map").classList.toggle("on", !satellite);
  $("#basemap-satellite").classList.toggle("on", satellite);
  $("#basemap-map").setAttribute("aria-pressed", satellite ? "false" : "true");
  $("#basemap-satellite").setAttribute("aria-pressed", satellite ? "true" : "false");
  $("#terrain-toggle").classList.toggle("on", Boolean(state.terrain));
  $("#terrain-toggle").setAttribute("aria-pressed", state.terrain ? "true" : "false");
  try {
    if (state.terrain) {
      map.setTerrain({ source: "terrain", exaggeration: 1.15 });
      if (!prefersReduced() && Math.abs(map.getPitch() - (satellite ? 50 : 35)) > 1) {
        map.easeTo({ pitch: satellite ? 50 : 35, duration: 350 });
      }
    } else if (map.getPitch() > 0) {
      map.setTerrain(null);
      map.easeTo({ pitch: 0, duration: prefersReduced() ? 0 : 250 });
    } else {
      map.setTerrain(null);
    }
  } catch (error) {
    /* Elevation tiles are optional. The flat map still works. */
  }
}

function initMap() {
  if (typeof maplibregl === "undefined" || typeof pmtiles === "undefined") throw new Error("Map library failed to load");
  if (!initMap.protocol) {
    initMap.protocol = new pmtiles.Protocol();
    maplibregl.addProtocol("pmtiles", initMap.protocol.tile);
  }
  map = new maplibregl.Map({
    container: "map",
    style: mapStyle(`${location.origin}/maps/south-dakota.pmtiles`),
    center: [USA.lng, USA.lat],
    zoom: USA.zoom,
    maxZoom: 16,
    maxPitch: 60,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    attributionControl: true,
    fadeDuration: 0,
    refreshExpiredTiles: false,
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }), "bottom-right");
  map.once("load", () => {
    map.addSource("waters", { type: "geojson", data: watersGeoJSON([]), promoteId: "id" });
    map.addSource("here", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addSource("water-highlight", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "water-highlight-fill",
      type: "fill",
      source: "water-highlight",
      paint: { "fill-color": "#e7c98a", "fill-opacity": 0.55 },
    });
    map.addLayer({
      id: "water-highlight-line",
      type: "line",
      source: "water-highlight",
      paint: { "line-color": "#1a2420", "line-width": 2.5 },
    });
    map.addLayer({
      id: "water-hit",
      type: "circle",
      source: "waters",
      paint: { "circle-radius": 22, "circle-color": "#000000", "circle-opacity": 0 },
    });
    map.addLayer({
      id: "water-points",
      type: "circle",
      source: "waters",
      paint: {
        "circle-radius": [
          "interpolate", ["linear"], ["zoom"],
          3, ["case", ["boolean", ["feature-state", "selected"], false], 7, 4],
          8, ["case", ["boolean", ["feature-state", "selected"], false], 9, 6],
          14, ["case", ["boolean", ["feature-state", "selected"], false], 12, 8],
        ],
        "circle-color": ["case", ["boolean", ["feature-state", "selected"], false], "#f3e2b8", "#c4a574"],
        "circle-stroke-width": ["case", ["boolean", ["feature-state", "selected"], false], 3, 2],
        "circle-stroke-color": "#1a2420",
      },
    });
    map.addLayer({
      id: "here-point",
      type: "circle",
      source: "here",
      paint: {
        "circle-radius": 7,
        "circle-color": "#7aa39a",
        "circle-stroke-width": 3,
        "circle-stroke-color": "#efe6d4",
      },
    });
    map.on("click", (event) => {
      const hits = map.queryRenderedFeatures(event.point, { layers: ["water-hit"] });
      if (hits.length) {
        let best = hits[0];
        let bestDistance = Infinity;
        hits.forEach((hit) => {
          const projected = map.project(hit.geometry.coordinates);
          const distance = (projected.x - event.point.x) ** 2 + (projected.y - event.point.y) ** 2;
          if (distance < bestDistance) {
            best = hit;
            bestDistance = distance;
          }
        });
        selectWater(best.properties.id, { gentle: true });
        return;
      }
      clearWaterSelection();
    });
    map.on("mouseenter", "water-hit", () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "water-hit", () => { map.getCanvas().style.cursor = ""; });
    mapReady = true;
    hideMapMessage();
    renderWaters();
    placeHereMarker();
    applyBasemap();
    if (state.origin && !filtersActive()) moveMap(state.origin.lng, state.origin.lat, 9);
    else if (filtersActive()) scheduleFit();
    if (sheetEnabled()) snapSheet(state.sheetSnap || "half", false);
  });
  map.on("error", (event) => {
    const source = event && (event.sourceId || event.error?.sourceId);
    if (source === "terrain" || source === "usgs") return;
    if (mapReady) return;
    showMapMessage(mapSaved ? "The saved map did not open. The water list still works." : "The map is still saving on this device. The water list works now.");
  });
  const mapEl = $("#map");
  mapEl.setAttribute("role", "region");
  mapEl.setAttribute("aria-label", "Map of public waters in this guide. The basemap is saved on this device after the first visit.");
}

function fillSpeciesFilter() {
  const select = $("#species-filter");
  const options = CASTSD.species
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((species) => `<option value="${escapeHtml(species.id)}">${escapeHtml(species.name)}</option>`)
    .join("");
  select.innerHTML = `<option value="all">All species</option>${options}`;
  select.value = state.species;
  if (select.value !== state.species) {
    state.species = "all";
    select.value = "all";
  }
}

function fillLogSelects() {
  $("#log-water").innerHTML =
    `<option value="">Not listed</option>` +
    CASTSD.waters
      .map((water) => `<option value="${escapeHtml(water.id)}">${escapeHtml(water.name)}</option>`)
      .join("");
  $("#log-species").innerHTML =
    `<option value="">Not sure</option>` +
    CASTSD.species
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((species) => `<option value="${escapeHtml(species.id)}">${escapeHtml(species.name)}</option>`)
      .join("");
}

function todayISO() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function setKept(kept) {
  state.logKept = kept;
  $("#log-kept").classList.toggle("on", kept);
  $("#log-released").classList.toggle("on", !kept);
  $("#log-kept").setAttribute("aria-pressed", kept ? "true" : "false");
  $("#log-released").setAttribute("aria-pressed", kept ? "false" : "true");
  if ($("#log-limit")) updateLimitWarning();
}

function renderLog() {
  const list = store.log
    .slice()
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")) || (b.created || 0) - (a.created || 0));
  $("#log-copy").hidden = list.length === 0;
  if (!list.length) {
    $("#log-list").innerHTML = `<p class="empty">No catches logged. What you save stays on this device.</p>`;
    return;
  }
  $("#log-list").innerHTML = list
    .map((entry) => {
      const water = entry.waterId ? waterById(entry.waterId)?.name : "";
      const species = entry.speciesId ? speciesName(entry.speciesId) : "";
      const title = [species || "Unlisted fish", water].filter(Boolean).join(" · ");
      const note = entry.note ? `<p class="prose">${escapeHtml(entry.note)}</p>` : "";
      return `<article class="log-item">
        <h3>${escapeHtml(title)}</h3>
        <p class="meta">${escapeHtml(entry.at || "")} · ${entry.kept ? "Kept" : "Released"}</p>
        ${note}
        <button type="button" class="text-btn" data-edit-log="${escapeHtml(entry.id)}">Edit</button>
        <button type="button" class="text-btn" data-delete-log="${escapeHtml(entry.id)}">Delete</button>
      </article>`;
    })
    .join("");
}

function downloadBackup() {
  const payload = {
    castsd: 1,
    exported: new Date().toISOString(),
    favorites: store.favorites,
    notes: store.notes,
    log: store.log,
    lowLight: store.lowLight,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "castsd-backup.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast("Backup downloaded");
}

function restoreBackup(file) {
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try {
      data = JSON.parse(String(reader.result || ""));
    } catch (error) {
      toast("That file is not a CastSD backup.");
      return;
    }
    const clean = CastLogic.sanitizeBackup(
      data,
      new Set(CASTSD.waters.map((water) => water.id)),
      new Set(CASTSD.species.map((species) => species.id))
    );
    if (!clean) {
      toast("That file is not a CastSD backup.");
      return;
    }
    store.favorites = clean.favorites;
    store.notes = clean.notes;
    store.log = clean.log;
    store.lowLight = clean.lowLight;
    persistStore();
    applyLowLight();
    renderWaters();
    renderLog();
    if (panelKind === "water" && panelId) renderPanel("water", panelId);
    toast("Backup restored on this device");
  };
  reader.readAsText(file);
}

function logAsText() {
  return store.log
    .map((entry) => {
      const water = entry.waterId ? waterById(entry.waterId)?.name || "" : "";
      const species = entry.speciesId ? speciesName(entry.speciesId) : "";
      return [entry.at, water, species, entry.kept ? "kept" : "released", entry.note].filter(Boolean).join(" · ");
    })
    .join("\n");
}

function applyLogDraft() {
  if (!state.logDraftWater) return;
  const select = $("#log-water");
  if ([...select.options].some((option) => option.value === state.logDraftWater)) {
    select.value = state.logDraftWater;
  }
  state.logDraftWater = "";
  $("#log-note").focus();
}

function syncChips() {
  $$("[data-region]").forEach((button) => {
    const on = button.dataset.region === state.region;
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  });
  $$("[data-toggle]").forEach((button) => {
    const on = button.dataset.toggle === "saved" ? state.savedOnly : state.primeOnly;
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const guide = $("#prime-guide");
  guide.classList.toggle("on", state.guidePrime);
  guide.setAttribute("aria-pressed", state.guidePrime ? "true" : "false");
  const hint = $("#prime-hint");
  hint.hidden = !state.primeOnly;
  hint.textContent = `Notebook timing for ${CastLogic.monthName(currentMonth())}. Not the legal season.`;
  const near = $('#sort option[value="near"]');
  near.disabled = !state.origin;
  if (!state.origin && state.sort === "near") state.sort = "listed";
  $("#sort").value = state.sort;
  const locate = $("#locate");
  locate.setAttribute("aria-pressed", state.origin ? "true" : "false");
  locate.setAttribute("aria-label", state.origin ? "Location on. Waters can sort by distance." : "Use my location");
}

function syncSearchClear() {
  $("#clear-map").hidden = !$("#q-map").value;
  $("#clear-guide").hidden = !$("#q-guide").value;
}

function applyControls() {
  $("#q-map").value = state.queries.map;
  $("#q-guide").value = state.queries.guide;
  $("#species-filter").value = state.species;
  $("#log-date").value = todayISO();
  syncChips();
  syncSearchClear();
}

function setRegion(region) {
  state.region = region;
  syncChips();
  renderWaters();
  scheduleFit();
  persistSession();
}

function clearFilters() {
  state.region = "all";
  state.species = "all";
  state.queries.map = "";
  state.savedOnly = false;
  state.primeOnly = false;
  state.sort = "listed";
  $("#q-map").value = "";
  $("#species-filter").value = "all";
  syncChips();
  syncSearchClear();
  renderWaters();
  scheduleFit();
  persistSession();
}

function clearGuideFilters() {
  state.queries.guide = "";
  state.guidePrime = false;
  $("#q-guide").value = "";
  syncChips();
  syncSearchClear();
  renderSpecies();
  persistSession();
}

function toggleFavorite(id) {
  const water = waterById(id);
  if (!water) return;
  if (isSaved(id)) store.favorites = store.favorites.filter((item) => item !== id);
  else store.favorites = [...store.favorites, id];
  persistStore();
  renderWaters();
  if (state.savedOnly) scheduleFit();
  const on = isSaved(id);
  $$(`[data-save="${CSS.escape(id)}"]`).forEach((button) => {
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.setAttribute("aria-label", `${on ? "Saved" : "Save"} ${water.name}`);
  });
}

function showPhotoError(text) {
  const error = $("#photo-error");
  if (!error) return;
  error.hidden = !text;
  error.textContent = text || "";
}

function showPhoto(file) {
  if (!file || !String(file.type || "").startsWith("image/")) {
    showPhotoError("That file is not a photo. Take one or choose an image.");
    return;
  }
  showPhotoError("");
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = URL.createObjectURL(file);
  const image = $("#preview");
  image.src = photoUrl;
  image.alt = "Your reference photo. It stays on this device and is not analyzed.";
  image.hidden = false;
  $("#drop").classList.add("has-photo");
  $("#drop-copy").hidden = true;
  const note = $("#photo-note");
  note.hidden = false;
  note.textContent = "This photo stays on this device. Tap the marks you can see, then Identify this fish.";
  $("#photo-pick").hidden = true;
  $("#photo-ready").hidden = false;
}

function removePhoto() {
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = null;
  const image = $("#preview");
  image.removeAttribute("src");
  image.alt = "";
  image.hidden = true;
  $("#drop").classList.remove("has-photo");
  $("#drop-copy").hidden = false;
  $("#photo-note").hidden = true;
  $("#photo-pick").hidden = false;
  $("#photo-ready").hidden = true;
  showPhotoError("");
  $("#photo").value = "";
  $("#photo-camera").value = "";
}

function revealIdentifyOutcome() {
  const outcome = $("#id-outcome");
  const photo = $("#id-outcome-photo");
  outcome.hidden = false;
  if (photoUrl) {
    photo.src = photoUrl;
    photo.hidden = false;
  } else {
    photo.hidden = true;
    photo.removeAttribute("src");
  }
  const scroller = $("#view-id");
  const delta = outcome.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + delta - 8), behavior: prefersReduced() ? "auto" : "smooth" });
}

function identifyPhoto() {
  const button = $("#identify-photo");
  if (!photoUrl) {
    showPhotoError("Add a photo first.");
    return;
  }
  showPhotoError("");
  button.disabled = true;
  button.textContent = "Identifying…";
  window.setTimeout(() => {
    try {
      const box = $("#id-result");
      if (!state.marks.size) {
        box.classList.add("show");
        box.innerHTML = `<p class="kicker">Next step</p>
          <h2 class="result-title">Tap the marks you can see</h2>
          <p class="prose">The photo stays on this device and is not read. Choose the marks just below this note, then tap Identify this fish again.</p>`;
      } else {
        scoreId();
      }
      revealIdentifyOutcome();
    } catch (error) {
      showPhotoError("That did not finish. Try the photo again.");
    } finally {
      button.disabled = false;
      button.textContent = "Identify this fish";
    }
  }, 180);
}

function watchForAppUpdate() {
  if (!("serviceWorker" in navigator)) return;
  const banner = $("#update-banner");
  const show = () => {
    if (banner) banner.hidden = false;
  };
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    show();
  });
  navigator.serviceWorker.getRegistration().then((registration) => {
    if (registration && registration.waiting && navigator.serviceWorker.controller) show();
  });
  $("#update-reload")?.addEventListener("click", () => location.reload());
}

function onLocate() {
  const message = $("#locate-msg");
  if (!navigator.geolocation) {
    message.textContent = "Location unavailable.";
    return;
  }
  message.textContent = "Finding you…";
  const finish = (position) => {
    state.origin = { lat: position.coords.latitude, lng: position.coords.longitude };
    state.sort = "near";
    message.textContent = "";
    syncChips();
    placeHereMarker();
    if (map) {
      moveMap(state.origin.lng, state.origin.lat, Math.max(map.getZoom(), 9));
      window.setTimeout(() => {
        if (!state.origin) return;
        openMapPopup(state.origin.lng, state.origin.lat, `<p class="popup-name">You are here</p>`);
        const popup = activePopup?.getElement();
        const overlay = document.querySelector(".map-overlay");
        if (!popup || !overlay) return;
        const overlap = overlay.getBoundingClientRect().bottom - popup.getBoundingClientRect().top + 8;
        if (overlap > 0) map.panBy([0, -overlap], { duration: 0 });
      }, 280);
    }
    markerKey = "";
    state.todayWaterId = nearestWater(state.origin).id;
    renderWaters();
    refreshToday();
    persistSession();
  };
  const fail = (error, high) => {
    if (high && error && error.code === 3) {
      request(false);
      return;
    }
    if (error && error.code === 1) {
      message.textContent = "Location denied. Allow location to sort waters by distance.";
      return;
    }
    message.textContent = "Location unavailable.";
  };
  const request = (high) => {
    navigator.geolocation.getCurrentPosition(finish, (error) => fail(error, high), {
      enableHighAccuracy: high,
      timeout: high ? 8000 : 12000,
      maximumAge: 60000,
    });
  };
  request(true);
}

function setOnline(online) {
  const pill = $("#net-status");
  const label = pill.querySelector("[aria-hidden]");
  const detail = pill.querySelector(".sr-only");
  if (!online) {
    pill.hidden = false;
    label.textContent = "Offline";
    detail.textContent = mapSaved
      ? "You are offline. The guide, waters, and saved South Dakota map still work. Sun, moon, and any weather already saved still work."
      : "You are offline. The guide still works. The map is not saved on this device yet. Sun and moon still work.";
    if (!mapSaved) showMapMessage("The map is not saved on this device yet. The water list still works.");
    return;
  }
  pill.hidden = !mapSaved;
  label.textContent = mapSaved ? "On device" : "";
  detail.textContent = mapSaved
    ? "The guide, waters, and South Dakota map are saved on this device."
    : "";
  if (mapReady) hideMapMessage();
}

function parseHash(hash) {
  const match = String(hash || "").match(/^#(water|species)-([a-z0-9-]+)$/);
  if (!match) return null;
  const kind = match[1];
  const id = match[2];
  if (kind === "water" && !waterById(id)) return null;
  if (kind === "species" && !speciesById(id)) return null;
  return { kind, id, view: kind === "water" ? "map" : "guide" };
}

function parseLocation() {
  const fromHash = parseHash(location.hash);
  if (fromHash) return fromHash;
  const parts = location.pathname.split("/").filter(Boolean);
  if (parts[0] === "waters" && parts[1] && waterById(parts[1])) return { kind: "water", id: parts[1], view: "map" };
  if (parts[0] === "species" && parts[1] && speciesById(parts[1])) return { kind: "species", id: parts[1], view: "guide" };
  const views = { guide: "guide", identify: "id", log: "log", about: "about" };
  if (views[parts[0]]) return { view: views[parts[0]] };
  return { view: "map" };
}

function restoreFromLocation() {
  const parsed = parseLocation();
  if (parsed.view) setView(parsed.view, { history: false });
  if (!parsed.kind) return;
  renderPanel(parsed.kind, parsed.id);
  history.replaceState(
    { castsd: parsed.kind, id: parsed.id, depth: 0, view: parsed.view },
    "",
    location.pathname + location.search + location.hash
  );
}

function describeOffline(meta, stateName) {
  const waters = CASTSD.waters.length;
  const zoom = meta?.maxZoom || 14;
  const mb = meta ? Math.round(((meta.bytes || 0) + (meta.contextBytes || 0)) / 1e6) : 77;
  if (stateName === "ready") {
    return `Ready offline. About ${mb} MB on this device: a light map of the United States and detailed South Dakota through zoom ${zoom}. Satellite photos are saved only for lakes you choose. Weather links need service.`;
  }
  if (stateName === "offline") {
    return `You are offline. The saved United States map, detailed South Dakota, and ${waters} waters still work. Weather links need service.`;
  }
  if (stateName === "missing") {
    return "You are offline, and the map has not been saved on this device yet. The guide and water notes still work.";
  }
  return "Saving the South Dakota map for offline use…";
}

function showOfflineStatus(text) {
  const short = text.startsWith("Ready offline")
    ? "Ready offline. US context and South Dakota are saved."
    : text.startsWith("You are offline. The saved")
      ? "Offline. Saved US and South Dakota maps still work."
      : text;
  $("#offline-status").textContent = short;
  const about = $("#about-offline");
  if (about) about.textContent = text;
}

async function ensureMapArchive() {
  const cache = await caches.open("castsd-map");
  let meta = null;
  try {
    const response = await fetch("/maps/map.json", { cache: "no-store" });
    if (response.ok) meta = await response.json();
  } catch (error) {
    meta = null;
  }
  if (!meta) {
    const cachedMeta = await cache.match("/maps/map.json");
    if (!cachedMeta) {
      mapSaved = false;
      showOfflineStatus(describeOffline(null, navigator.onLine ? "saving" : "missing"));
      if (!navigator.onLine) showMapMessage("The map is not saved on this device yet. The water list still works.");
      return;
    }
    meta = await cachedMeta.json();
    const file = await cache.match(meta.file);
    mapSaved = Boolean(file);
    showOfflineStatus(describeOffline(meta, mapSaved ? "offline" : "missing"));
    setOnline(navigator.onLine);
    return;
  }

  const cachedMeta = await cache.match("/maps/map.json");
  let same = false;
  if (cachedMeta) {
    try {
      same = (await cachedMeta.clone().json()).version === meta.version;
    } catch (error) {
      same = false;
    }
  }
  const cachedFile = await cache.match(meta.file);
  if (same && cachedFile) {
    mapSaved = true;
    showOfflineStatus(describeOffline(meta, navigator.onLine ? "ready" : "offline"));
    setOnline(navigator.onLine);
    return;
  }

  showOfflineStatus("Saving the South Dakota map for offline use…");
  const response = await fetch(meta.file);
  if (!response.ok || !response.body) {
    showOfflineStatus("The map could not be saved. Stay on this page with service and try again.");
    return;
  }
  const total = Number(response.headers.get("content-length")) || meta.bytes || 0;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    received += step.value.length;
    if (total) {
      const percent = Math.min(99, Math.round((received / total) * 100));
      showOfflineStatus(`Saving the South Dakota map for offline use… ${percent}%`);
    }
  }
  const blob = new Blob(chunks, { type: "application/octet-stream" });
  await cache.put(meta.file, new Response(blob, { headers: { "Content-Type": "application/octet-stream", "Content-Length": String(blob.size) } }));
  await cache.put("/maps/map.json", new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }));
  mapBytes = null;
  mapSaved = true;
  showOfflineStatus(describeOffline(meta, "ready"));
  setOnline(true);
}

function currentLogDraft() {
  return {
    id: editingLogId || "",
    at: $("#log-date").value,
    waterId: $("#log-water").value,
    speciesId: $("#log-species").value,
    kept: state.logKept,
    note: $("#log-note").value.trim().slice(0, 500),
  };
}

function updateLimitWarning() {
  const box = $("#log-limit");
  const result = CastLogic.keptLimit(store.log, CASTSD.species, currentLogDraft());
  if (!result || !result.over) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = `That would be ${result.count} kept ${result.label} on this date. The notebook’s daily limit is ${result.daily}, in combination. Check the handbook before you keep it.`;
}

function resetLogForm() {
  editingLogId = null;
  $("#log-note").value = "";
  $("#log-water").value = "";
  $("#log-species").value = "";
  $("#log-date").value = todayISO();
  setKept(false);
  $("#log-save").textContent = "Save entry";
  $("#log-cancel").hidden = true;
  updateLimitWarning();
}

function editLog(id) {
  const entry = store.log.find((item) => item.id === id);
  if (!entry) return;
  editingLogId = id;
  $("#log-date").value = entry.at || todayISO();
  $("#log-water").value = entry.waterId || "";
  $("#log-species").value = entry.speciesId || "";
  $("#log-note").value = entry.note || "";
  setKept(Boolean(entry.kept));
  $("#log-save").textContent = "Save changes";
  $("#log-cancel").hidden = false;
  updateLimitWarning();
  $("#log-form").scrollIntoView({ block: "start" });
}

function saveLog(event) {
  event.preventDefault();
  const draft = currentLogDraft();
  if (!draft.at) return;
  if (!draft.waterId && !draft.speciesId && !draft.note) {
    toast("Add a water, a species, or a note.");
    return;
  }
  if (editingLogId) {
    const previous = store.log.find((item) => item.id === editingLogId);
    store.log = store.log.map((item) =>
      item.id === editingLogId ? { ...draft, id: editingLogId, created: previous?.created || Date.now() } : item
    );
  } else {
    store.log = [{ ...draft, id: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `log-${Date.now()}`, created: Date.now() }, ...store.log].slice(0, 200);
  }
  persistStore();
  resetLogForm();
  renderLog();
  toast("Saved on this device.");
}

function isTyping(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

function sheetEnabled() {
  return window.matchMedia("(max-width: 859px)").matches;
}

function safeBottom() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;bottom:0;padding-bottom:env(safe-area-inset-bottom)";
  return 0;
}

function sheetHeights() {
  const view = document.querySelector('.view[data-view="map"]');
  const height = view ? view.clientHeight : window.innerHeight;
  const keyboard = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard")) || 0;
  return {
    collapsed: 200,
    half: Math.round(height * 0.58),
    expanded: Math.max(160, height - 72 - keyboard),
  };
}

function sheetShift(snap) {
  const heights = sheetHeights();
  return Math.max(0, heights.expanded - heights[snap]);
}

function snapSheet(snap, animate) {
  if (!sheetEnabled()) return;
  state.sheetSnap = snap;
  const sheet = $("#water-sheet");
  if (!sheet) return;
  const shift = sheetShift(snap);
  const visible = sheetHeights().expanded - shift;
  sheet.classList.toggle("is-anim", Boolean(animate));
  sheet.classList.remove("is-dragging");
  sheet.style.transform = `translate3d(0, ${shift}px, 0)`;
  document.documentElement.style.setProperty("--sheet-visible", `${visible}px`);
  document.documentElement.style.setProperty("--sheet-shift", `${shift}px`);
  if (map) map.setPadding({ top: 64, bottom: visible, left: 0, right: 0 });
}

function hideSheetCard() {
  const card = $("#sheet-card");
  const list = $("#sheet-list");
  if (card) {
    card.hidden = true;
    card.innerHTML = "";
  }
  if (list) list.hidden = false;
  $("#water-sheet")?.classList.remove("card-up");
  if (sheetBeforeCard && sheetEnabled()) {
    const back = sheetBeforeCard;
    sheetBeforeCard = null;
    snapSheet(back, true);
  } else {
    sheetBeforeCard = null;
  }
}

function showSheetWater(id) {
  const card = $("#sheet-card");
  const list = $("#sheet-list");
  if (!card || !list) return;
  list.hidden = true;
  card.hidden = false;
  $("#water-sheet")?.classList.add("card-up");
  if (sheetBeforeCard == null) sheetBeforeCard = state.sheetSnap || "half";
  renderWater(id, card);
  const body = $("#sheet-body");
  if (body) body.scrollTop = 0;
  snapSheet("expanded", true);
}

function bindSheet() {
  const grab = $("#sheet-grab");
  const body = $("#sheet-body");
  const handle = $("#sheet-handle");
  if (!grab || !body) return;
  let drag = null;
  let suppressClick = false;

  function currentShift() {
    const sheet = $("#water-sheet");
    const match = /translate3d\(\s*0(?:px)?,\s*([-\d.]+)px/.exec(sheet.style.transform || "");
    return match ? Number(match[1]) : sheetShift(state.sheetSnap || "half");
  }

  function moveTo(y) {
    const max = sheetShift("collapsed");
    const next = Math.min(max, Math.max(0, y));
    const sheet = $("#water-sheet");
    sheet.classList.add("is-dragging");
    sheet.classList.remove("is-anim");
    sheet.style.transform = `translate3d(0, ${next}px, 0)`;
    const visible = sheetHeights().expanded - next;
    document.documentElement.style.setProperty("--sheet-visible", `${visible}px`);
  }

  function finish(projected) {
    const points = ["expanded", "half", "collapsed"].map((name) => ({ name, y: sheetShift(name) }));
    points.sort((a, b) => Math.abs(a.y - projected) - Math.abs(b.y - projected));
    snapSheet(points[0].name, true);
  }

  function startDrag(event, fromList) {
    drag = {
      id: event.pointerId,
      y: event.clientY,
      shift: currentShift(),
      lastY: event.clientY,
      lastT: performance.now(),
      velocity: 0,
      fromList,
      armed: !fromList,
    };
  }

  grab.addEventListener("pointerdown", (event) => {
    if (!sheetEnabled()) return;
    grab.setPointerCapture(event.pointerId);
    startDrag(event, false);
  });
  grab.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId || drag.fromList) return;
    const now = performance.now();
    drag.velocity = (event.clientY - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = event.clientY;
    drag.lastT = now;
    if (Math.abs(event.clientY - drag.y) > 6) suppressClick = true;
    moveTo(drag.shift + (event.clientY - drag.y));
  });
  function endDrag(event) {
    if (!drag || drag.id !== event.pointerId) return;
    const moved = Math.abs(event.clientY - drag.y) > 6;
    const armed = drag.armed;
    const fromList = drag.fromList;
    const shift = currentShift();
    const projected = shift + drag.velocity * 160;
    drag = null;
    if (fromList && !armed) return;
    if (!fromList && !moved) {
      suppressClick = true;
      const order = ["collapsed", "half", "expanded"];
      const index = order.indexOf(state.sheetSnap || "half");
      snapSheet(order[(index + 1) % order.length], true);
      return;
    }
    suppressClick = true;
    finish(projected);
  }
  grab.addEventListener("pointerup", endDrag);
  grab.addEventListener("pointercancel", endDrag);

  handle.addEventListener("click", () => {
    if (!sheetEnabled()) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const order = ["collapsed", "half", "expanded"];
    const index = order.indexOf(state.sheetSnap || "half");
    snapSheet(order[(index + 1) % order.length], true);
  });

  body.addEventListener("pointerdown", (event) => {
    if (!sheetEnabled() || body.scrollTop > 1) return;
    if (event.target.closest("input, select, textarea, button, a")) return;
    startDrag(event, true);
  });
  body.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId || !drag.fromList) return;
    const dy = event.clientY - drag.y;
    if (!drag.armed) {
      if (dy < 10 || body.scrollTop > 1) return;
      drag.armed = true;
      body.setPointerCapture(event.pointerId);
    }
    const now = performance.now();
    drag.velocity = (event.clientY - drag.lastY) / Math.max(1, now - drag.lastT);
    drag.lastY = event.clientY;
    drag.lastT = now;
    moveTo(drag.shift + dy);
  });
  body.addEventListener("pointerup", endDrag);
  body.addEventListener("pointercancel", endDrag);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => {
      const keyboard = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
      document.documentElement.style.setProperty("--keyboard", `${keyboard}px`);
      if (sheetEnabled() && document.activeElement && document.activeElement.id === "q-map" && keyboard > 40) {
        snapSheet("expanded", true);
      } else if (sheetEnabled()) snapSheet(state.sheetSnap || "half", false);
    });
  }
  window.addEventListener("resize", () => {
    if (sheetEnabled()) snapSheet(state.sheetSnap || "half", false);
  });
}

function usgsTile(z, x, y) {
  return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
}

function lonTile(lon, zoom) {
  return Math.floor(((lon + 180) / 360) * 2 ** zoom);
}

function latTile(lat, zoom) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** zoom);
}

function satellitePlan(water) {
  const acres = CastLogic.parseAcres(water.acres);
  const miles = acres > 100000 ? 16 : acres > 10000 ? 7 : acres > 800 ? 3.5 : 2.2;
  const dLat = miles / 69;
  const dLng = miles / (69 * Math.max(0.2, Math.cos((water.lat * Math.PI) / 180)));
  const zooms = miles > 8 ? [11, 12, 13, 14] : [13, 14, 15];
  const urls = [];
  zooms.forEach((zoom) => {
    const x0 = lonTile(water.lng - dLng, zoom);
    const x1 = lonTile(water.lng + dLng, zoom);
    const y0 = latTile(water.lat + dLat, zoom);
    const y1 = latTile(water.lat - dLat, zoom);
    for (let x = x0; x <= x1; x += 1) {
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y += 1) urls.push(usgsTile(zoom, x, y));
    }
  });
  const capped = urls.slice(0, 360);
  return { urls: capped, bytes: capped.length * 14000 };
}

function savedSatellites() {
  try {
    const raw = JSON.parse(localStorage.getItem("castsd.sat") || "[]");
    return new Set(Array.isArray(raw) ? raw : []);
  } catch (error) {
    return new Set();
  }
}

function rememberSatellite(id, saved) {
  const set = savedSatellites();
  if (saved) set.add(id);
  else set.delete(id);
  localStorage.setItem("castsd.sat", JSON.stringify([...set]));
}

function satelliteButtonLabel(water) {
  const size = (satellitePlan(water).bytes / 1e6).toFixed(1);
  return savedSatellites().has(water.id) ? "Delete saved satellite" : `Save satellite for this lake (${size} MB)`;
}

async function toggleSatelliteSave(id) {
  const water = waterById(id);
  if (!water) return;
  if (savedSatellites().has(id)) {
    const cache = await caches.open("castsd-satellite");
    const plan = satellitePlan(water);
    await Promise.all(plan.urls.map((url) => cache.delete(url)));
    rememberSatellite(id, false);
    toast(`Removed saved satellite for ${water.name}`);
  } else {
    const plan = satellitePlan(water);
    let done = 0;
    const queue = plan.urls.slice();
    const worker = async () => {
      while (queue.length) {
        const url = queue.pop();
        try {
          await fetch(url, { mode: "cors" });
        } catch (error) {
          /* A missed tile can be fetched again later. */
        }
        done += 1;
        if (done % 12 === 0) showOfflineStatus(`Saving satellite around ${water.name}… ${done} of ${plan.urls.length}`);
      }
    };
    showOfflineStatus(`Saving satellite around ${water.name}…`);
    await Promise.all([worker(), worker(), worker(), worker()]);
    rememberSatellite(id, true);
    toast(`Satellite saved for ${water.name}`);
    showOfflineStatus(describeOffline({ bytes: 75508808, contextBytes: 390946, maxZoom: 14 }, navigator.onLine ? "ready" : "offline"));
  }
  const button = document.querySelector(`[data-save-sat="${CSS.escape(id)}"]`);
  if (button) button.textContent = satelliteButtonLabel(water);
}

function bind() {
  $$(".tab").forEach((tab) => {
    tab.addEventListener("click", () => setView(tab.dataset.view));
  });

  $("#open-guide").addEventListener("click", () => setView("guide"));
  $(".skip").addEventListener("click", (event) => {
    event.preventDefault();
    const view = document.querySelector(".view.active");
    view.setAttribute("tabindex", "-1");
    view.focus();
  });

  $("#q-map").addEventListener("input", (event) => {
    state.queries.map = event.target.value;
    syncSearchClear();
    renderWaters();
    scheduleFit();
    persistSession();
  });
  $("#q-map").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const list = filteredWaters();
    if (list.length === 1) openPanel("water", list[0].id);
  });
  $("#clear-map").addEventListener("click", () => {
    $("#q-map").value = "";
    $("#q-map").dispatchEvent(new Event("input", { bubbles: true }));
    $("#q-map").focus();
  });

  $("#q-guide").addEventListener("input", (event) => {
    state.queries.guide = event.target.value;
    syncSearchClear();
    renderSpecies();
    persistSession();
  });
  $("#q-guide").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const list = visibleSpecies();
    if (list[0]) openPanel("species", list[0].id);
  });
  $("#clear-guide").addEventListener("click", () => {
    $("#q-guide").value = "";
    $("#q-guide").dispatchEvent(new Event("input", { bubbles: true }));
    $("#q-guide").focus();
  });

  $$("[data-region]").forEach((chip) => {
    chip.addEventListener("click", () => setRegion(chip.dataset.region));
  });
  $$("[data-toggle]").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (chip.dataset.toggle === "saved") state.savedOnly = !state.savedOnly;
      else state.primeOnly = !state.primeOnly;
      syncChips();
      renderWaters();
      scheduleFit();
      persistSession();
    });
  });
  $("#prime-guide").addEventListener("click", () => {
    state.guidePrime = !state.guidePrime;
    syncChips();
    renderSpecies();
    persistSession();
  });

  $("#species-filter").addEventListener("change", (event) => {
    state.species = event.target.value;
    renderWaters();
    scheduleFit();
    persistSession();
  });
  $("#sort").addEventListener("change", (event) => {
    state.sort = event.target.value;
    renderWaters();
    persistSession();
  });

  $("#water-list").addEventListener("click", (event) => {
    const clear = event.target.closest("[data-clear-filters]");
    if (clear) {
      clearFilters();
      return;
    }
    const save = event.target.closest("[data-save]");
    if (save) {
      toggleFavorite(save.dataset.save);
      return;
    }
    const card = event.target.closest("[data-water]");
    if (card) openPanel("water", card.dataset.water);
  });

  $("#species-grid").addEventListener("click", (event) => {
    if (event.target.closest("[data-clear-guide]")) {
      clearGuideFilters();
      return;
    }
    const card = event.target.closest("[data-sp]");
    if (card) openPanel("species", card.dataset.sp);
  });

  $("#id-result").addEventListener("click", (event) => {
    const row = event.target.closest("[data-sp]");
    if (row) openPanel("species", row.dataset.sp);
  });

  $("#marks").addEventListener("click", (event) => {
    const chip = event.target.closest("[data-mark]");
    if (!chip) return;
    const markId = chip.dataset.mark;
    if (state.marks.has(markId)) state.marks.delete(markId);
    else state.marks.add(markId);
    const on = state.marks.has(markId);
    chip.classList.toggle("on", on);
    chip.setAttribute("aria-pressed", on ? "true" : "false");
    $("#clear-marks").hidden = state.marks.size === 0;
    scoreId();
    persistSession();
  });
  $("#clear-marks").addEventListener("click", clearMarks);

  const drop = $(".drop");
  ["dragenter", "dragover"].forEach((type) => {
    drop.addEventListener(type, (event) => {
      event.preventDefault();
      drop.classList.add("drag");
    });
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("drag");
    const file = event.dataTransfer?.files?.[0];
    if (file) showPhoto(file);
  });
  const usePhoto = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) showPhoto(file);
  };
  $("#photo").addEventListener("change", usePhoto);
  $("#photo-camera").addEventListener("change", usePhoto);
  $("#photo-remove").addEventListener("click", removePhoto);
  $("#identify-photo").addEventListener("click", identifyPhoto);
  $("#photo-view-close").addEventListener("click", () => $("#photo-view").close());
  $("#photo-view").addEventListener("click", (event) => {
    if (event.target === $("#photo-view")) $("#photo-view").close();
  });

  const handleCardClick = (event) => {
    if (event.target.closest(".back")) {
      closePanelFromUI();
      return;
    }
    const save = event.target.closest("[data-save]");
    if (save) {
      toggleFavorite(save.dataset.save);
      return;
    }
    if (event.target.closest("[data-share]") && panelKind && panelId) {
      const title = $("#detail-title")?.textContent || "CastSD";
      shareLink(title, panelUrl(panelKind, panelId));
      return;
    }
    const species = event.target.closest("[data-open-species]");
    if (species) {
      openPanel("species", species.dataset.openSpecies);
      return;
    }
    const water = event.target.closest("[data-open-water]");
    if (water) {
      openPanel("water", water.dataset.openWater);
      return;
    }
    const show = event.target.closest("[data-show-map]");
    if (show) {
      showOnMap(show.dataset.showMap);
      return;
    }
    if (event.target.closest("[data-copy-coord]") && panelId) {
      const water = waterById(panelId);
      if (water) copyText(coordText(water), "Coordinates copied");
      return;
    }
    const photo = event.target.closest("[data-photo]");
    if (photo) {
      openSpeciesPhoto(photo.dataset.photo);
      return;
    }
    const refreshWx = event.target.closest("[data-wx-refresh]");
    if (refreshWx) {
      const water = waterById(refreshWx.dataset.wxRefresh);
      if (water) {
        const full = !refreshWx.closest("#today-panel");
        refreshWx.disabled = true;
        refreshWx.textContent = "Refreshing…";
        fetchConditions(water, true).then((result) => {
          paintConditions(refreshWx.closest(".conditions")?.parentElement, water, result.wx, result.error, full);
          paintPopupWeather(water, result.wx);
          if (todayWater().id === water.id) paintToday();
        });
      }
      return;
    }
    const sat = event.target.closest("[data-save-sat]");
    if (sat) {
      toggleSatelliteSave(sat.dataset.saveSat);
      return;
    }
    const log = event.target.closest("[data-log-water]");
    if (log) {
      state.logDraftWater = log.dataset.logWater;
      leavePanels(() => {
        setView("log");
        applyLogDraft();
      });
      return;
    }
    const filterSpecies = event.target.closest("[data-filter-species]");
    if (filterSpecies) {
      const speciesId = filterSpecies.dataset.filterSpecies;
      leavePanels(() => {
        state.species = speciesId;
        state.region = "all";
        state.queries.map = "";
        $("#q-map").value = "";
        $("#species-filter").value = speciesId;
        syncChips();
        syncSearchClear();
        setView("map");
        renderWaters();
        scheduleFit();
        persistSession();
      });
    }
  };
  $("#detail").addEventListener("click", handleCardClick);
  $("#sheet-card").addEventListener("click", handleCardClick);
  $("#detail").addEventListener("input", (event) => {
    const box = event.target.closest("#water-note");
    if (!box) return;
    const id = box.dataset.note;
    if (!waterById(id)) return;
    store.notes[id] = box.value.slice(0, 500);
    persistStore();
  });

  $("#sheet-card").addEventListener("input", (event) => {
    const box = event.target.closest("#water-note");
    if (!box) return;
    const id = box.dataset.note;
    if (!waterById(id)) return;
    store.notes[id] = box.value.slice(0, 500);
    persistStore();
  });
  $("#basemap-map").addEventListener("click", () => {
    state.basemap = "map";
    applyBasemap();
  });
  $("#basemap-satellite").addEventListener("click", () => {
    state.basemap = "satellite";
    applyBasemap();
  });
  $("#terrain-toggle").addEventListener("click", () => {
    state.terrain = !state.terrain;
    applyBasemap();
  });
  bindSheet();
  if (sheetEnabled()) snapSheet("half", false);
  $("#locate").addEventListener("click", onLocate);
  $("#today-peek")?.addEventListener("click", () => openPanel("water", todayWater().id));
  $("#today-panel")?.addEventListener("change", (event) => {
    if (event.target.id !== "today-water") return;
    state.todayWaterId = event.target.value;
    persistSession();
    refreshToday(false);
  });
  $("#today-panel")?.addEventListener("click", (event) => {
    if (event.target.id === "today-locate") {
      onLocate();
      return;
    }
    const refreshWx = event.target.closest("[data-wx-refresh]");
    if (refreshWx) {
      refreshToday(true);
      return;
    }
    const water = event.target.closest("[data-open-water]");
    if (water) {
      openPanel("water", water.dataset.openWater);
      return;
    }
    const species = event.target.closest("[data-open-species]");
    if (species) openPanel("species", species.dataset.openSpecies);
  });
  $("#log-form").addEventListener("submit", saveLog);
  $("#log-kept").addEventListener("click", () => setKept(true));
  $("#log-released").addEventListener("click", () => setKept(false));
  $("#log-cancel").addEventListener("click", resetLogForm);
  ["#log-date", "#log-water", "#log-species"].forEach((selector) => {
    $(selector).addEventListener("change", updateLimitWarning);
  });
  $("#log-list").addEventListener("click", (event) => {
    const edit = event.target.closest("[data-edit-log]");
    if (edit) {
      editLog(edit.dataset.editLog);
      return;
    }
    const button = event.target.closest("[data-delete-log]");
    if (!button) return;
    const id = button.dataset.deleteLog;
    if (pendingDelete !== id) {
      pendingDelete = id;
      button.textContent = "Tap again to delete";
      window.clearTimeout(pendingDeleteTimer);
      pendingDeleteTimer = window.setTimeout(() => {
        pendingDelete = null;
        if (button.isConnected) button.textContent = "Delete";
      }, 2500);
      return;
    }
    store.log = store.log.filter((entry) => entry.id !== id);
    pendingDelete = null;
    if (editingLogId === id) resetLogForm();
    persistStore();
    renderLog();
  });
  $("#log-copy").addEventListener("click", () => {
    const text = logAsText();
    if (text) copyText(text, "Log copied");
  });
  $("#low-light").addEventListener("click", () => {
    store.lowLight = !store.lowLight;
    persistStore();
    applyLowLight();
  });
  $("#backup-save").addEventListener("click", downloadBackup);
  $("#backup-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) restoreBackup(file);
  });

  window.addEventListener("offline", () => setOnline(false));
  window.addEventListener("online", () => {
    setOnline(true);
    refreshToday(false);
  });

  window.addEventListener("hashchange", () => {
    const parsed = parseLocation();
    const current = history.state;
    if (parsed.kind && current && current.castsd === parsed.kind && current.id === parsed.id) return;
    if (!parsed.kind) {
      if ($("#detail").classList.contains("open") && !location.hash) hidePanel();
      if (parsed.view) setView(parsed.view, { history: false });
      return;
    }
    if (parsed.view) setView(parsed.view, { history: false });
    renderPanel(parsed.kind, parsed.id);
    history.replaceState({ castsd: parsed.kind, id: parsed.id, depth: current?.depth || 0, view: parsed.view }, "", location.pathname + location.search + location.hash);
  });

  window.addEventListener("popstate", () => {
    if (pendingMapId) {
      const id = pendingMapId;
      pendingMapId = null;
      if (history.state?.castsd) history.replaceState({ view: "map" }, "", "/");
      focusWater(id);
      return;
    }
    if (afterClose) {
      const next = afterClose;
      afterClose = null;
      hidePanel();
      next();
      return;
    }
    const parsed = parseLocation();
    if (parsed.kind) {
      if (parsed.view) setView(parsed.view, { history: false });
      renderPanel(parsed.kind, parsed.id);
      return;
    }
    hidePanel();
    if (parsed.view) setView(parsed.view, { history: false });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if ($("#detail").classList.contains("open")) {
        closePanelFromUI();
        return;
      }
      if (selectedWaterId) {
        clearWaterSelection();
        return;
      }
      const field = document.activeElement;
      if (field && (field.id === "q-map" || field.id === "q-guide") && field.value) {
        field.value = "";
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !isTyping(event.target)) {
      const field = state.view === "guide" ? $("#q-guide") : state.view === "map" ? $("#q-map") : null;
      if (!field) return;
      event.preventDefault();
      field.focus();
    }
  });
}

function init() {
  loadStore();
  applyLowLight();
  restoreSession();
  fillSpeciesFilter();
  fillLogSelects();
  applyControls();
  renderMarks();
  renderSpecies();
  renderLog();
  if (state.marks.size) scoreId();
  setView(state.view, { history: false });
  try {
    initMap();
  } catch (error) {
    console.error(error);
    map = null;
    mapReady = false;
    showMapMessage("The map could not be opened. The water list still works.");
    renderWaters();
  }
  bind();
  refreshToday();
  watchForAppUpdate();
  watchMapSize();
  restoreFromLocation();
  setOnline(navigator.onLine);
  if ("caches" in window) ensureMapArchive().catch(() => showOfflineStatus("The map could not be saved. Stay on this page with service and try again."));
  booting = false;
  persistSession();
  if ("serviceWorker" in navigator) {
    let reloading = false;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", init);
