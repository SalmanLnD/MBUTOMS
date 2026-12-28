// Sunset worker: stop handling TOMS pushes and remove the former worker.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim();
  const notifications = await self.registration.getNotifications();
  notifications.forEach(notification => notification.close());
  await self.registration.unregister();
})()));
