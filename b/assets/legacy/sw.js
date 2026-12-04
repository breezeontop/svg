// Service worker for the Scramjet 1.1.0 engine (Settings > Proxy). It runs one
// of two ways:
//
// - Registered by boot.mjs with this folder as its scope, so it only ever sees
//   proxied pages under ./p/ and never competes with the 2.x worker at the site
//   root (the browser routes each request to the registration with the longest
//   scope). That is a server and a plain SVG build.
// - Embedded in a loader mirror's build (README, "The loader mirror"). A copy
//   cannot register this file: worker scripts are fetched past the loader's
//   worker, and the copy's host has no assets/legacy/. So build-svg.mjs
//   appends this file to the build's own worker, with sj.all.js in place of the
//   importScripts below, and the loader runs it as part of that payload. Its
//   listeners are collected with the 2.x worker's; install and activate never
//   run there.
//
// Paths are relative to this folder, which keeps it working at any base path.

if (navigator.userAgent.includes("Firefox")) {
  Object.defineProperty(globalThis, "crossOriginIsolated", { value: true, writable: false });
}

// This folder. Embedded, the registration is the copy's and build-svg.mjs
// passes this folder under it in breeze$legacyBase.
const BASE = typeof breeze$legacyBase === "string" ? breeze$legacyBase : self.registration.scope;

// The 1.x worker opens its "$scramjet" database at version 1 with no upgrade
// step the moment it is constructed, so if it got there before the page's
// controller.init() it would create the database empty and the config could
// never be saved. Embedded, it always gets there first: the loader runs this
// long before any page asks for the engine. Opening it here first, with the
// same stores 1.1.0's controller creates, comes first in the queue (open
// requests are handled in order) and makes the order not matter.
const STORES = ["config", "cookies", "redirectTrackers", "referrerPolicies", "publicSuffixList"];
{
  const request = indexedDB.open("$scramjet", 1);
  request.onupgradeneeded = () => {
    for (const name of STORES) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
  };
  request.onsuccess = () => request.result.close();
}

importScripts("./sj.all.js");

const { ScramjetServiceWorker } = $scramjetLoadWorker();
const scramjet = new ScramjetServiceWorker();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Only the proxy prefix and the wasm (what boot.mjs configures) go through
// Scramjet; this folder's own files and everything else pass straight through
// without touching the config database.
const PROXIED = [new URL("p/", BASE).href, new URL("sj.wasm.wasm", BASE).href];

async function handle(event) {
  await scramjet.loadConfig();
  // No config yet means boot.mjs has not run init(): nothing can be proxied.
  if (scramjet.config && scramjet.route(event)) return scramjet.fetch(event);
  return fetch(event.request);
}

self.addEventListener("fetch", (event) => {
  if (PROXIED.some((start) => event.request.url.startsWith(start))) event.respondWith(handle(event));
});

// boot.mjs asks for a fresh read after the controller saves its config, so a
// worker that cached an older config (another base path, an older build) does
// not keep routing with it. loadConfig() only reads when nothing is cached.
self.addEventListener("message", (event) => {
  if (!event.data || event.data.breeze$reloadConfig !== true) return;
  scramjet.config = null;
  event.waitUntil(
    scramjet
      .loadConfig()
      .catch(() => {})
      .then(() => event.ports[0]?.postMessage(true)),
  );
});
