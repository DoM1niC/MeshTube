// Kurzlebige Publish-Tickets fürs Browser-WHIP-Streaming. Primär in Valkey
// (multi-instanz-fähig), zusätzlich in-memory als Fallback, falls Valkey nicht
// läuft (Single-Instance-Dev ohne Docker). Der Auth-Hook prüft beide Quellen.

interface Ticket {
  channelId: string;
  expiresAt: number;
}

const tickets = new Map<string, Ticket>();

export function storeTicketInMemory(token: string, channelId: string, ttlSeconds: number): void {
  tickets.set(token, { channelId, expiresAt: Date.now() + ttlSeconds * 1000 });
  // Gelegentliches Aufräumen abgelaufener Tickets
  if (tickets.size > 500) {
    const now = Date.now();
    for (const [key, value] of tickets) if (value.expiresAt < now) tickets.delete(key);
  }
}

export function lookupTicketInMemory(token: string): string | null {
  const ticket = tickets.get(token);
  if (!ticket) return null;
  if (ticket.expiresAt < Date.now()) {
    tickets.delete(token);
    return null;
  }
  return ticket.channelId;
}
