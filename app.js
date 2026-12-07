const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const MITCHELL = { lat: 43.71, lng: -98.03, zoom: 9 };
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
        origin: state.origin,
      })
    );
  } catch (error) {
    /* Session storage is a convenience, not the source of truth. */
  }
}

function restoreSession() {
  if (parseHash(location.hash)) return;
  let raw;
  try {
    raw = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
  } catch (error) {
    return;
  }
  if (!raw || typeof raw !== "object") return;
  if (VIEWS.includes(raw.view)) state.view = raw.view;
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
    if (map) map.invalidateSize();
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

function setView(name) {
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
  persistSession();
}

function setCardOpen(open) {
  if (open && map) map.closePopup();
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
  url.hash = `${kind}-${id}`;
  return url.toString();
}

function sunHtml(water) {
  const zone = CastLogic.zoneForLongitude(water.lng);
  const today = CastLogic.civilDate(zone, new Date());
  const times = CastLogic.sunTimes(water.lat, water.lng, today.year, today.month, today.day);
  return `<div class="sun-row">
      <div><b>Sunrise</b>${escapeHtml(CastLogic.formatClock(times.sunrise, zone))}</div>
      <div><b>Sunset</b>${escapeHtml(CastLogic.formatClock(times.sunset, zone))}</div>
    </div>
    <p class="fine">Calculated for this water today. Not a forecast.</p>`;
}

function renderWater(id) {
  const water = waterById(id);
  const panel = $("#detail");
  if (!water) {
    hidePanel();
    return;
  }
  panelKind = "water";
  panelId = id;
  const miles = state.origin ? formatMiles(milesBetween(state.origin, water)) : "";
  const alert = water.alert ? `<p class="alert-banner">${escapeHtml(water.alert)}</p>` : "";
  const access = water.access ? `<div class="fact"><b>Public access</b>${escapeHtml(water.access)}</div>` : "";
  panel.classList.add("open");
  setCardOpen(true);
  setTitle(water.name);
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
    <p class="prose">${escapeHtml(water.notes)}</p>
    <div class="badges">
      <span class="badge">${escapeHtml(water.acres)} ac</span>
      <span class="badge">Checked ${escapeHtml(water.checked)}</span>
      ${miles ? `<span class="badge">${escapeHtml(miles)} away</span>` : ""}
    </div>
    ${sunHtml(water)}
    <label class="form-field">Private note
      <textarea id="water-note" data-note="${escapeHtml(water.id)}" maxlength="500" placeholder="Ramp, wind, what worked. Stays on this device.">${escapeHtml(noteFor(water.id))}</textarea>
    </label>
    <div class="grid-facts">
      ${access}
      <div class="fact"><b>Species in this guide</b>${speciesChips(water.species)}</div>
      <div class="fact"><b>Coordinates</b>${escapeHtml(coordText(water))} <button class="text-btn" type="button" data-copy-coord>Copy</button></div>
      <div class="fact"><b>Source</b><a href="${water.sourceUrl}" target="_blank" rel="noopener">${escapeHtml(water.source)}</a></div>
      <div class="fact"><b>Field note</b>Confirm seasons and limits in the ${handbookLink()} before you keep fish.</div>
    </div>
    <div class="id-actions">
      <button class="primary" type="button" data-show-map="${escapeHtml(water.id)}">Show on map</button>
      <a class="ghost" href="${directionsUrl(water)}" target="_blank" rel="noopener">Directions</a>
      <a class="ghost" href="${weatherUrl(water)}" target="_blank" rel="noopener">Weather</a>
      <button class="ghost" type="button" data-log-water="${escapeHtml(water.id)}">Log a catch</button>
    </div>`;
  focusPanel();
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
  rememberFocus();
  if (kind === "water") renderWater(id);
  else renderSpeciesDetail(id);
}

function openPanel(kind, id) {
  renderPanel(kind, id);
  const current = history.state;
  if (!current || current.castsd !== kind || current.id !== id) {
    const depth = (current && current.depth ? current.depth : 0) + 1;
    history.pushState({ castsd: kind, id, depth }, "", `#${kind}-${id}`);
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
    history.replaceState(null, "", location.pathname + location.search);
  }
  hidePanel();
  if (next) next();
}

function closePanelFromUI() {
  leavePanels(null);
}

function showOnMap(id) {
  pendingMapId = id;
  const depth = history.state?.depth || 0;
  if (depth > 0) {
    history.go(-depth);
    return;
  }
  if (history.state?.castsd) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  focusWater(id);
}

function focusWater(id) {
  pendingMapId = null;
  hidePanel();
  setView("map");
  const water = waterById(id);
  if (!map || !water) return;
  const animate = !prefersReduced();
  window.setTimeout(() => {
    if (!map) return;
    map.invalidateSize();
    map.setView([water.lat, water.lng], 12, { animate });
    const marker = markerById.get(id);
    if (marker) {
      marker.openPopup();
      return;
    }
    const popup = L.popup({
      closeButton: true,
      autoPanPaddingTopLeft: [16, 96],
      autoPanPaddingBottomRight: [16, 24],
    })
      .setLatLng([water.lat, water.lng])
      .setContent(popupHtml(water))
      .openOn(map);
    const button = popup.getElement()?.querySelector(".popup-go");
    if (button) button.onclick = () => openPanel("water", water.id);
  }, 60);
}

function popupHtml(water) {
  const miles = state.origin
    ? `<p class="popup-sub">${escapeHtml(formatMiles(milesBetween(state.origin, water)))} away</p>`
    : "";
  return `<p class="popup-name">${escapeHtml(water.name)}</p><p class="popup-sub">${escapeHtml(water.kind)}</p>${miles}<button class="popup-go" type="button">Open field card</button>`;
}

function fitWaters(list) {
  if (!map || !list.length) return;
  const animate = !prefersReduced();
  if (list.length === 1) {
    map.setView([list[0].lat, list[0].lng], 11, { animate });
    return;
  }
  const bounds = L.latLngBounds(list.map((water) => [water.lat, water.lng]));
  map.fitBounds(bounds, {
    paddingTopLeft: [28, 88],
    paddingBottomRight: [28, 36],
    maxZoom: 11,
    animate,
  });
}

function scheduleFit() {
  window.clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    if (!map) return;
    const animate = !prefersReduced();
    if (!filtersActive()) {
      if (state.origin) map.setView([state.origin.lat, state.origin.lng], Math.max(map.getZoom(), 9), { animate });
      else map.setView([MITCHELL.lat, MITCHELL.lng], MITCHELL.zoom, { animate });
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

function renderWaters() {
  const list = filteredWaters();
  $("#water-count").textContent = plural(list.length, "water", "waters");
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
  syncMarkers(list);
}

function syncMarkers(list) {
  if (!map) return;
  const origin = state.origin ? `${state.origin.lat.toFixed(3)},${state.origin.lng.toFixed(3)}` : "";
  const nextKey = `${origin}|${list.map((water) => water.id).join(",")}`;
  if (nextKey === markerKey) return;
  markerKey = nextKey;
  markers.forEach((marker) => map.removeLayer(marker));
  markers = [];
  markerById.clear();
  list.forEach((water) => {
    const marker = L.circleMarker([water.lat, water.lng], {
      radius: 7,
      color: "#1a2420",
      weight: 1,
      fillColor: "#c4a574",
      fillOpacity: 0.95,
    }).addTo(map);
    marker.bindPopup(popupHtml(water), {
      autoPan: true,
      autoPanPaddingTopLeft: [16, 96],
      autoPanPaddingBottomRight: [16, 24],
    });
    marker.on("popupopen", () => {
      const button = marker.getPopup().getElement()?.querySelector(".popup-go");
      if (button) button.onclick = () => openPanel("water", water.id);
    });
    markers.push(marker);
    markerById.set(water.id, marker);
  });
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
  const rows = result.ranked
    .map(
      (entry) => `<button class="rank" type="button" data-sp="${escapeHtml(entry.id)}">
        <span>${escapeHtml(entry.name)}<br><small class="meta">${entry.hits} of ${entry.picked} marks you picked · ${entry.hits} of ${entry.marks} field marks</small></span>
      </button>`
    )
    .join("");
  const banner = result.low
    ? `<p class="low-conf">Low confidence. Check with the ${handbookLink()}.</p>`
    : "";
  const conflict = conflictText ? `<p class="fine">These marks disagree: ${escapeHtml(conflictText)}.</p>` : "";
  const heading = result.low ? "Possible matches" : "Most likely";
  const empty = result.ranked.length ? "" : `<p class="empty">No species in this guide shares those marks.</p>`;
  box.innerHTML = `${banner}${conflict}
    <p class="kicker">Field match</p>
    <h2 class="result-title">${heading}</h2>
    ${rows || empty}
    <p class="prose result-note">This matches the field guide. It does not read the photo.</p>`;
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
  if (!map || !state.origin) return;
  if (hereMarker) map.removeLayer(hereMarker);
  hereMarker = L.circleMarker([state.origin.lat, state.origin.lng], {
    radius: 8,
    color: "#efe6d4",
    weight: 3,
    fillColor: "#7aa39a",
    fillOpacity: 1,
  }).addTo(map);
  hereMarker.bindPopup("You are here", { autoPan: false });
}

function initMap() {
  if (typeof L === "undefined") throw new Error("Leaflet failed to load");
  delete L.Icon.Default.prototype._getIconUrl;
  L.Icon.Default.mergeOptions({
    iconRetinaUrl: "vendor/leaflet/images/marker-icon-2x.png",
    iconUrl: "vendor/leaflet/images/marker-icon.png",
    shadowUrl: "vendor/leaflet/images/marker-shadow.png",
  });
  const animate = !prefersReduced();
  map = L.map("map", { zoomControl: false, fadeAnimation: animate, zoomAnimation: animate }).setView(
    [MITCHELL.lat, MITCHELL.lng],
    MITCHELL.zoom
  );
  map.attributionControl.setPosition("bottomleft");
  L.control.zoom({ position: "bottomright" }).addTo(map);
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  }).addTo(map);
  let sawTile = false;
  tiles.on("tileload", () => {
    sawTile = true;
    hideMapMessage();
  });
  tiles.on("tileerror", () => {
    if (sawTile) return;
    showMapMessage(navigator.onLine ? "Map tiles did not load. The water list still works." : "Map unavailable offline");
  });
  const mapEl = $("#map");
  mapEl.setAttribute("role", "region");
  mapEl.setAttribute("aria-label", "Map of public waters in this guide");
  mapReady = true;
  renderWaters();
  placeHereMarker();
  if (state.origin && !filtersActive()) {
    map.setView([state.origin.lat, state.origin.lng], 9, { animate: false });
  } else if (filtersActive()) {
    scheduleFit();
  }
  if (!navigator.onLine) showMapMessage("Map unavailable offline");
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

function showPhoto(file) {
  if (!file || !String(file.type || "").startsWith("image/")) {
    toast("Choose a photo.");
    return;
  }
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = URL.createObjectURL(file);
  const image = $("#preview");
  image.src = photoUrl;
  image.alt = "Reference photo. Not used for identification.";
  image.hidden = false;
  $("#drop-copy").hidden = true;
  $("#photo-note").hidden = false;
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
      map.setView([state.origin.lat, state.origin.lng], Math.max(map.getZoom(), 9), { animate: !prefersReduced() });
      window.setTimeout(() => {
        if (!hereMarker) return;
        hereMarker.openPopup();
        const popup = hereMarker.getPopup()?.getElement();
        const overlay = document.querySelector(".map-overlay");
        if (!popup || !overlay) return;
        const overlap = overlay.getBoundingClientRect().bottom - popup.getBoundingClientRect().top + 8;
        if (overlap > 0) map.panBy([0, -overlap], { animate: !prefersReduced() });
      }, 280);
    }
    markerKey = "";
    renderWaters();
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
  $("#net-status").hidden = online;
  if (!mapReady) return;
  if (!online) showMapMessage("Map unavailable offline");
  else hideMapMessage();
}

function parseHash(hash) {
  const match = String(hash || "").match(/^#(water|species)-([a-z0-9-]+)$/);
  if (!match) return null;
  const kind = match[1];
  const id = match[2];
  if (kind === "water" && !waterById(id)) return null;
  if (kind === "species" && !speciesById(id)) return null;
  return { kind, id };
}

function restoreFromLocation() {
  const parsed = parseHash(location.hash);
  if (!parsed) return;
  renderPanel(parsed.kind, parsed.id);
  history.replaceState({ castsd: parsed.kind, id: parsed.id, depth: 0 }, "", location.hash);
}

function saveLog(event) {
  event.preventDefault();
  const entry = {
    id: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `log-${Date.now()}`,
    at: $("#log-date").value,
    waterId: $("#log-water").value,
    speciesId: $("#log-species").value,
    kept: state.logKept,
    note: $("#log-note").value.trim().slice(0, 500),
    created: Date.now(),
  };
  if (!entry.at) return;
  if (!entry.waterId && !entry.speciesId && !entry.note) {
    toast("Add a water, a species, or a note.");
    return;
  }
  store.log = [entry, ...store.log].slice(0, 200);
  persistStore();
  $("#log-note").value = "";
  setKept(false);
  renderLog();
  toast("Saved on this device.");
}

function isTyping(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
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
    renderMarks();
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
  $("#photo").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) showPhoto(file);
  });

  $("#detail").addEventListener("click", (event) => {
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
  });
  $("#detail").addEventListener("input", (event) => {
    const box = event.target.closest("#water-note");
    if (!box) return;
    const id = box.dataset.note;
    if (!waterById(id)) return;
    store.notes[id] = box.value.slice(0, 500);
    persistStore();
  });

  $("#locate").addEventListener("click", onLocate);
  $("#log-form").addEventListener("submit", saveLog);
  $("#log-kept").addEventListener("click", () => setKept(true));
  $("#log-released").addEventListener("click", () => setKept(false));
  $("#log-list").addEventListener("click", (event) => {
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
  window.addEventListener("online", () => setOnline(true));

  window.addEventListener("hashchange", () => {
    const parsed = parseHash(location.hash);
    const current = history.state;
    if (parsed && current && current.castsd === parsed.kind && current.id === parsed.id) return;
    if (!parsed) {
      if ($("#detail").classList.contains("open")) hidePanel();
      return;
    }
    renderPanel(parsed.kind, parsed.id);
    history.replaceState({ castsd: parsed.kind, id: parsed.id, depth: current?.depth || 0 }, "", location.hash);
  });

  window.addEventListener("popstate", () => {
    if (pendingMapId) {
      const id = pendingMapId;
      pendingMapId = null;
      if (history.state?.castsd) {
        history.replaceState(null, "", location.pathname + location.search);
      }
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
    const next = history.state;
    if (next && next.castsd) renderPanel(next.castsd, next.id);
    else hidePanel();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if ($("#detail").classList.contains("open")) {
        closePanelFromUI();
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
  setView(state.view);
  try {
    initMap();
  } catch (error) {
    console.error(error);
    map = null;
    mapReady = false;
    showMapMessage("Map unavailable offline");
    renderWaters();
  }
  bind();
  watchMapSize();
  restoreFromLocation();
  setOnline(navigator.onLine);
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
