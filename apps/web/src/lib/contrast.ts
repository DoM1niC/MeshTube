// Kontrastverhältnis nach WCAG 2.x — für den Hinweis bei der Akzentwahl im
// Admin: Die Farbe trägt weiße Schrift (Schaltflächen) und steht als Schrift auf
// den Flächen beider Themes. AA verlangt 4,5:1 für normalen Text.

export const WCAG_AA_TEXT = 4.5;

type Rgb = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function rgbToOklab(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map(toLinear) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(toGamma) as Rgb;
}

/** Wie CSS `color-mix(in oklab, a weight%, b)` — `weight` ist der Anteil von `a` (0…1). */
export function mixOklab(a: string, b: string, weight: number): string {
  const [x, y] = [rgbToOklab(hexToRgb(a)), rgbToOklab(hexToRgb(b))];
  return rgbToHex(oklabToRgb(x.map((v, i) => v * weight + y[i]! * (1 - weight)) as Rgb));
}

/** Relative Leuchtdichte einer Farbe `#rrggbb`. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Kontrastverhältnis zweier Farben `#rrggbb` (1 … 21). */
export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Wie gut trägt eine Akzentfarbe die drei Rollen? Die Mischungen spiegeln
 * `--mt-accent-text` in app.css, gemessen auf der jeweils schwierigsten Fläche
 * (surface-3 beider Themes).
 */
export function accentContrast(accent: string): {
  whiteOnAccent: number;
  textOnDark: number;
  textOnLight: number;
} {
  return {
    whiteOnAccent: contrastRatio('#ffffff', accent),
    textOnDark: contrastRatio(mixOklab(accent, '#ffffff', 0.72), '#212125'),
    textOnLight: contrastRatio(mixOklab(accent, '#000000', 0.82), '#ebebef'),
  };
}
