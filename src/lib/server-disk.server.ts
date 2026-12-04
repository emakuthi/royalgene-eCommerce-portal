import 'server-only';
import { statfs } from 'node:fs/promises';
import { supabaseAdmin } from './supabase-client';
import { sendEmail } from './email/smtp-client';
import logger from './logger';

/**
 * The VPS's disk, as seen from inside the portal container. The container's
 * root sits on the host's root filesystem (Docker overlay), so statfs('/')
 * reports the same disk the database, file storage and every other app on the
 * VPS share. Null where it can't be read (e.g. a serverless host).
 */
export interface ServerDisk {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
}

/** Used share at which super admins are emailed, once a day while it stays there. */
export const SERVER_DISK_WARN_PERCENT = 80;

export function toServerDisk(blocks: number, bavail: number, bsize: number): ServerDisk | null {
  const totalBytes = blocks * bsize;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const freeBytes = bavail * bsize;
  const usedBytes = totalBytes - freeBytes;
  return { totalBytes, freeBytes, usedBytes, usedPercent: Math.round((usedBytes / totalBytes) * 1000) / 10 };
}

export async function readServerDisk(path = '/'): Promise<ServerDisk | null> {
  try {
    const s = await statfs(path);
    return toServerDisk(Number(s.blocks), Number(s.bavail), Number(s.bsize));
  } catch (err) {
    logger.warn('[server disk] statfs failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toLocaleString('en-KE', { maximumFractionDigits: 1 })} GB`;
}

/**
 * Emails every platform super admin when the VPS disk is at least
 * SERVER_DISK_WARN_PERCENT full. Run from a daily cron, so a full-ish disk
 * means one email a day until space is freed or the disk is grown.
 */
export async function checkServerDisk(): Promise<{ usedPercent: number | null; warned: number }> {
  const disk = await readServerDisk();
  if (!disk || disk.usedPercent < SERVER_DISK_WARN_PERCENT) {
    return { usedPercent: disk?.usedPercent ?? null, warned: 0 };
  }

  const { data } = await supabaseAdmin.from('User').select('email').eq('role', 'super_admin');
  const emails = ((data ?? []) as { email?: string | null }[]).map((u) => u.email).filter((e): e is string => Boolean(e));
  const subject = `RoyalTrack server disk is ${disk.usedPercent}% full`;
  const summary = `${gb(disk.usedBytes)} of ${gb(disk.totalBytes)} used, ${gb(disk.freeBytes)} free.`;
  let warned = 0;
  for (const to of emails) {
    const sent = await sendEmail({
      to,
      subject,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
          <h2>The server disk is ${disk.usedPercent}% full</h2>
          <p>${summary}</p>
          <p>The database, uploaded photos and every app on the VPS share this disk. Free some space (old Docker images, backups) or grow the disk before it fills up. When it is full, sales and uploads stop saving.</p>
        </div>`.trim(),
      text: `The RoyalTrack server disk is ${disk.usedPercent}% full: ${summary} Free some space or grow the disk before it fills up.`,
    });
    if (sent.ok) warned += 1;
  }
  logger.warn('[server disk] usage above threshold', { usedPercent: disk.usedPercent, warned });
  return { usedPercent: disk.usedPercent, warned };
}
