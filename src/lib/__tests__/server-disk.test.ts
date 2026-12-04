import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('../supabase-client', () => ({ supabaseAdmin: {} }));
vi.mock('../email/smtp-client', () => ({ sendEmail: vi.fn() }));

import { toServerDisk } from '../server-disk.server';

describe('toServerDisk', () => {
  it('turns statfs blocks into used, free and percent', () => {
    // 100 GB disk with 63 GB available, 4 KiB blocks
    const bsize = 4096;
    const disk = toServerDisk((100 * 1024 ** 3) / bsize, (63 * 1024 ** 3) / bsize, bsize);
    expect(disk).toEqual({
      totalBytes: 100 * 1024 ** 3,
      freeBytes: 63 * 1024 ** 3,
      usedBytes: 37 * 1024 ** 3,
      usedPercent: 37,
    });
  });

  it('is null for an empty or unreadable filesystem', () => {
    expect(toServerDisk(0, 0, 4096)).toBeNull();
    expect(toServerDisk(NaN, 0, 4096)).toBeNull();
  });
});
