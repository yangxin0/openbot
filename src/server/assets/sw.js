// OpenBot's service worker: makes the web app installable and opens it
// without a network. It keeps only the app shell (the page, scripts, styles,
// icons) and never caches API data, webhooks, share links or downloads.

const CACHE = "openbot-shell-v1";
const NEVER = [/^\/api\//, /^\/hooks\//, /^\/t\//, /^\/download\//, /^\/install\.sh$/, /^\/sw\.js$/];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add("/")));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (NEVER.some((re) => re.test(url.pathname))) return;

  if (request.mode === "navigate") {
    // The page: fresh from the server when possible, the kept copy when offline.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(CACHE).then((cache) => cache.put("/", response.clone()));
          return response;
        })
        .catch(() => caches.match("/").then((cached) => cached ?? Response.error())),
    );
    return;
  }

  // Scripts, styles and icons: the kept copy at once, refreshed in the background.
  event.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(request).then((cached) => {
        const fresh = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => cached ?? Response.error());
        return cached ?? fresh;
      }),
    ),
  );
});

// Push notifications: what needs you (approvals, vault requests, replies).
// Approvals can be answered from the notification.
self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { title: "OpenBot", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(msg.title || "OpenBot", {
      body: msg.body || "",
      tag: msg.tag,
      data: msg,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      // The card's own Allow: on a desktop approval it covers the rest of the task.
      actions: msg.approvalId
        ? [
            { action: "allow", title: msg.allowsTask ? "Allow for this task" : "Allow once" },
            { action: "deny", title: "Deny" },
          ]
        : [],
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  const msg = event.notification.data || {};
  event.notification.close();
  const open = () =>
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const target = `/${msg.url || ""}`;
      const win = windows[0];
      if (win) return win.navigate(target).then((w) => (w || win).focus());
      return self.clients.openWindow(target);
    });
  if (msg.approvalId && (event.action === "allow" || event.action === "deny")) {
    event.waitUntil(
      fetch(`/api/approvals/${msg.approvalId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: event.action === "allow" && msg.allowsTask ? "run" : event.action }),
        credentials: "same-origin",
      })
        .then((res) => (res.ok ? undefined : open()))
        .catch(open),
    );
    return;
  }
  event.waitUntil(open());
});
