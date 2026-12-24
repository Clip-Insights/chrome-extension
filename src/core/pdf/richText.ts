const CP1252_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d,
  0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e,
  0x0178,
]);

export function isPdfSafeCodePoint(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || CP1252_EXTRAS.has(cp);
}

export interface TextRun {
  kind: 'text' | 'glyph';
  value: string;
}

interface GraphemeSegmenter {
  segment(text: string): Iterable<{ segment: string }>;
}

const SegmenterCtor = (
  Intl as unknown as {
    Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => GraphemeSegmenter;
  }
).Segmenter;

function graphemes(text: string): string[] {
  if (SegmenterCtor) {
    const segmenter = new SegmenterCtor(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

function isSafeCluster(cluster: string): boolean {
  for (const ch of cluster) {
    if (!isPdfSafeCodePoint(ch.codePointAt(0)!)) return false;
  }
  return true;
}

export function segmentRuns(line: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const cluster of graphemes(line)) {
    const kind: TextRun['kind'] = isSafeCluster(cluster) ? 'text' : 'glyph';
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.value += cluster;
    else runs.push({ kind, value: cluster });
  }
  return runs;
}

interface RichWord {
  runs: TextRun[];
}

export function tokenizeWords(paragraph: string): RichWord[] {
  return paragraph
    .normalize('NFC')
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .map((w) => ({ runs: segmentRuns(w) }));
}

export function splitParagraphs(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}
