import { describe, expect, it } from 'vitest';
import { decodeSseToken, parseSseError, splitSseEvents } from './sse';

describe('splitSseEvents', () => {
  it('returns complete events and keeps the partial tail', () => {
    const { events, rest } = splitSseEvents('data: "a"\n\ndata: "b"\n\ndata: "c');
    expect(events).toEqual(['data: "a"', 'data: "b"']);
    expect(rest).toBe('data: "c');
  });

  it('handles a buffer with no complete event', () => {
    const { events, rest } = splitSseEvents('data: par');
    expect(events).toEqual([]);
    expect(rest).toBe('data: par');
  });

  it('returns empty rest when the buffer ends on an event boundary', () => {
    const { events, rest } = splitSseEvents('data: [DONE]\n\n');
    expect(events).toEqual(['data: [DONE]']);
    expect(rest).toBe('');
  });
});

describe('decodeSseToken', () => {
  it('decodes JSON-encoded tokens, preserving newlines', () => {
    expect(decodeSseToken('"line1\\n\\nline2"')).toBe('line1\n\nline2');
  });

  it('passes plain payloads through unchanged (older backend)', () => {
    expect(decodeSseToken('Hello world')).toBe('Hello world');
  });

  it('passes malformed JSON-looking payloads through unchanged', () => {
    expect(decodeSseToken('"unterminated')).toBe('"unterminated');
  });
});

describe('parseSseError', () => {
  it('recognizes Error:-prefixed raw error frames', () => {
    expect(parseSseError('Error: Something went wrong')).toBe('Something went wrong');
    expect(parseSseError('Error: unavailable')).toBe('unavailable');
    expect(parseSseError('Error:')).toBe('Something went wrong');
  });

  it('recognizes the legacy unquoted error frame', () => {
    expect(parseSseError('Something went wrong')).toBe('Something went wrong');
  });

  it('never classifies JSON-quoted model text as an error', () => {
    expect(parseSseError('"Something went wrong"')).toBeNull();
    expect(parseSseError('"Error: Something went wrong"')).toBeNull();
    expect(parseSseError('"Hi"')).toBeNull();
  });
});
