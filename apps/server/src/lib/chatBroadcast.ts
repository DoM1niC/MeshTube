// Schmale Brücke vom Service-Layer zum Chat-Fan-out.
//
// Der Hub (`app.chatHub`) hängt an der Fastify-Instanz — Services wie
// `liveStreams.ts` haben die nicht. Damit ein Streamende trotzdem ein
// „Chat geleert"-Ereignis an alle offenen Sockets schicken kann, hinterlegt das
// Chat-Plugin hier seine publish-Funktion. Bewusst kein Import in die andere
// Richtung: das würde einen Zyklus Plugin → Service → Plugin aufmachen.

export type ChatPublisher = (streamId: string, event: unknown) => void;

let publisher: ChatPublisher | null = null;

export function setChatPublisher(fn: ChatPublisher): void {
  publisher = fn;
}

/** No-op, solange kein Chat-Plugin registriert ist (z. B. in Unit-Tests). */
export function publishChatEvent(streamId: string, event: unknown): void {
  publisher?.(streamId, event);
}
