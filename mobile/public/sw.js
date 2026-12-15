// Remove the legacy Vite PWA worker and its caches, then reload open clients.
self.addEventListener('install', () => self.skipWaiting());

async function deleteCache(key) {
  try {
    return await caches.delete(key) || !(await caches.keys()).includes(key);
  } catch {
    return false;
  }
}

async function clearCaches() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const keys = await caches.keys();
    if (!keys.length) return;
    const deletions = await Promise.all(keys.map(deleteCache));
    if (deletions.every(Boolean) && !(await caches.keys()).length) return;
  }
  if ((await caches.keys()).length) throw new Error('Legacy cache cleanup failed');
}

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await clearCaches();
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    await Promise.all(clients.map((client) => client.navigate(client.url).catch(() => undefined)));
  })());
});
