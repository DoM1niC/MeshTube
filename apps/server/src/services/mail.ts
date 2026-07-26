// E-Mail-Versand über den in den Admin-Einstellungen hinterlegten SMTP-Server.
// smtpUrl leer ⇒ Versand aus; Aufrufer prüfen mailEnabled() und verhalten sich
// dann degradiert (z. B. kein Passwort-Reset möglich). Nodemailer versteht
// smtp(s)://user:pass@host:port-URLs direkt.
import nodemailer from 'nodemailer';
import { env, isTest } from '../env.js';
import { getSettings } from './settings.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

// Im Test werden Mails nicht verschickt, sondern hier gesammelt — die Tests
// extrahieren daraus die Token-Links.
export const sentMailsForTest: OutgoingMail[] = [];

export async function mailEnabled(): Promise<boolean> {
  if (isTest) return true;
  const { smtpUrl } = await getSettings();
  return smtpUrl.trim() !== '';
}

// Absender-Anzeigename = Instanzname (Anführungszeichen raus, sonst zerlegt es
// den Header). mailFrom aus den Einstellungen hat weiterhin Vorrang.
function defaultFrom(instanceName: string): string {
  const name = instanceName.replace(/["<>\\]/g, '').trim() || 'MeshTube';
  try {
    return `${name} <no-reply@${new URL(env.PUBLIC_BASE_URL).hostname}>`;
  } catch {
    return `${name} <no-reply@localhost>`;
  }
}

/**
 * Verschickt eine Text-Mail (fire-and-forget-tauglich: wirft bei Fehlern —
 * Aufrufer entscheiden, ob das den Request scheitern lassen soll).
 */
export async function sendMail(mail: OutgoingMail): Promise<void> {
  if (isTest) {
    sentMailsForTest.push(mail);
    return;
  }
  const settings = await getSettings();
  const smtpUrl = settings.smtpUrl.trim();
  if (!smtpUrl) throw new Error('SMTP ist nicht konfiguriert.');
  const transport = nodemailer.createTransport(smtpUrl);
  await transport.sendMail({
    from: settings.mailFrom.trim() || defaultFrom(settings.instanceName),
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
  });
}
