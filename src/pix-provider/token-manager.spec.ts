import { TokenManager } from './token-manager';

describe('TokenManager', () => {
  it('reuses the cached token until shortly before it expires', async () => {
    let now = 0;
    let issued = 0;
    const manager = new TokenManager(async () => ({ value: `t${++issued}`, expiresInSeconds: 300 }), 60_000, () => now);

    expect(await manager.get()).toBe('t1');
    now = 239_000;
    expect(await manager.get()).toBe('t1');
    now = 240_000; // 60s before expiry: refresh
    expect(await manager.get()).toBe('t2');
  });

  it('makes a single token request for concurrent callers', async () => {
    let calls = 0;
    const manager = new TokenManager(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { value: 'shared', expiresInSeconds: 300 };
    });

    const tokens = await Promise.all(Array.from({ length: 20 }, () => manager.get()));
    expect(new Set(tokens)).toEqual(new Set(['shared']));
    expect(calls).toBe(1);
  });

  it('fetches a new token after invalidation', async () => {
    let issued = 0;
    const manager = new TokenManager(async () => ({ value: `t${++issued}`, expiresInSeconds: 300 }));
    const first = await manager.get();
    manager.invalidate(first);
    expect(await manager.get()).toBe('t2');
  });

  it('does not drop a newer token when an old one is invalidated', async () => {
    let issued = 0;
    const manager = new TokenManager(async () => ({ value: `t${++issued}`, expiresInSeconds: 300 }));
    await manager.get();
    manager.invalidate('t1');
    await manager.get(); // t2
    manager.invalidate('t1'); // late 401 from a request that used t1
    expect(await manager.get()).toBe('t2');
  });

  it('lets the next caller retry when the token request fails', async () => {
    let calls = 0;
    const manager = new TokenManager(async () => {
      calls++;
      if (calls === 1) throw new Error('PSP down');
      return { value: 'ok', expiresInSeconds: 300 };
    });
    await expect(manager.get()).rejects.toThrow('PSP down');
    expect(await manager.get()).toBe('ok');
  });
});
