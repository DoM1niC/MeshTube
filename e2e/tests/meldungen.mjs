// Meldungen (Toasts) kommen aus den Wörterbüchern — in der englischen
// Oberfläche erscheinen sie englisch, nicht mehr fest eingebaut deutsch.

async function toastText(page, trigger) {
  await trigger();
  const toast = page.locator('[role="status"], [role="alert"]').filter({ hasText: /\S/ }).last();
  await toast.waitFor({ timeout: 5000 });
  return toast.innerText();
}

export default async function (t) {
  for (const [locale, expected] of [
    ['en-US', '“notes.txt” is not a video file — allowed are mp4, mkv, webm, mov.'],
    ['de-DE', '„notes.txt" ist keine Videodatei — erlaubt sind mp4, mkv, webm, mov.'],
  ]) {
    const page = await t.page({ locale });
    await page.goto(`${t.base}/upload`);
    // Der Zielkanal kommt per Abfrage — vorher verwirft die Seite eine Datei still
    await page.waitForLoadState('networkidle');
    const text = await toastText(page, () =>
      page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('kein Video'),
        }),
    );
    t.check(`Upload-Meldung auf ${locale.slice(0, 2)}`, text.includes(expected), text);
  }
  t.noErrors('Meldungen');
}
