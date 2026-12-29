// Horarium's service worker: only notifications. It keeps no copy of pages or data, so the app always shows what
// the server has now (nothing about patients stays on a phone here), and a new version needs no cache clearing.
// Notifications come from src/push.ts on the server: { title, body, url, tag }.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(message.title || "Horarium", {
      body: message.body || "",
      tag: message.tag || undefined,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      lang: "pl",
      data: { url: message.url || "/terminarz" },
    }),
  );
});

/** Only an address inside Horarium is ever opened from a notification. */
function target(url) {
  const resolved = new URL(url || "/terminarz", self.location.origin);
  return resolved.origin === self.location.origin ? resolved.pathname + resolved.search : "/terminarz";
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = target(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        // The open app goes there itself (src/main.tsx), keeping what it has loaded and the login.
        await open.focus();
        open.postMessage({ type: "horarium:open", url });
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
