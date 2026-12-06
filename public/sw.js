/* ODONTOPROVAS IA — service worker mínimo.
   Existe só para permitir a instalação do app na tela inicial
   (o navegador exige um service worker com fetch). Não faz cache
   de nada: cada pedido vai direto à rede, então o app nunca fica
   desatualizado por causa dele. */
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
