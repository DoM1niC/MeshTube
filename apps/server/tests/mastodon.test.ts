import { describe, expect, it } from 'vitest';
import { htmlToText, parseMastodonProfileUrl } from '../src/lib/mastodon.js';

describe('parseMastodonProfileUrl', () => {
  it('zerlegt Standard-Profil-URLs (host + username)', () => {
    expect(parseMastodonProfileUrl('https://shout.3xd.eu/@fixateur')).toEqual({
      host: 'shout.3xd.eu',
      username: 'fixateur',
    });
    expect(parseMastodonProfileUrl('https://host.tld/@user/')).toEqual({
      host: 'host.tld',
      username: 'user',
    });
    expect(parseMastodonProfileUrl('https://host.tld/web/@user')).toEqual({
      host: 'host.tld',
      username: 'user',
    });
    expect(parseMastodonProfileUrl('https://host.tld/users/user')).toEqual({
      host: 'host.tld',
      username: 'user',
    });
  });

  it('lehnt Nicht-Profil-URLs und ungültige Eingaben ab', () => {
    expect(parseMastodonProfileUrl('https://host.tld/watch?v=x')).toBeNull();
    expect(parseMastodonProfileUrl('https://host.tld/@a@b')).toBeNull(); // Remote-Handle
    expect(parseMastodonProfileUrl('ftp://host.tld/@user')).toBeNull();
    expect(parseMastodonProfileUrl('kein url')).toBeNull();
  });

  it('matcht YouTube-/@handle strukturell (echte Abgrenzung macht der API-Lookup)', () => {
    // parseMastodonProfileUrl kennt nur die Pfadform; resolveMastodonAccount
    // schließt YouTube per fehlendem Mastodon-Lookup aus.
    expect(parseMastodonProfileUrl('https://www.youtube.com/@channel')).toEqual({
      host: 'www.youtube.com',
      username: 'channel',
    });
  });
});

describe('htmlToText', () => {
  it('wandelt Mastodon-Content in Klartext (Umbrüche, Entities)', () => {
    expect(htmlToText('<p>Hallo &amp; Welt</p>')).toBe('Hallo & Welt');
    expect(htmlToText('<p>Zeile1<br>Zeile2</p>')).toBe('Zeile1\nZeile2');
    expect(htmlToText('<p>A</p><p>B</p>')).toBe('A\n\nB');
    expect(htmlToText('<p>Er sagte &#39;hi&#39; &quot;jetzt&quot;</p>')).toBe(
      'Er sagte \'hi\' "jetzt"',
    );
    expect(htmlToText('<p><a href="x">Link</a> Text</p>')).toBe('Link Text');
  });
});
