import { describe, expect, it } from 'vitest';
import type { CopilotSseEvent } from '@fin4ncy/shared';
import { createSseParser, readCopilotSseStream } from './sse';

function makeStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
}

describe('Copilot SSE parser', () => {
  it('parses all standardized Copilot SSE event types in order', () => {
    const events: CopilotSseEvent[] = [];
    const parser = createSseParser((e) => events.push(e));

    parser.feed(
      [
        ': ping\n\n',
        'event: tool_call\n',
        'data: {"id":"tc-1","name":"get_spending_by_category","arguments":{"month":"2026-12"}}\n\n',
        'event: tool_result\n',
        'data: {"id":"tc-1","name":"get_spending_by_category","summary":"OK","ok":true}\n\n',
        'event: token\n',
        'data: {"delta":"Você gastou "}\n\n',
        'event: token\n',
        'data: {"delta":"R$ 89,90."}\n\n',
        'event: citations\n',
        'data: {"citations":[{"transaction_id":"tx-1","description":"Drogasil","amount_cents":8990,"occurred_at":"2026-12-03T12:00:00Z"}]}\n\n',
        'event: done\n',
        'data: {"message_id":"msg-1","conversation_id":"conv-1","model":"DeepSeek-V4.1-Flash"}\n\n'
      ].join('')
    );
    parser.flush();

    expect(events).toHaveLength(6);
    expect(events[0]).toEqual({
      event: 'tool_call',
      data: { id: 'tc-1', name: 'get_spending_by_category', arguments: { month: '2026-12' } }
    });
    expect(events[1]?.event).toBe('tool_result');
    expect(events[2]).toEqual({ event: 'token', data: { delta: 'Você gastou ' } });
    expect(events[3]).toEqual({ event: 'token', data: { delta: 'R$ 89,90.' } });
    expect(events[4]?.event).toBe('citations');
    if (events[4]?.event === 'citations') {
      expect(events[4].data.citations[0]?.amount_cents).toBe(8990);
    }
    expect(events[5]?.event).toBe('done');
  });

  it('handles arbitrary chunk splits, CRLF line endings, and multi-line data', () => {
    const events: CopilotSseEvent[] = [];
    const parser = createSseParser((e) => events.push(e));

    const payload =
      'event: token\r\n' +
      'data: {\r\n' +
      'data:   "delta": "Olá "\r\n' +
      'data: }\r\n\r\n' +
      'event: error\r\n' +
      'data: {"code":"RATE_LIMIT","message":"Tente novamente","retryable":true}\r\n\r\n';

    // Feed 3 characters at a time to simulate extreme TCP fragmentation
    for (let i = 0; i < payload.length; i += 3) {
      parser.feed(payload.slice(i, i + 3));
    }
    parser.flush();

    expect(events).toEqual([
      { event: 'token', data: { delta: 'Olá ' } },
      { event: 'error', data: { code: 'RATE_LIMIT', message: 'Tente novamente', retryable: true } }
    ]);
  });

  it('ignores malformed JSON, unknown event names, and comment heartbeats without throwing', () => {
    const events: CopilotSseEvent[] = [];
    const parser = createSseParser((e) => events.push(e));

    parser.feed(
      [
        ': heartbeat\n\n',
        'event: unknown_event\ndata: {"foo":"bar"}\n\n',
        'event: token\ndata: {not valid json}\n\n',
        'event: token\ndata: {"delta":"ok"}\n\n'
      ].join('')
    );
    parser.flush();

    expect(events).toEqual([{ event: 'token', data: { delta: 'ok' } }]);
  });

  it('flushes a trailing event even without a final blank line', () => {
    const events: CopilotSseEvent[] = [];
    const parser = createSseParser((e) => events.push(e));

    parser.feed('event: token\ndata: {"delta":"final"}');
    expect(events).toHaveLength(0);

    parser.flush();
    expect(events).toEqual([{ event: 'token', data: { delta: 'final' } }]);
  });

  it('reads a ReadableStream<Uint8Array> end-to-end via readCopilotSseStream', async () => {
    const events: CopilotSseEvent[] = [];
    const stream = makeStream([
      'event: tool_call\ndata: {"name":"get_budget_status"}\n',
      '\nevent: token\ndata: {"delta":"Tudo "}\n\n',
      'event: token\ndata: {"delta":"em dia!"}\n\n'
    ]);

    await readCopilotSseStream(stream, (e) => events.push(e));

    expect(events).toHaveLength(3);
    expect(events[0]?.event).toBe('tool_call');
    expect(events[1]).toEqual({ event: 'token', data: { delta: 'Tudo ' } });
    expect(events[2]).toEqual({ event: 'token', data: { delta: 'em dia!' } });
  });
});
