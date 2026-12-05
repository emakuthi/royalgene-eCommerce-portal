import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import DeletionRequestForm from './request-form';
import { DELETION_INBOX } from '@/lib/account-deletion';

export const metadata: Metadata = {
  title: 'Delete your RoyalTrack account',
  description: 'How to ask Royal Gene Group to delete your RoyalTrack account and data.',
};

/**
 * Public page for Google Play's account deletion requirement: names the app
 * and developer, how to ask, and what is deleted or kept. No sign-in needed.
 */
export default function DeleteAccountPage() {
  return (
    <div className="min-h-screen bg-white dark:bg-gray-950">
      <header className="border-b border-gray-100 dark:border-gray-800">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 h-16 flex items-center">
          <Link href="/">
            <Image src="/logo.png" alt="RoyalTrack" width={163} height={50} className="object-contain h-10 w-auto" priority />
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 sm:px-6 py-10 space-y-8 text-gray-800 dark:text-gray-200">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Delete your RoyalTrack account</h1>
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
            RoyalTrack (Android app <code>com.royalgenegroup.royaltrack</code> and royaltrack.royalgenegroup.co.ke) is made by Royal Gene Group.
            You can ask us to delete your account and its data at any time.
          </p>
        </div>

        <section className="space-y-2">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">How to ask</h2>
          <ol className="list-decimal pl-5 space-y-1 text-sm">
            <li>Fill in the form below with the email you sign in with, or email <a className="underline" href={`mailto:${DELETION_INBOX}?subject=Delete%20my%20RoyalTrack%20account`}>{DELETION_INBOX}</a> from that address with the subject &ldquo;Delete my RoyalTrack account&rdquo;.</li>
            <li>We reply to that email address to confirm the request is yours.</li>
            <li>We delete your data within 30 days and email you when it&apos;s done.</li>
          </ol>
        </section>

        <section className="rounded-2xl border border-gray-200 dark:border-gray-800 p-5 sm:p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">Request deletion</h2>
          <DeletionRequestForm />
        </section>

        <section className="space-y-2 text-sm">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">What we delete</h2>
          <ul className="list-disc pl-5 space-y-1">
            <li><strong>Your user account:</strong> name, email, phone number, password, Google sign-in link, devices and app-lock settings.</li>
            <li><strong>If you own the workspace and ask for it to go too:</strong> its shops, products and photos, stock, sales, customers, expenses, staff accounts, receipts and settings, and its online store.</li>
          </ul>
          <p>If you only delete your own user account, the business&apos;s records (for example sales you recorded) stay with the business, without your personal details on them where possible.</p>
        </section>

        <section className="space-y-2 text-sm">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">What we keep, and for how long</h2>
          <ul className="list-disc pl-5 space-y-1">
            <li>Records of payments to RoyalTrack for plans (amount, date, M-Pesa or card reference), kept for up to 7 years because tax law requires it.</li>
            <li>Backups roll over and drop deleted data within 30 days.</li>
          </ul>
        </section>
      </main>
    </div>
  );
}
