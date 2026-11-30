'use strict';

const CACHE_NAME = 'rideasevx-shell-v33';
const APP_SHELL = [
  './',
  './index.html',
  './app.js?v=24',
  './style.css?v=2',
  './manifest.json',
  './easypaisa-qr.png',
  './assets/ev-bike-blue.png',
  './assets/ev-charging-bike.jpg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith('rideasevx-shell-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  // Media playback sends Range requests that need a 206 partial response; serving the cached full 200 cuts audio short.
  if (request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return await cache.match('./index.html') || new Response('App shell unavailable offline.', { status: 503 });
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(cache => cache.match(request)).then(cached => cached || fetch(request))
  );
});
