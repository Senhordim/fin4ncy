import type { CopilotSseEvent } from '@fin4ncy/shared';

const KNOWN_EVENTS = new Set([
  'tool_call',
  'tool_result',
  'token',
  'citations',
  'done',
  'error'
]);

/**
 * Stateful incremental SSE parser that handles arbitrary chunk splits,
 * CRLF/LF line endings, heartbeat comments (`: ping`), and multi-line `data:`.
 */
export function createSseParser(onEvent: (event: CopilotSseEvent) => void): {
  feed: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = '';
  let currentEvent = '';
  let dataLines: string[] = [];

  function dispatchBlock() {
    if (dataLines.length === 0) {
      currentEvent = '';
      return;
    }

    const rawData = dataLines.join('\n').trim();
    const eventName = currentEvent.trim() || 'token';
    currentEvent = '';
    dataLines = [];

    if (!rawData || !KNOWN_EVENTS.has(eventName)) return;

    try {
      const parsed = JSON.parse(rawData) as unknown;
      onEvent({
        event: eventName,
        data: parsed
      } as CopilotSseEvent);
    } catch {
      // Ignore malformed JSON payloads without crashing the stream
    }
  }

  function processLine(rawLine: string) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    if (line === '') {
      dispatchBlock();
      return;
    }
    if (line.startsWith(':')) {
      // Comment / keep-alive heartbeat (e.g. `: ping`)
      return;
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
      return;
    }
    if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  return {
    feed(chunk: string) {
      buffer += chunk;
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf('\n');
      }
    },
    flush() {
      if (buffer.length > 0) {
        processLine(buffer);
        buffer = '';
      }
      dispatchBlock();
    }
  };
}

/**
 * Reads a Fetch `ReadableStream<Uint8Array>` of SSE events and invokes `onEvent`.
 */
export async function readCopilotSseStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: CopilotSseEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  const parser = createSseParser(onEvent);

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        parser.feed(decoder.decode(value, { stream: true }));
      }
    }
    parser.feed(decoder.decode());
    parser.flush();
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}
