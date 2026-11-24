// Live-Dashboard: Der eingebettete Chat hält EINE Verbindung, auch wenn das
// Dashboard alle 3 s seine Statistik nachlädt. Vorher hing die Verbindung am
// ganzen Stream-Objekt, das jeder Stats-Poll ersetzte — Socket zu, neu
// verbinden, Verlauf neu laden: Der Chat flackerte und sprang ans Ende, die
// Moderatorenliste lud im selben Takt. Dazu: Hover über eine Nachricht zeigt
// das genaue Datum samt Sekunden.

async function api(t, method, url, body) {
  const res = await fetch(t.apiBase + url, {
    method,
    headers: {
      cookie: t.data.cookie,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

export default async function (t) {
  const [channel] = await api(t, 'GET', '/api/v1/channels/mine');
  // Ohne MediaMTX bleibt der Stream offline — der Stats-Poll läuft trotzdem
  await api(t, 'PATCH', '/api/v1/admin/settings', {
    mediamtxApiUrl: 'http://127.0.0.1:9',
    livestreamingEnabled: true,
  });
  let streamId = null;
  try {
    const page = await t.page();
    const sockets = [];
    page.on('websocket', (ws) => {
      if (ws.url().includes('/api/v1/chat/')) sockets.push(ws.url());
    });
    let moderatorLoads = 0;
    let statsPolls = 0;
    page.on('request', (request) => {
      if (request.url().includes(`/chat/channel/${channel.id}/moderators`)) moderatorLoads++;
    });
    page.on('response', (response) => {
      if (response.url().includes(`/api/v1/live/studio/${channel.id}/stats`) && response.ok()) {
        statsPolls++;
      }
    });

    await page.goto(`${t.base}/studio/live/${channel.id}`);
    // Drei Stats-Polls im 3-s-Takt — jeder ersetzte vorher das Stream-Objekt
    const until = Date.now() + 15_000;
    while (statsPolls < 3 && Date.now() < until) await page.waitForTimeout(200);
    await page.waitForTimeout(500);
    t.check('Dashboard lädt die Statistik im Takt', statsPolls >= 3, String(statsPolls));
    t.check('Chat hält eine einzige Verbindung', sockets.length === 1, JSON.stringify(sockets));
    t.check('Moderatorenliste lädt nur einmal', moderatorLoads === 1, String(moderatorLoads));

    const composer = page.getByPlaceholder('Nachricht senden …');
    await composer.fill('Wann genau war das?');
    await composer.press('Enter');
    const line = page.locator('div.group', { hasText: 'Wann genau war das?' });
    await line.waitFor();
    await line.locator('span.break-words').first().hover();
    const tip = page.locator('.mt-tooltip');
    await tip.waitFor();
    const text = (await tip.textContent()) ?? '';
    t.check(
      'Hover zeigt das genaue Datum samt Sekunden',
      text.includes(String(new Date().getFullYear())) && /\d{2}:\d{2}:\d{2}/.test(text),
      text,
    );

    // Neue Nachrichten rücken WEICH nach (Twitch/Kick). Unterwegs liegt die Liste
    // kurz nicht am Ende — das darf nicht als „hochgescrollt" zählen, sonst bliebe
    // der Chat nach ein paar Nachrichten stehen.
    const list = line.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
    const behind = () => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    for (let i = 1; i <= 16; i++) {
      await composer.fill(
        `Zeile ${i} — damit der Chat länger wird als sein Fenster und scrollen muss`,
      );
      await composer.press('Enter');
      await page.waitForTimeout(450); // Drossel: 3 Nachrichten je Sekunde
    }
    await page.locator('div.group', { hasText: 'Zeile 16' }).waitFor();
    await page.waitForTimeout(800);
    const scrollable = await list.evaluate((el) => el.scrollHeight > el.clientHeight + 100);
    t.check('Chat ist länger als sein Fenster', scrollable);
    t.check(
      'Chat läuft bei neuen Nachrichten bis ans Ende mit',
      (await behind()) < 4,
      String(await behind()),
    );

    // Wer selbst hochscrollt, bleibt dort …
    await list.hover();
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(1000);
    t.check(
      'Hochgescrollt bleibt die Liste stehen',
      (await behind()) > 100,
      String(await behind()),
    );

    // … bis man selbst schreibt: Die eigene Nachricht holt ans Ende zurück
    await composer.fill('Eigene Nachricht, während oben gelesen wird');
    await composer.press('Enter');
    await page.locator('div.group', { hasText: 'Eigene Nachricht, während' }).waitFor();
    await page.waitForTimeout(1000);
    t.check('Eigene Nachricht scrollt ans Ende', (await behind()) < 4, String(await behind()));
    t.noErrors('Chat-Verbindung');
    streamId = (await api(t, 'GET', `/api/v1/live/studio/${channel.id}`)).id;
  } finally {
    // Spätere Tests erwarten eine Instanz ohne Livestreaming und einen leeren Chat
    if (streamId) await api(t, 'POST', `/api/v1/chat/${streamId}/mod/clear`, {});
    await api(t, 'PATCH', '/api/v1/admin/settings', {
      livestreamingEnabled: false,
      mediamtxApiUrl: '',
    });
  }
}
