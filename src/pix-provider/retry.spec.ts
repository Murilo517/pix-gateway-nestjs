import { withRetry } from './retry';

const noSleep = { sleep: async () => undefined, random: () => 1 };

describe('withRetry', () => {
  it('retries retryable failures and returns the first success', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new Error('temporary');
        return 'ok';
      },
      { attempts: 3, baseDelayMs: 100, maxDelayMs: 1000, shouldRetry: () => true, ...noSleep },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('does not retry errors that are not retryable', async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls++;
          throw new Error('bad request');
        },
        { attempts: 5, baseDelayMs: 100, maxDelayMs: 1000, shouldRetry: () => false, ...noSleep },
      ),
    ).rejects.toThrow('bad request');
    expect(calls).toBe(1);
  });

  it('uses capped exponential backoff with jitter', async () => {
    const delays: number[] = [];
    await expect(
      withRetry(
        async () => {
          throw new Error('down');
        },
        {
          attempts: 5,
          baseDelayMs: 100,
          maxDelayMs: 500,
          shouldRetry: () => true,
          sleep: async (ms) => void delays.push(ms),
          random: () => 0.999,
        },
      ),
    ).rejects.toThrow('down');
    expect(delays).toEqual([99, 199, 399, 499]);
  });
});
