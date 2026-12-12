import { networkInterfaces } from 'node:os';
import { createSocket } from 'node:dgram';

const addresses = Object.entries(networkInterfaces()).flatMap(([name, items]) => items.map(item => ({ ...item, name })))
  .filter(item => item.family === 'IPv4' && !item.internal);
async function defaultRouteAddress() {
  // Connecting a UDP socket selects the local route; no datagram is sent.
  return new Promise(resolve => {
    const socket = createSocket('udp4');
    const timer = setTimeout(() => finish(null), 1500);
    let done = false;
    const finish = address => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(address);
    };
    socket.once('error', () => finish(null));
    try { socket.connect(53, '1.1.1.1', () => finish(socket.address().address)); }
    catch { finish(null); }
  });
}
const routeAddress = process.env.PUBLIC_ORIGIN ? null : await defaultRouteAddress();
const privateAddress = addresses.find(item => item.address === routeAddress)
  ?? addresses.find(item => /wi-?fi|wlan/i.test(item.name))
  ?? addresses.find(item => /^192\.168\./.test(item.address))
  ?? addresses.find(item => /^10\./.test(item.address))
  ?? addresses.find(item => /^172\.(1[6-9]|2\d|3[01])\./.test(item.address));
if (!process.env.PUBLIC_ORIGIN) {
  if (!privateAddress) throw new Error('Nie wykryto adresu sieci lokalnej. Ustaw PUBLIC_ORIGIN w pliku .env.');
  process.env.PUBLIC_ORIGIN = `http://${privateAddress.address}:${process.env.PORT ?? 3000}`;
}
await import('../server/index.js');
