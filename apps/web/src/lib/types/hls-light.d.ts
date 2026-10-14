// hls.js liefert für die Light-Variante keine eigene Typdatei. Sie ist eine
// Teilmenge der vollen (ohne Tonspur-Wechsel, Untertitel-Playlists, DRM, CMCD),
// die Player nutzen nur, was beide haben — siehe #lib/hls.ts.
declare module 'hls.js/light' {
  import Hls from 'hls.js';
  export default Hls;
}
