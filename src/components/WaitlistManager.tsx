import React, { useEffect, useMemo, useState } from 'react';
import { Download, Mail, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { deleteWaitlistEntry, subscribeWaitlistEntries } from '../lib/waitlist';
import type { WaitlistEntry } from '../types/crescent';

interface WaitlistManagerProps {
  isFirestoreAdminConnected: boolean;
  onConnectFirestoreAdmin: () => Promise<void>;
  onNotify?: (msg: string) => void;
  onError?: (msg: string) => void;
}

function escapeCsvCell(value: string): string {
  const sanitized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${sanitized.replace(/"/g, '""')}"`;
}

export const WaitlistManager: React.FC<WaitlistManagerProps> = ({
  isFirestoreAdminConnected,
  onConnectFirestoreAdmin,
  onNotify,
  onError,
}) => {
  const [entries, setEntries] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [listenerKey, setListenerKey] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!isFirestoreAdminConnected) {
      setEntries([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLocalError(null);

    const unsub = subscribeWaitlistEntries(
      (rows) => {
        setEntries(rows);
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        const msg =
          err.message && err.message.startsWith('{')
            ? 'Unable to load waitlist from Firestore. Verify you are signed in as zaynmikey44@gmail.com.'
            : err.message || 'Failed to load waitlist entries.';
        setLocalError(msg);
        onError?.(msg);
      }
    );

    return () => {
      unsub();
    };
  }, [isFirestoreAdminConnected, listenerKey, onError]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.email.toLowerCase().includes(q));
  }, [entries, searchQuery]);

  const handleDelete = async (entry: WaitlistEntry) => {
    setDeletingId(entry.id);
    setLocalError(null);
    try {
      await deleteWaitlistEntry(entry.id);
      onNotify?.(`Removed ${entry.email} from waitlist.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete waitlist entry.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportCsv = () => {
    if (entries.length === 0) return;
    const header = ['Email', 'Source', 'Status', 'Signup Date'];
    const rows = filteredEntries.map((entry) => [
      escapeCsvCell(entry.email),
      escapeCsvCell(entry.source),
      escapeCsvCell(entry.status),
      escapeCsvCell(entry.created_at ? new Date(entry.created_at).toISOString() : ''),
    ]);
    const csvContent = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `crescent-waitlist-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onNotify?.(`Exported ${filteredEntries.length} waitlist email(s) to CSV.`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-3xl text-[#D99A9D]">WAITLIST</h1>
            {isFirestoreAdminConnected && (
              <span className="border border-[#B85C62]/60 bg-[#57282D]/55 px-2.5 py-1 font-mono text-xs font-bold tracking-[0.14em] uppercase text-[#D99A9D] tabular-nums">
                {entries.length} Total
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-neutral-400">
            Emails captured from the Early Access &ldquo;STAY UPDATED&rdquo; waitlist in Firestore.
          </p>
        </div>

        <div className="flex w-full sm:w-auto flex-wrap items-center gap-2 sm:gap-3">
          {isFirestoreAdminConnected ? (
            <>
              <div className="relative flex-1 sm:w-64 sm:flex-initial">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search email..."
                  aria-label="Search waitlist email addresses"
                  className="h-10 w-full border border-white/20 bg-black pl-9 pr-3 text-base sm:text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setListenerKey((k) => k + 1)}
                className="inline-flex h-10 items-center gap-1.5 border border-white/20 px-3 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
              <button
                type="button"
                disabled={filteredEntries.length === 0}
                onClick={handleExportCsv}
                className="inline-flex h-10 items-center gap-2 border border-[#B85C62]/55 bg-[#873D43] px-4 text-[11px] sm:text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-40 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void onConnectFirestoreAdmin()}
              className="inline-flex min-h-[42px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Connect Firestore Admin</span>
            </button>
          )}
        </div>
      </div>

      {localError && (
        <div
          role="alert"
          className="border border-[#B85C62] bg-[#57282D]/65 px-4 py-3 text-xs text-white"
        >
          {localError}
        </div>
      )}

      {!isFirestoreAdminConnected ? (
        <div className="border border-white/15 bg-[#080808] p-8 sm:p-10 text-center space-y-4">
          <Mail className="mx-auto h-7 w-7 text-[#D99A9D]" />
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl text-white">Firestore Admin Verification Required</h2>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[#BDBDBD]">
              Customer waitlist emails are protected by Firestore Security Rules. Connect your authorized Google
              admin account (<span className="font-mono text-white">zaynmikey44@gmail.com</span>) to view, search,
              export, or remove entries.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onConnectFirestoreAdmin()}
            className="inline-flex min-h-[44px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-6 py-2.5 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
          >
            <ShieldCheck className="h-4 w-4" />
            <span>Sign In with Google Admin</span>
          </button>
        </div>
      ) : loading ? (
        <div className="border border-white/10 bg-[#080808] p-10 text-center font-mono text-xs uppercase tracking-[0.16em] text-[#BDBDBD]">
          Loading waitlist entries...
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="border border-white/10 bg-[#080808] p-12 text-center text-sm text-neutral-400">
          {searchQuery.trim()
            ? `No waitlist subscribers match "${searchQuery.trim()}".`
            : 'No waitlist email signups recorded yet.'}
        </div>
      ) : (
        <div className="overflow-x-auto border border-white/10 bg-[#080808]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/10 text-[11px] tracking-[0.14em] uppercase text-neutral-400">
              <tr>
                <th className="px-4 py-3">Email Address</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Signup Date</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {filteredEntries.map((entry) => (
                <tr key={entry.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-mono text-white break-all">{entry.email}</td>
                  <td className="px-4 py-3 text-neutral-300 whitespace-nowrap">{entry.source}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span className="border border-[#B85C62]/50 bg-[#57282D]/50 px-2 py-0.5 font-mono text-[10px] tracking-[0.12em] uppercase text-[#D99A9D]">
                      {entry.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-neutral-400 tabular-nums whitespace-nowrap">
                    {entry.created_at ? new Date(entry.created_at).toLocaleString() : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={deletingId === entry.id}
                      onClick={() => void handleDelete(entry)}
                      aria-label={`Delete ${entry.email}`}
                      className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
