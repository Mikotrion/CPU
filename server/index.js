import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { createApp } from './app.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT musi być poprawnym numerem portu.');
const origin = process.env.PUBLIC_ORIGIN ?? `http://localhost:${port}`;
const database = resolve(root, process.env.DB_PATH ?? 'data/behavioguard.sqlite');
mkdirSync(resolve(database, '..'), { recursive: true });
if (Boolean(process.env.TLS_CERT) !== Boolean(process.env.TLS_KEY)) throw new Error('Podaj TLS_CERT oraz TLS_KEY.');
const tls = process.env.TLS_CERT ? {
  cert: readFileSync(resolve(root, process.env.TLS_CERT)),
  key: readFileSync(resolve(root, process.env.TLS_KEY))
} : undefined;
if (origin.startsWith('https:') && !tls) throw new Error('HTTPS wymaga TLS_CERT i TLS_KEY.');
if (tls && !origin.startsWith('https:')) throw new Error('Przy TLS ustaw PUBLIC_ORIGIN na https://…');
const store = new Store(database);
const { server } = createApp({ store, origin, tls });
server.listen(port, '0.0.0.0', () => {
  console.log(`CPU · Behavio\nKomputer: ${origin}\nTelefon:  ${origin}/mobile/\nZatrzymanie: Ctrl+C`);
  if (origin.startsWith('http:')) console.log('HTTP: po zalogowaniu na telefonie wybierz „Zrób zdjęcie kodu QR”. Certyfikat nie jest potrzebny.');
});
server.on('error', error => { console.error(`Nie można uruchomić serwera: ${error.code}`); process.exitCode = 1; store.close(); });
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => {
  server.close(() => { store.close(); process.exit(0); });
  server.closeIdleConnections();
});
