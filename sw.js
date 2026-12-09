const SHELL = "castsd-shell-v9";
const MAP_CACHE = "castsd-map";
const SATELLITE_CACHE = "castsd-satellite";

const PRECACHE = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/data.js",
  "/logic.js",
  "/manifest.json",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/fonts/fraunces-latin.woff2",
  "/fonts/fraunces-latin-italic.woff2",
  "/fonts/outfit-latin.woff2",
  "/vendor/maplibre/maplibre-gl.css",
  "/vendor/maplibre/maplibre-gl.js",
  "/vendor/maplibre/pmtiles.js",
  "/maps/glyphs/Outfit%20Regular/0-255.pbf",
  "/maps/glyphs/Outfit%20Regular/256-511.pbf",
  "/maps/glyphs/Outfit%20Regular/512-767.pbf",
  "/maps/map.json",
  "/maps/us-context.geojson",
];

let mapBytes = null;
let mapBytesUrl = "";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SHELL && key !== MAP_CACHE && key !== SATELLITE_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.hostname === "basemap.nationalmap.gov" || url.pathname.startsWith("/tiles/terrain/")) {
    event.respondWith(cacheFirst(request, SATELLITE_CACHE));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith(".pmtiles")) {
    event.respondWith(serveMapArchive(request, url));
    return;
  }

  if (isAppCode(request, url)) {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});

function isAppCode(request, url) {
  if (request.mode === "navigate") return true;
  const accept = request.headers.get("accept") || "";
  if (accept.includes("text/html")) return true;
  const path = url.pathname;
  return path.endsWith(".html") || path.endsWith(".js") || path.endsWith(".css");
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (request.mode === "navigate" || (request.headers.get("accept") || "").includes("text/html")) {
      return (await cache.match("/index.html")) || (await cache.match("/"));
    }
    return new Response("Offline and not saved.", { status: 504 });
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    return new Response("", { status: 504 });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then((response) => {
      if (response && response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => cached);

  return cached || refresh;
}

function archiveKey(url) {
  const clean = new URL(url.pathname, self.location.origin);
  return new Request(clean.toString());
}

async function archiveBuffer(cache, url) {
  const key = url.pathname;
  if (mapBytes && mapBytesUrl === key) return mapBytes;
  const cached = await cache.match(archiveKey(url));
  if (!cached) return null;
  mapBytes = await cached.arrayBuffer();
  mapBytesUrl = key;
  return mapBytes;
}

async function serveMapArchive(request, url) {
  const cache = await caches.open(MAP_CACHE);
  if (self.navigator.onLine && !mapBytes) {
    try {
      const live = await fetch(request);
      if (live && (live.ok || live.status === 206)) return live;
    } catch (error) {
      /* Fall through to the saved archive. */
    }
  }
  const bytes = await archiveBuffer(cache, url);
  if (!bytes) {
    try {
      return await fetch(request);
    } catch (error) {
      return new Response("Map not saved on this device yet.", { status: 503 });
    }
  }

  const headers = {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  };
  const range = request.headers.get("range");
  if (!range) {
    headers["Content-Length"] = String(bytes.byteLength);
    return new Response(bytes, { status: 200, headers });
  }

  const match = /bytes=(\d+)-(\d*)/.exec(range);
  if (!match) return new Response(bytes, { status: 200, headers });
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : bytes.byteLength - 1;
  if (start > end || start >= bytes.byteLength) {
    return new Response(null, {
      status: 416,
      headers: { "Content-Range": `bytes */${bytes.byteLength}` },
    });
  }
  const slice = bytes.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(slice.byteLength),
      "Content-Range": `bytes ${start}-${end}/${bytes.byteLength}`,
    },
  });
}
