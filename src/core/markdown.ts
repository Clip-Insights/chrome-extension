import DOMPurify from 'dompurify';
import { Marked, type Token, type Tokens } from 'marked';

const marked = new Marked({
  gfm: true,
  breaks: true,
  async: false,
});

if (DOMPurify.isSupported) {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

export function renderMarkdownUnsafe(md: string): string {
  return marked.parse(md) as string;
}

export function renderMarkdown(md: string): string {
  const html = renderMarkdownUnsafe(md);
  return DOMPurify.isSupported ? DOMPurify.sanitize(html) : html;
}

function inlineText(tokens: Token[] | undefined, fallback: string): string {
  if (!tokens) return fallback;
  let out = '';
  for (const token of tokens) {
    if ('tokens' in token && token.tokens?.length) out += inlineText(token.tokens, '');
    else if ('text' in token && typeof token.text === 'string') out += token.text;
    else out += token.raw;
  }
  return out;
}

function blockText(tokens: Token[]): string {
  const parts: string[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'heading':
      case 'paragraph':
        parts.push(inlineText(token.tokens, token.text));
        break;
      case 'list':
        parts.push(
          (token as Tokens.List).items
            .map((item) => `• ${blockText(item.tokens).replace(/\n+/g, ' ')}`)
            .join('\n'),
        );
        break;
      case 'blockquote':
        parts.push(blockText((token as Tokens.Blockquote).tokens));
        break;
      case 'code':
        parts.push(token.text);
        break;
      case 'table': {
        const table = token as Tokens.Table;
        const rows = [table.header, ...table.rows].map((row) =>
          row.map((cell) => inlineText(cell.tokens, cell.text)).join('  ·  '),
        );
        parts.push(rows.join('\n'));
        break;
      }
      case 'space':
      case 'hr':
        break;
      default:
        if ('text' in token && typeof token.text === 'string') parts.push(token.text);
        break;
    }
  }
  return parts.join('\n\n');
}

export function markdownToPlainText(md: string): string {
  return blockText(marked.lexer(md)).trim();
}
