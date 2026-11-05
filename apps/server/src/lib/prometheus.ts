// Prometheus-Textformat (Exposition 0.0.4), bewusst ohne Bibliothek: prom-client
// ist abgekündigt, und beide Pakete (auch der Nachfolger @prometheus-io/client)
// ziehen @opentelemetry/api in den Baum — das schaltet als optionale Abhängigkeit
// in SvelteKit, @tus/server und @redis/client mit um. Gebraucht werden nur
// Zähler, ein Histogramm und Momentwerte.

export type Labels = Record<string, string>;
export type MetricType = 'counter' | 'gauge' | 'histogram';

export interface Sample {
  labels?: Labels;
  value: number;
  /** Anhängsel am Namen (Histogramm: _bucket/_sum/_count) */
  suffix?: string;
}

export interface MetricFamily {
  name: string;
  help: string;
  type: MetricType;
  samples: Sample[];
}

function escapeHelp(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function formatLabels(labels: Labels | undefined): string {
  if (!labels) return '';
  const entries = Object.entries(labels);
  if (entries.length === 0) return '';
  return `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',')}}`;
}

function formatValue(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return '+Inf';
  if (value === -Infinity) return '-Inf';
  return String(value);
}

export function renderFamilies(families: MetricFamily[]): string {
  const lines: string[] = [];
  for (const family of families) {
    lines.push(`# HELP ${family.name} ${escapeHelp(family.help)}`);
    lines.push(`# TYPE ${family.name} ${family.type}`);
    for (const s of family.samples) {
      lines.push(
        `${family.name}${s.suffix ?? ''}${formatLabels(s.labels)} ${formatValue(s.value)}`,
      );
    }
  }
  return lines.join('\n') + '\n';
}

/** Schlüssel einer Label-Kombination (feste Reihenfolge der Namen). */
function keyOf(names: readonly string[], labels: Labels): string {
  return names.map((n) => labels[n] ?? '').join('\u0000');
}

function labelsOf(names: readonly string[], key: string): Labels {
  const values = key.split('\u0000');
  return Object.fromEntries(names.map((n, i) => [n, values[i] ?? '']));
}

export class Counter {
  private readonly values = new Map<string, number>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly string[] = [],
  ) {}

  inc(labels: Labels = {}, by = 1): void {
    const key = keyOf(this.labelNames, labels);
    this.values.set(key, (this.values.get(key) ?? 0) + by);
  }

  family(): MetricFamily {
    return {
      name: this.name,
      help: this.help,
      type: 'counter',
      samples: [...this.values].map(([key, value]) => ({
        labels: labelsOf(this.labelNames, key),
        value,
      })),
    };
  }
}

export class Histogram {
  private readonly series = new Map<string, { counts: number[]; sum: number; count: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly string[],
    readonly buckets: readonly number[],
  ) {}

  observe(labels: Labels, value: number): void {
    const key = keyOf(this.labelNames, labels);
    let s = this.series.get(key);
    if (!s) {
      s = { counts: this.buckets.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, s);
    }
    // Gespeichert je Eimer, kumuliert erst beim Ausgeben.
    const index = this.buckets.findIndex((b) => value <= b);
    if (index >= 0) s.counts[index]!++;
    s.sum += value;
    s.count++;
  }

  family(): MetricFamily {
    const samples: Sample[] = [];
    for (const [key, s] of this.series) {
      const labels = labelsOf(this.labelNames, key);
      let cumulative = 0;
      this.buckets.forEach((le, i) => {
        cumulative += s.counts[i]!;
        samples.push({
          suffix: '_bucket',
          labels: { ...labels, le: String(le) },
          value: cumulative,
        });
      });
      samples.push({ suffix: '_bucket', labels: { ...labels, le: '+Inf' }, value: s.count });
      samples.push({ suffix: '_sum', labels, value: s.sum });
      samples.push({ suffix: '_count', labels, value: s.count });
    }
    return { name: this.name, help: this.help, type: 'histogram', samples };
  }
}

export function gauge(name: string, help: string, samples: Sample[]): MetricFamily {
  return { name, help, type: 'gauge', samples };
}

export function counterFamily(name: string, help: string, samples: Sample[]): MetricFamily {
  return { name, help, type: 'counter', samples };
}
