export function parseKeypoints(input: unknown): string[] {
  if (input == null) return [];
  if (Array.isArray(input)) return input.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => p.trim());

  const text = String(input).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (Array.isArray(parsed)) return parseKeypoints(parsed);

  const str = text.replace(/^\[|\]$/g, '').trim();

  const items: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoteChar: string | null = null;

  for (let i = 0; i < str.length; i += 1) {
    const char = str[i];
    if ((char === '"' || char === "'") && str[i - 1] !== '\\') {
      if (!inQuotes) {
        inQuotes = true;
        quoteChar = char;
      } else if (char === quoteChar) {
        inQuotes = false;
        quoteChar = null;
      }
    }
    if (char === ',' && !inQuotes) {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(current.trim());

  return items
    .map((item) =>
      item
        .trim()
        .replace(/^["']|["']$/g, '')
        .replace(/\\'/g, "'")
        .replace(/\\"/g, '"')
        .replace(/\\/g, '')
        .replace(/^[•-]\s/, '')
        .trim(),
    )
    .filter((item) => item.length > 0);
}
