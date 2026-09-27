// Studio-Editoren halten ihre Formularwerte als Stand beim Öffnen (ein
// Neuladen der Daten soll keine Eingabe überschreiben). Das geht nur gut, weil
// ein ANDERES Video (Zurück/Vor, Link aus einer Benachrichtigung) die Seite neu
// aufbaut: SvelteKit verwendet sie sonst auf derselben Route weiter, und
// „Speichern" schriebe den Titel des vorigen Videos aufs neue. Heute sorgt dafür
// das Root-Layout ({#key page.url.pathname} für den Seitenübergang) — dieser
// Test schlägt an, wenn das einmal wegfällt.

async function titleOf(t, id) {
  const res = await fetch(`${t.apiBase}/api/v1/videos/${id}`, {
    headers: { cookie: t.data.cookie },
  });
  return (await res.json()).title;
}

export default async function (t) {
  const { V1, V2 } = t.data.ids;
  const [title1, title2] = [await titleOf(t, V1), await titleOf(t, V2)];
  t.check('Testvideos mit verschiedenen Titeln', Boolean(title1 && title2) && title1 !== title2);

  const page = await t.page({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${t.base}/studio/videos/${V1}`);
  await page.waitForLoadState('networkidle');
  const titleField = page.getByRole('textbox', { name: 'Titel', exact: true });
  await titleField.waitFor();
  t.check(
    'Editor zeigt den Titel des geöffneten Videos',
    (await titleField.inputValue()) === title1,
  );

  // Client-Navigation auf dieselbe Route mit anderer ID (wie ein Link in der App)
  await page.evaluate((href) => {
    const a = document.createElement('a');
    a.href = href;
    document.body.append(a);
    a.click();
  }, `/studio/videos/${V2}`);
  await page.waitForURL(`**/studio/videos/${V2}`);
  await page.waitForLoadState('networkidle');
  await page
    .waitForFunction(
      ([expected]) =>
        [...document.querySelectorAll('label')].some(
          (label) => label.querySelector('input')?.value === expected,
        ),
      [title2],
      { timeout: 5000 },
    )
    .catch(() => {});
  t.check(
    'Nach dem Wechsel steht der Titel des NEUEN Videos im Feld',
    (await titleField.inputValue()) === title2,
    await titleField.inputValue(),
  );
  t.noErrors('Studio-Wechsel');
}
