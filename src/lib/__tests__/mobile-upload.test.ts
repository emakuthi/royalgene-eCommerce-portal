import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/mobile/upload/route';

const uploads: { path: string; contentType?: string }[] = [];

vi.mock('@/lib/supabase-client', () => ({
  IMAGE_BUCKET: 'products',
  supabaseAdmin: {
    storage: {
      from: () => ({
        upload: async (path: string, _body: unknown, opts: { contentType?: string }) => {
          uploads.push({ path, contentType: opts.contentType });
          return { data: { path }, error: null };
        },
      }),
    },
  },
}));

vi.mock('@/lib/mobile-shop-auth', () => ({
  verifyMobileAuth: async () => ({ payload: { userId: 'user-1', organizationId: 'org-1' } }),
}));
vi.mock('@/lib/entitlements/enforce.server', () => ({ assertStorageQuota: async () => null }));
vi.mock('@/lib/storage-usage.server', () => ({ recordFileUpload: async () => undefined }));

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

function upload(bytes: number[], name: string, type: string) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], name, { type }));
  return POST(new NextRequest('http://localhost/api/mobile/upload', { method: 'POST', body: form }));
}

beforeEach(() => {
  uploads.length = 0;
});

describe('POST /api/mobile/upload', () => {
  it('stores the Content-Type and extension the bytes are, not what the phone said', async () => {
    const res = await upload(WEBP, 'IMG_0001.jpg', 'image/jpeg');
    expect(res.status).toBe(200);
    expect(uploads[0].contentType).toBe('image/webp');
    expect(uploads[0].path).toMatch(/^org-1\/mobile\/.+\.webp$/);
  });

  it('accepts a JPEG the phone labelled with a generic type', async () => {
    const res = await upload(JPEG, 'image', 'application/octet-stream');
    expect(res.status).toBe(200);
    expect(uploads[0]).toMatchObject({ contentType: 'image/jpeg' });
    expect(uploads[0].path).toMatch(/\.jpg$/);
  });

  it('rejects a file that is not an image, whatever its label', async () => {
    const res = await upload([...new TextEncoder().encode('<html>oops</html>')], 'photo.jpg', 'image/jpeg');
    expect(res.status).toBe(400);
    expect(uploads).toHaveLength(0);
  });
});
