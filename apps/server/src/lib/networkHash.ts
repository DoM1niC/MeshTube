import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { env } from '../env.js';

// Netzadresse eines Zuschauers als nicht umkehrbarer Schlüssel — für Sperren
// und Drosseln von Gästen, die sonst keine dauerhafte Identität haben.
//
// HMAC statt nacktem SHA-256: Den IPv4-Raum (4 Mrd. Adressen) rechnet man in
// Minuten durch, aus einem geleakten Hash wäre die Adresse also sofort wieder
// da. IPv6 zählt als /64 — so viel bekommt ein Anschluss in der Regel, und
// innerhalb davon wechselt ein Gerät die Adresse von selbst (Privacy
// Extensions); eine Sperre auf die volle Adresse hielte keine Stunde.

const key = createHmac('sha256', env.APP_SECRET).update('mt-network').digest();

/** IPv6 in acht ausgeschriebene Gruppen (eingebettetes IPv4 inklusive). */
function expandIPv6(ip: string): string[] | null {
  let address = ip.split('%')[0]!.toLowerCase();
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (v4) {
    const parts = v4[1]!.split('.').map(Number);
    const high = ((parts[0]! << 8) | parts[1]!).toString(16);
    const low = ((parts[2]! << 8) | parts[3]!).toString(16);
    address = `${address.slice(0, -v4[1]!.length)}${high}:${low}`;
  }
  const [head, tail] = address.split('::') as [string, string | undefined];
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  return [...left, ...Array<string>(missing).fill('0'), ...right].map((g) => g.padStart(4, '0'));
}

/** Das Netz, für das eine Sperre gelten soll: IPv4 einzeln, IPv6 als /64. */
export function networkOf(ip: string): string {
  if (isIPv4(ip)) return ip;
  if (isIPv6(ip)) {
    const groups = expandIPv6(ip);
    if (!groups) return ip;
    // IPv4-gemappt (::ffff:a.b.c.d) ist eine IPv4-Adresse
    if (groups.slice(0, 5).every((g) => g === '0000') && groups[5] === 'ffff') {
      const n = (parseInt(groups[6]!, 16) << 16) | parseInt(groups[7]!, 16);
      return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    }
    return `${groups.slice(0, 4).join(':')}::/64`;
  }
  return ip;
}

export function networkHash(ip: string): string {
  return createHmac('sha256', key).update(networkOf(ip)).digest('base64url');
}
