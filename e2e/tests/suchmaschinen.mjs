// Suchmaschinen: robots.txt und Sitemap kommen durch den Web-Proxy vom
// API-Server; Watch-Seiten tragen im SSR-HTML ein schema.org-VideoObject
// (Crawler führen kein JavaScript aus) — nicht gelistete dagegen noindex.

function jsonLdOf(html) {
  const match = html.match(/<script type="application\/ld\+json">([^<]*)<\/script>/);
  return match ? JSON.parse(match[1]) : null;
}

export default async function (t) {
  const { ids, cookie } = t.data;

  const robots = await fetch(`${t.base}/robots.txt`);
  const robotsText = await robots.text();
  t.check(
    'robots.txt über das Web erreichbar, sperrt /api/, nennt die Sitemap',
    robots.ok &&
      robotsText.includes('Disallow: /api/') &&
      /Sitemap: .+\/sitemap\.xml/.test(robotsText),
    robotsText.slice(0, 200),
  );
  const index = await (await fetch(`${t.base}/sitemap.xml`)).text();
  const firstVideos = await (await fetch(`${t.base}/sitemaps/videos/1.xml`)).text();
  t.check(
    'Sitemap-Index + Video-Sitemap mit den Testvideos',
    index.includes('/sitemaps/videos/1.xml') && firstVideos.includes(`/watch/${ids.V1}`),
  );

  const video = await (
    await fetch(`${t.apiBase}/api/v1/videos/${ids.V1}`, { headers: { cookie } })
  ).json();
  const watchHtml = await (await fetch(`${t.base}/watch/${ids.V1}`)).text();
  const ld = jsonLdOf(watchHtml);
  t.check(
    'Watch-Seite: VideoObject im SSR-HTML (Titel, Vorschaubild, Dauer, Player)',
    ld?.['@type'] === 'VideoObject' &&
      ld.name === video.title &&
      Array.isArray(ld.thumbnailUrl) &&
      /^https?:\/\//.test(ld.thumbnailUrl[0]) &&
      /^PT/.test(ld.duration ?? '') &&
      ld.embedUrl?.endsWith(`/embed/${ids.V1}`),
    JSON.stringify(ld)?.slice(0, 300),
  );
  t.check('… und kein noindex', !watchHtml.includes('name="robots"'));

  // Nicht gelistet: per Link erreichbar, aber nicht in der Suche
  const setVisibility = (visibility) =>
    fetch(`${t.apiBase}/api/v1/videos/${ids.V2}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ visibility }),
    });
  await setVisibility('unlisted');
  const unlisted = await (await fetch(`${t.base}/watch/${ids.V2}`)).text();
  await setVisibility('public');
  t.check(
    'Nicht gelistetes Video: noindex, kein VideoObject',
    unlisted.includes('<meta name="robots" content="noindex"') && jsonLdOf(unlisted) === null,
  );
}
