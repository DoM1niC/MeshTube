// „Auf dem Fernseher abspielen" aus einer Liste: Der Fernseher bekommt die
// Liste mit (?list=) und spielt sie der Reihe nach weiter — geladen mit
// seiner eigenen Anmeldung.

/** Nachrichten der Fernbedienungs-Verbindung (wie das Handy sie sieht) */
function remoteSocket(url) {
  const socket = new WebSocket(url);
  const messages = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
  const next = async (predicate, timeout = 10_000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const index = messages.findIndex(predicate);
      if (index >= 0) return messages.splice(index, 1)[0];
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Keine passende Nachricht vom Fernseher-Hub');
  };
  return { socket, next };
}

export default async function (t) {
  const { ids, playlist, cookie } = t.data;

  const tv = await t.page();
  // Fernseher = Browser mit eingeschalteter Fernseher-Oberfläche (Einstellung,
  // localStorage `mt_tv`). VOR dem ersten Laden setzen — theme-init.js liest
  // den Wert schon vor dem ersten Paint und setzt danach html.tv.
  await tv.addInitScript(() => {
    localStorage.setItem('mt_tv', '1');
    localStorage.setItem('mt_autoplay_next', '1');
  });
  await tv.goto(`${t.base}/`);

  // Der Fernseher meldet sich als Bildschirm an und geht online
  let screenId = null;
  for (let i = 0; i < 40 && !screenId; i++) {
    const res = await fetch(`${t.apiBase}/api/v1/cast/screens`, { headers: { cookie } });
    const body = await res.json();
    screenId = body.items.find((screen) => screen.online)?.id ?? null;
    if (!screenId) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  t.check('Fernseher meldet sich an', screenId !== null);
  if (!screenId) return;

  const token = cookie.split('=').slice(1).join('=');
  const phone = remoteSocket(
    `${t.apiBase.replace('http', 'ws')}/api/v1/cast/remote/${screenId}?token=${encodeURIComponent(token)}`,
  );
  await phone.next((message) => message.type === 'welcome');
  phone.socket.send(
    JSON.stringify({
      type: 'command',
      command: {
        action: 'load',
        item: { kind: 'video', id: ids.V4 },
        list: `list=${playlist}`,
      },
    }),
  );

  await tv.waitForFunction(
    ({ id, list }) => location.pathname.endsWith(id) && location.search.includes(`list=${list}`),
    { id: ids.V4, list: playlist },
    { timeout: 15_000 },
  );
  t.check('Fernseher öffnet das Video MIT der Liste', true);

  // Ende des Videos → der Fernseher spielt die Liste weiter (V4 → V2)
  await tv.waitForFunction(() => {
    const video = document.querySelector('video');
    return video && Number.isFinite(video.duration) && video.duration > 0;
  });
  await tv.evaluate(() => {
    const video = document.querySelector('video');
    video.muted = true;
    video.currentTime = video.duration - 0.3;
    void video.play();
  });
  await tv.waitForFunction((id) => location.pathname.endsWith(id), ids.V2, { timeout: 15_000 });
  t.check('Fernseher spielt die Liste weiter (V4 → V2)', tv.url().includes(`list=${playlist}`));

  const state = await phone.next(
    (message) => message.type === 'state' && message.state?.item?.id === ids.V2,
  );
  t.check('Handy sieht den nächsten Listeneintrag', state.state.item.title === 'Video 2');
  phone.socket.close();
  t.noErrors('Fernseher');
}
