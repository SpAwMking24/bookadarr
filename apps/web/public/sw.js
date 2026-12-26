/* Bookadarr service worker: app shell for offline start-up plus explicit offline books and podcast episodes.
   They are only stored when the user taps "Save offline"; nothing is cached automatically. */
const SHELL = "bookadarr-shell-v1";
const OFFLINE = "bookadarr-offline-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      try {
        await cache.add(new Request("/", { cache: "reload" }));
        const list = await fetch("/assets/precache.json", { cache: "reload" });
        if (list.ok) {
          const files = await list.json();
          await Promise.all(
            files.map((file) => cache.add(file).catch(() => undefined)),
          );
        }
      } catch {
        // Installing offline support must never block the app.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("bookadarr-shell-") && key !== SHELL)
          await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

function rangeResponse(cached, header) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || "");
  if (!match) return cached;
  return cached.blob().then((blob) => {
    const size = blob.size;
    let start = match[1] === "" ? Math.max(0, size - Number(match[2])) : Number(match[1]);
    let end = match[1] === "" || match[2] === "" ? size - 1 : Number(match[2]);
    end = Math.min(end, size - 1);
    if (start > end || start >= size)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });
    return new Response(blob.slice(start, end + 1, blob.type), {
      status: 206,
      headers: {
        "Content-Type": cached.headers.get("Content-Type") || blob.type,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Accept-Ranges": "bytes",
      },
    });
  });
}

async function fromOffline(request) {
  const cache = await caches.open(OFFLINE);
  return cache.match(new URL(request.url).pathname + new URL(request.url).search, {
    ignoreVary: true,
  });
}

async function handleApi(request, url) {
  const heavy = /\/api\/(reader\/assets\/[^/]+\/file|listen\/assets\/[^/]+\/tracks\/\d+|podcasts\/episodes\/[^/]+\/(audio|artwork))$/.test(
    url.pathname,
  );
  if (heavy) {
    const cached = await fromOffline(request);
    if (cached) return rangeResponse(cached, request.headers.get("range"));
    return fetch(request);
  }
  try {
    const response = await fetch(request);
    if (response.ok && url.pathname === "/api/auth/me") {
      const cache = await caches.open(OFFLINE);
      await cache.put("/api/auth/me", response.clone());
    }
    return response;
  } catch (error) {
    const cached = await fromOffline(request);
    if (cached) return cached;
    return new Response(JSON.stringify({ detail: "You are offline" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(handleApi(request, url));
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        const hashed = /-[A-Za-z0-9_-]{6,}\.(js|css|woff2?|png|svg)$/.test(url.pathname);
        const cached = await cache.match(request, { ignoreSearch: !hashed });
        if (hashed && cached) return cached;
        try {
          const response = await fetch(request);
          if (response.ok) await cache.put(request, response.clone());
          return response;
        } catch (error) {
          if (cached) return cached;
          throw error;
        }
      })(),
    );
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL);
        try {
          const response = await fetch(request);
          if (response.ok && response.headers.get("content-type")?.includes("text/html"))
            await cache.put("/", response.clone());
          return response;
        } catch (error) {
          const cached = await cache.match("/");
          if (cached) return cached;
          throw error;
        }
      })(),
    );
  }
});
