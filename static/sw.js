// 2MIX STAGE デンモク — service worker.
// Only here so the page can be installed ("add to home screen"). It caches nothing: the queue and the
// player state must always come live from the desktop server (docs/mobile-remote.md §4).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
