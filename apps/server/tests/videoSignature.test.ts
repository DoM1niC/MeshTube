import { describe, expect, it } from 'vitest';
import { contentMatchesExtension, sniffContainer } from '../src/lib/videoSignature.js';

const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

describe('Container-Erkennung beim Upload', () => {
  it('erkennt ISO-BMFF (mp4/mov) an der ersten Box', () => {
    expect(sniffContainer(bytes([0, 0, 0, 0x18], 'ftypisom'))).toBe('isobmff');
    expect(sniffContainer(bytes([0, 0, 0, 0x08], 'wide'))).toBe('isobmff');
    expect(sniffContainer(bytes([0, 0, 0, 0x08], 'moov'))).toBe('isobmff');
  });

  it('erkennt Matroska/WebM am EBML-Kopf', () => {
    expect(sniffContainer(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x01]))).toBe('matroska');
  });

  it('erkennt Fremdes nicht', () => {
    expect(sniffContainer(bytes('Das ist Text'))).toBeNull();
    expect(sniffContainer(bytes([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(sniffContainer(bytes([0, 0]))).toBeNull();
  });

  it('prüft nur die Container-Familie, nicht die genaue Endung', () => {
    const mp4 = bytes([0, 0, 0, 0x18], 'ftypqt  ');
    const mkv = bytes([0x1a, 0x45, 0xdf, 0xa3]);
    expect(contentMatchesExtension('mp4', mp4)).toBe(true);
    expect(contentMatchesExtension('MOV', mp4)).toBe(true);
    expect(contentMatchesExtension('webm', mkv)).toBe(true);
    expect(contentMatchesExtension('mkv', mp4)).toBe(false);
    expect(contentMatchesExtension('mp4', mkv)).toBe(false);
    // Unbekannte Endung: entscheidet weiter der Runner
    expect(contentMatchesExtension('avi', bytes('RIFF'))).toBe(true);
  });
});
