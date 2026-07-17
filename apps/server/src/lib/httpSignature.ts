import { createHash, createSign, createVerify, generateKeyPairSync } from 'node:crypto';

// HTTP Signatures (draft-cavage-http-signatures, RSA-SHA256) — der De-facto-
// Standard im Fediverse (PeerTube, Mastodon, …).

export function generateRsaKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

export function sha256Digest(body: string): string {
  return `SHA-256=${createHash('sha256').update(body).digest('base64')}`;
}

export interface SignedHeaders {
  [name: string]: string;
}

// Signiert eine ausgehende Anfrage; gibt die zu sendenden Header zurück.
export function signRequest(opts: {
  keyId: string;
  privateKeyPem: string;
  method: string;
  url: string;
  body?: string;
}): SignedHeaders {
  const target = new URL(opts.url);
  const date = new Date().toUTCString();
  const headers: SignedHeaders = {
    host: target.host,
    date,
  };
  const signedHeaderNames = ['(request-target)', 'host', 'date'];

  if (opts.body !== undefined) {
    headers.digest = sha256Digest(opts.body);
    signedHeaderNames.push('digest');
  }

  const signingString = signedHeaderNames
    .map((name) => {
      if (name === '(request-target)') {
        return `(request-target): ${opts.method.toLowerCase()} ${target.pathname}${target.search}`;
      }
      return `${name}: ${headers[name]}`;
    })
    .join('\n');

  const signature = createSign('RSA-SHA256')
    .update(signingString)
    .sign(opts.privateKeyPem, 'base64');
  headers.signature = [
    `keyId="${opts.keyId}"`,
    'algorithm="rsa-sha256"',
    `headers="${signedHeaderNames.join(' ')}"`,
    `signature="${signature}"`,
  ].join(',');
  return headers;
}

export interface ParsedSignature {
  keyId: string;
  headers: string[];
  signature: string;
}

export function parseSignatureHeader(header: string): ParsedSignature | null {
  const parts: Record<string, string> = {};
  for (const match of header.matchAll(/(\w+)="([^"]*)"/g)) {
    parts[match[1]!] = match[2]!;
  }
  if (!parts.keyId || !parts.signature) return null;
  return {
    keyId: parts.keyId,
    headers: (parts.headers ?? 'date').split(' '),
    signature: parts.signature,
  };
}

// Verifiziert eine eingehende Anfrage gegen den Public Key des Absenders.
export function verifySignature(opts: {
  parsed: ParsedSignature;
  publicKeyPem: string;
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const signingString = opts.parsed.headers
    .map((name) => {
      if (name === '(request-target)') {
        return `(request-target): ${opts.method.toLowerCase()} ${opts.path}`;
      }
      const value = opts.headers[name];
      return `${name}: ${Array.isArray(value) ? value.join(', ') : (value ?? '')}`;
    })
    .join('\n');
  try {
    return createVerify('RSA-SHA256')
      .update(signingString)
      .verify(opts.publicKeyPem, opts.parsed.signature, 'base64');
  } catch {
    return false;
  }
}
