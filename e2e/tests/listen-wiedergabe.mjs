// Aus Listen abspielen (docs/listen-wiedergabe.md): Playlist, Tag, Suche und
// „Später ansehen" spielen der Reihe nach — auf der Watch-Seite und im Swipe-Feed.

/** Kürzel (V1 … S3) des gerade offenen Videos */
function current(t, page) {
  const id = new URL(page.url()).pathname.split('/').pop();
  return Object.entries(t.data.ids).find(([, value]) => value === id)?.[0] ?? id;
}

const param = (page, key) => new URL(page.url()).searchParams.get(key);

async function waitForVideo(t, page, key) {
  await page.waitForFunction((id) => location.pathname.endsWith(id), t.data.ids[key], {
    timeout: 10_000,
  });
}

/** Knopf der Player-Steuerleiste (blendet sich ohne Maus aus) */
async function playerButton(page, label) {
  await page.locator('video').first().hover();
  await page.getByRole('button', { name: label, exact: true }).first().click({ force: true });
}

/** Kurz vor Schluss springen — das Ende löst das Autoplay aus */
async function playToEnd(page) {
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return video && Number.isFinite(video.duration) && video.duration > 0;
  });
  await page.evaluate(() => {
    const video = document.querySelector('video');
    video.muted = true;
    video.currentTime = video.duration - 0.3;
    void video.play();
  });
}

export default async function (t) {
  const { ids, playlist } = t.data;

  // ── Playlist: Knöpfe, Links, Reihenfolge, Listenende ─────────────────
  {
    const page = await t.page();
    await page.goto(`${t.base}/playlist/${playlist}`);
    const playVideos = page.getByRole('link', { name: 'Videos abspielen' });
    const playShorts = page.getByRole('link', { name: 'Shorts abspielen' });
    t.check(
      'Playlist: gemischt ⇒ „Videos abspielen" + „Shorts abspielen"',
      (await playVideos.count()) === 1 && (await playShorts.count()) === 1,
    );
    t.check(
      'Playlist: Shorts-Knopf → Swipe-Feed mit ?list=, ohne Daten-Vorladen',
      (await playShorts.getAttribute('href')) === `/shorts/${ids.S2}?list=${playlist}` &&
        (await playShorts.getAttribute('data-sveltekit-preload-data')) === 'off',
    );

    await playVideos.click();
    await waitForVideo(t, page, 'V4');
    const panel = page.locator('aside section').filter({ hasText: 'Meine Liste' });
    await panel.waitFor();
    const text = await panel.innerText();
    t.check('Panel: Inhaber und Position 1 / 3', /Tester · 1 \/ 3/.test(text), text);
    t.check(
      'Panel: nur Videos, in Playlist-Reihenfolge',
      (await panel.locator('a[data-play-id] h3').allInnerTexts()).join(',') ===
        'Video 4,Video 2,Video 6',
    );
    t.check('Panel: „2 Shorts dieser Liste abspielen"', /2 Shorts dieser Liste/.test(text));

    await playToEnd(page);
    await waitForVideo(t, page, 'V2');
    t.check(
      'Autoplay folgt der Playlist (V4 → V2, nicht Kanal V3)',
      param(page, 'list') === playlist,
    );
    await playerButton(page, 'Nächstes Video');
    await waitForVideo(t, page, 'V6');
    await playerButton(page, 'Vorheriges Video');
    await waitForVideo(t, page, 'V2');
    t.check('⏭/⏮ folgen der Playlist (V2 → V6 → V2)', current(t, page) === 'V2');
    await playerButton(page, 'Nächstes Video');
    await waitForVideo(t, page, 'V6');
    await playToEnd(page);
    await waitForVideo(t, page, 'V5');
    t.check(
      'Listenende: weiter mit dem Kanal (V6 → V5), Parameter weg',
      param(page, 'list') === null,
    );
    t.noErrors('Playlist');
  }

  // ── Server-Bild und „Liste verlassen" ────────────────────────────────
  {
    const html = await (
      await fetch(`${t.base}/watch/${ids.V2}?list=${playlist}`, {
        headers: { cookie: t.data.cookie },
      })
    ).text();
    t.check(
      'Panel steht schon im Server-Bild',
      html.includes('Meine Liste') && html.includes('2 / 3'),
    );

    const page = await t.page();
    await page.goto(`${t.base}/watch/${ids.V2}?list=${playlist}`);
    const panel = page.locator('aside section').filter({ hasText: 'Meine Liste' });
    await panel.getByRole('button', { name: 'Liste verlassen' }).click();
    await page.waitForFunction(() => !location.search.includes('list='));
    await playerButton(page, 'Nächstes Video');
    await waitForVideo(t, page, 'V1');
    t.check('✕: Parameter und Panel weg, ⏭ folgt wieder dem Kanal', (await panel.count()) === 0);
    t.noErrors('Liste verlassen');
  }

  // ── Shorts der Playlist im Swipe-Feed ────────────────────────────────
  {
    const page = await t.page();
    await page.goto(`${t.base}/shorts/${ids.S2}?list=${playlist}`);
    await page.waitForSelector('video');
    await page.waitForTimeout(1500); // Einstiegs-Snap: vorher ignoriert der Feed das Blättern
    await page.keyboard.press('ArrowDown');
    await waitForVideo(t, page, 'S1');
    t.check('Swipe: S2 → S1 (Playlist), ?list= bleibt', param(page, 'list') === playlist);
    await page.waitForTimeout(800);
    await page.keyboard.press('ArrowDown');
    await page
      .waitForFunction(
        (known) => !known.some((id) => location.pathname.endsWith(id)),
        [ids.S2, ids.S1],
      )
      .catch(() => {});
    t.check(
      'Swipe: nach der Liste normaler Feed, ?list= fällt weg',
      !['S1', 'S2'].includes(current(t, page)) && param(page, 'list') === null,
      page.url(),
    );
    t.noErrors('Swipe-Feed');
  }

  // ── Tag-Seite ────────────────────────────────────────────────────────
  {
    const page = await t.page();
    await page.goto(`${t.base}/tag/berge`);
    const shortLinks = await page
      .locator('a[href^="/shorts/"]')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    t.check(
      'Tag: Shorts-Reihe mit ?tag=',
      shortLinks.length === 2 && shortLinks.every((href) => href.endsWith('?tag=berge')),
    );
    t.check(
      'Tag: Raster nur Videos (V5, V2, V1)',
      (await page.locator('a[href^="/watch/"] h3').allInnerTexts()).join(',') ===
        'Video 5,Video 2,Video 1',
    );
    await page.getByRole('link', { name: 'Alle abspielen' }).click();
    await waitForVideo(t, page, 'V5');
    await playerButton(page, 'Nächstes Video');
    await waitForVideo(t, page, 'V2');
    t.check('Tag: „Alle abspielen" + ⏭ folgen dem Tag (V5 → V2)', param(page, 'tag') === 'berge');
    t.noErrors('Tag');
  }

  // ── Suche ────────────────────────────────────────────────────────────
  {
    const page = await t.page();
    await page.goto(`${t.base}/search?q=video&sort=newest`);
    const order = await page.locator('a[href^="/watch/"] h3').allInnerTexts();
    await page.locator('a[href^="/watch/"]', { hasText: 'Video 3' }).click();
    await waitForVideo(t, page, 'V3');
    await page.locator('aside section').filter({ hasText: 'Suche: video' }).waitFor();
    await playerButton(page, 'Nächstes Video');
    await page.waitForURL((url) => !url.pathname.endsWith(ids.V3));
    const expected = order[order.indexOf('Video 3') + 1];
    const got = await page.locator('h1').first().innerText();
    t.check('Suche: ⏭ folgt der Trefferliste', got === expected, `${expected} ≠ ${got}`);
    t.noErrors('Suche');
  }

  // ── Handy: eingeklappt unter der Aktionszeile ────────────────────────
  {
    const page = await t.page({ viewport: { width: 390, height: 844 } });
    await page.goto(`${t.base}/watch/${ids.V4}?list=${playlist}`);
    const panel = page
      .locator('section')
      .filter({ hasText: 'Meine Liste' })
      .filter({ visible: true })
      .first();
    await panel.waitFor();
    t.check(
      'Handy: eingeklappt mit „Als Nächstes"',
      /Als Nächstes: Video 2/.test(await panel.innerText()),
    );
    await panel.getByRole('button', { name: 'Liste anzeigen' }).click();
    t.check('Handy: aufklappbar', (await panel.locator('a[data-play-id]').count()) === 3);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    t.check('Handy: kein horizontales Scrollen', overflow <= 0, String(overflow));
    t.noErrors('Handy');
  }

  // ── Später ansehen ───────────────────────────────────────────────────
  {
    const page = await t.page();
    for (const key of ['V3', 'V1']) {
      await page.request.post(`${t.base}/api/v1/playlists/watch-later/videos`, {
        data: { videoId: ids[key] },
      });
    }
    await page.goto(`${t.base}/watch-later`);
    await page.getByRole('link', { name: 'Alle abspielen' }).click();
    await waitForVideo(t, page, 'V1');
    await playerButton(page, 'Nächstes Video');
    await waitForVideo(t, page, 'V3');
    t.check('Später ansehen: der Reihe nach (V1 → V3)', param(page, 'list') === 'watch-later');
    t.noErrors('Später ansehen');
  }
}
