import { withKeyedLock } from './keyedLock';

describe('withKeyedLock', () => {
  it('runs calls with the same key one after another', async () => {
    const active = new Set<string>();
    let records = 0;
    // Check-then-create, like starting a break: only the first may create.
    const start = () =>
      withKeyedLock('break-start:kerem', async () => {
        const exists = records > 0;
        active.add('x');
        await new Promise((r) => setTimeout(r, 5));
        active.delete('x');
        if (exists) {
          throw new Error('already active');
        }
        records += 1;
        return records;
      });

    const results = await Promise.allSettled([start(), start()]);
    expect(records).toBe(1);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  });

  it('does not block other keys or later calls after a failure', async () => {
    await expect(
      withKeyedLock('a', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(withKeyedLock('a', async () => 1)).resolves.toBe(1);
    await expect(withKeyedLock('b', async () => 2)).resolves.toBe(2);
  });
});
