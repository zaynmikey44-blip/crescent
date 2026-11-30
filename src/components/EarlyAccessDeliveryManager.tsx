import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatCasablancaDateTime } from '../lib/countdown';
import {
  deleteEarlyAccessCustomerFromFirestore,
  syncEarlyAccessStatusToFirestore,
} from '../lib/earlyAccessCustomers';
import type { EarlyAccessCustomer, EarlyAccessDeliverySummary } from '../types/crescent';

interface EarlyAccessDeliveryManagerProps {
  ownerToken: string | null;
  isFirestoreAdminConnected?: boolean;
  onConnectFirestoreAdmin?: () => Promise<void>;
  refreshSignal?: number;
  onOpenSettings?: () => void;
  onNotify?: (msg: string) => void;
  onError?: (msg: string) => void;
}

function epochMsToDateTimeLocal(epochMs: number): string {
  if (!epochMs || epochMs <= 0) return '';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toDateTimeLocalValue(iso: string): string {
  if (!iso) return '';
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (match) return `${match[1]}T${match[2]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTimeRemaining(targetEpochMs: number): string {
  if (!targetEpochMs || targetEpochMs <= 0) return '';
  const diff = targetEpochMs - Date.now();
  if (diff <= 0) return 'Active Now (Delivery window open)';
  const totalMin = Math.floor(diff / 60_000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${minutes}m`);
  return `In ${parts.join(' ')}`;
}

export const EarlyAccessDeliveryManager: React.FC<EarlyAccessDeliveryManagerProps> = ({
  ownerToken,
  isFirestoreAdminConnected = false,
  onConnectFirestoreAdmin,
  refreshSignal = 0,
  onOpenSettings,
  onNotify,
  onError,
}) => {
  const [summary, setSummary] = useState<EarlyAccessDeliverySummary | null>(null);
  const [customers, setCustomers] = useState<EarlyAccessCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningDispatch, setRunningDispatch] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  // Password control state
  const [deliverablePassword, setDeliverablePassword] = useState('');
  const [editingPassword, setEditingPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);

  // Delivery timing control state
  const [timingMode, setTimingMode] = useState<'exact' | 'relative' | 'immediate'>('exact');
  const [exactSendDateTime, setExactSendDateTime] = useState('');
  const [launchDateTime, setLaunchDateTime] = useState('');
  const [leadTimeMinutes, setLeadTimeMinutes] = useState(60);
  const [autoDeliveryEnabled, setAutoDeliveryEnabled] = useState(true);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Force dispatch modal state
  const [showForceModal, setShowForceModal] = useState(false);
  const [forcingSend, setForcingSend] = useState(false);

  // Test email state
  const [showTestModal, setShowTestModal] = useState(false);
  const [testEmailInput, setTestEmailInput] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  const handleSendTestEmail = async () => {
    if (!ownerToken) return;
    setSendingTest(true);
    setLocalError(null);
    try {
      const res = await apiRequest<{ success: boolean; message: string }>(
        '/api/admin/early-access/test-email',
        {
          method: 'POST',
          token: ownerToken,
          body: testEmailInput.trim() ? { email: testEmailInput.trim() } : {},
        }
      );
      onNotify?.(res.message || 'Test email sent successfully.');
      setShowTestModal(false);
      setTestEmailInput('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send test email.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSendingTest(false);
    }
  };

  const loadDeliveries = useCallback(
    async (silent = false) => {
      if (!ownerToken) return;
      if (!silent) setLoading(true);
      setLocalError(null);
      try {
        const res = await apiRequest<{
          summary: EarlyAccessDeliverySummary;
          customers: EarlyAccessCustomer[];
          deliverable_password?: string;
        }>('/api/admin/early-access/deliveries', { token: ownerToken });

        setSummary(res.summary);
        setCustomers(res.customers);

        const currentPass = res.deliverable_password || res.summary.deliverable_password || '';
        setDeliverablePassword(currentPass);
        setEditingPassword((prev) => (prev ? prev : currentPass));

        if (res.summary.scheduled_delivery_epoch_ms > 0) {
          setExactSendDateTime((prev) =>
            prev ? prev : epochMsToDateTimeLocal(res.summary.scheduled_delivery_epoch_ms)
          );
        }
        if (res.summary.launch_date_iso) {
          setLaunchDateTime((prev) => (prev ? prev : toDateTimeLocalValue(res.summary.launch_date_iso)));
        }
        setLeadTimeMinutes(res.summary.delivery_offset_minutes ?? 60);
        setAutoDeliveryEnabled(res.summary.auto_delivery_enabled !== false);

        if (isFirestoreAdminConnected && res.customers.length > 0) {
          void syncEarlyAccessStatusToFirestore(res.customers);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to load Early Access password delivery status.';
        setLocalError(msg);
        onError?.(msg);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [ownerToken, isFirestoreAdminConnected, onError]
  );

  useEffect(() => {
    void loadDeliveries();
  }, [loadDeliveries, refreshSignal]);

  const handleCopyPassword = async () => {
    const pass = editingPassword || deliverablePassword;
    if (!pass) return;
    try {
      await navigator.clipboard.writeText(pass);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
      onNotify?.(`Password copied: "${pass}"`);
    } catch {
      // ignore
    }
  };

  const handleGeneratePassword = () => {
    const prefixes = ['DROP', 'ARMOR', 'ARCHIVE', 'SHADOW', 'VIP', 'CLUB', 'CULTURE', 'CASABLANCA'];
    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    const num = Math.floor(10 + Math.random() * 90);
    const pass = `CRESCENT-${prefix}-${num}`;
    setEditingPassword(pass);
    setShowPassword(true);
  };

  const handleSavePassword = async () => {
    const target = editingPassword.trim();
    if (!target) {
      setLocalError('Enter an Early Access password before saving.');
      return;
    }
    if (!ownerToken) return;
    setSavingPassword(true);
    setLocalError(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        message: string;
        deliverable_password: string;
        summary: EarlyAccessDeliverySummary;
      }>('/api/admin/early-access/password', {
        method: 'POST',
        token: ownerToken,
        body: { password: target },
      });
      setDeliverablePassword(res.deliverable_password || target);
      setEditingPassword(res.deliverable_password || target);
      if (res.summary) setSummary(res.summary);
      onNotify?.(`Early Access password updated to "${target}". Automated emails will send this key.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save Early Access password.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSavingPassword(false);
    }
  };

  const handleSaveSchedule = async () => {
    if (!ownerToken) return;
    setSavingSchedule(true);
    setLocalError(null);
    try {
      let body: Record<string, unknown> = {
        auto_password_delivery_enabled: autoDeliveryEnabled,
      };

      if (timingMode === 'immediate') {
        body.immediate_mode = true;
      } else if (timingMode === 'exact') {
        if (!exactSendDateTime) {
          setLocalError('Please pick an exact Date & Time to send passwords.');
          setSavingSchedule(false);
          return;
        }
        body.scheduled_delivery_iso = exactSendDateTime;
        if (launchDateTime) {
          body.launch_date_iso = launchDateTime;
        }
      } else {
        if (launchDateTime) {
          body.launch_date_iso = launchDateTime;
        }
        body.password_delivery_offset_minutes = leadTimeMinutes;
      }

      const res = await apiRequest<{
        success: boolean;
        message: string;
        summary: EarlyAccessDeliverySummary;
        deliverable_password?: string;
      }>('/api/admin/early-access/schedule', {
        method: 'POST',
        token: ownerToken,
        body,
      });

      if (res.summary) {
        setSummary(res.summary);
        if (res.summary.scheduled_delivery_epoch_ms > 0) {
          setExactSendDateTime(epochMsToDateTimeLocal(res.summary.scheduled_delivery_epoch_ms));
        }
      }
      if (res.deliverable_password) {
        setDeliverablePassword(res.deliverable_password);
      }
      onNotify?.('Early Access password delivery schedule updated.');
      await loadDeliveries(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save delivery schedule.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleForceSendAll = async () => {
    if (!ownerToken) return;
    setForcingSend(true);
    setShowForceModal(false);
    setLocalError(null);
    try {
      const res = await apiRequest<{
        result: { ran: boolean; sent: number; failed: number; skippedReason?: string };
        summary: EarlyAccessDeliverySummary;
        customers: EarlyAccessCustomer[];
        deliverable_password?: string;
      }>('/api/admin/early-access/deliveries/send-all-now', {
        method: 'POST',
        token: ownerToken,
      });
      setSummary(res.summary);
      setCustomers(res.customers);
      if (res.deliverable_password) setDeliverablePassword(res.deliverable_password);

      if (res.result.skippedReason === 'missing_deliverable_password') {
        setLocalError('Please save an Early Access password first before dispatching emails.');
      } else if (res.result.skippedReason === 'email_provider_not_configured') {
        setLocalError('RESEND_API_KEY is not configured yet in Secrets.');
      } else {
        onNotify?.(
          `Instant dispatch complete: ${res.result.sent} email(s) sent successfully, ${res.result.failed} failed.`
        );
      }
      if (isFirestoreAdminConnected && res.customers.length > 0) {
        void syncEarlyAccessStatusToFirestore(res.customers);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Force dispatch failed.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setForcingSend(false);
    }
  };

  const handleRunScheduler = async () => {
    if (!ownerToken) return;
    setRunningDispatch(true);
    setLocalError(null);
    try {
      const res = await apiRequest<{
        result: { ran: boolean; sent: number; failed: number; skippedReason?: string };
        summary: EarlyAccessDeliverySummary;
        customers: EarlyAccessCustomer[];
        deliverable_password?: string;
      }>('/api/admin/early-access/deliveries/run', {
        method: 'POST',
        token: ownerToken,
      });
      setSummary(res.summary);
      setCustomers(res.customers);
      if (res.deliverable_password) setDeliverablePassword(res.deliverable_password);
      if (isFirestoreAdminConnected && res.customers.length > 0) {
        void syncEarlyAccessStatusToFirestore(res.customers);
      }

      if (res.result.skippedReason === 'before_scheduled_time') {
        onNotify?.(
          `Scheduled send time (${res.summary.scheduled_delivery_formatted}) has not arrived yet. No emails sent early.`
        );
      } else if (res.result.skippedReason === 'early_access_inactive') {
        onNotify?.('Early Access is currently disabled. Enable Early Access to send passwords.');
      } else if (res.result.skippedReason === 'missing_deliverable_password') {
        setLocalError('Early Access password is not saved yet. Enter and save a password below.');
      } else if (res.result.skippedReason === 'email_provider_not_configured') {
        setLocalError('RESEND_API_KEY is not configured yet.');
      } else {
        onNotify?.(
          `Delivery check complete: ${res.result.sent} sent, ${res.result.failed} failed.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Delivery check failed.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setRunningDispatch(false);
    }
  };

  const handleRetryCustomer = async (customer: EarlyAccessCustomer) => {
    if (!ownerToken) return;
    setRetryingId(customer.id);
    setLocalError(null);
    try {
      const res = await apiRequest<{
        sent: boolean;
        customer: EarlyAccessCustomer | null;
        error?: string;
      }>(`/api/admin/early-access/deliveries/${customer.id}/retry`, {
        method: 'POST',
        token: ownerToken,
      });
      await loadDeliveries(true);
      if (res.sent) {
        onNotify?.(`Sent Early Access password to ${customer.email}.`);
      } else if (res.error) {
        setLocalError(res.error);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Retry failed.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setRetryingId(null);
    }
  };

  const handleDeleteCustomer = async (customer: EarlyAccessCustomer) => {
    if (!ownerToken) return;
    setDeletingId(customer.id);
    setLocalError(null);
    try {
      await apiRequest(`/api/admin/early-access/deliveries/${customer.id}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      if (isFirestoreAdminConnected) {
        await deleteEarlyAccessCustomerFromFirestore(customer.firestore_doc_id || customer.id);
      }
      setCustomers((prev) => prev.filter((c) => c.id !== customer.id));
      onNotify?.(`Removed ${customer.email} from Early Access delivery list.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to remove customer.';
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setDeletingId(null);
    }
  };

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.email.toLowerCase().includes(q) ||
        c.delivery_status.toLowerCase().includes(q)
    );
  }, [customers, searchQuery]);

  const timeZone = summary?.timezone || 'Africa/Casablanca';
  const pendingCount = summary?.counts.pending ?? 0;
  const isWindowActive = summary?.window_active ?? false;
  const timeRemainingLabel = summary?.scheduled_delivery_epoch_ms
    ? formatTimeRemaining(summary.scheduled_delivery_epoch_ms)
    : '';

  return (
    <div className="space-y-8">
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl sm:text-3xl text-[#D99A9D]">
            Early Access Password &amp; Delivery Control
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Control the exact password sent to customers and precisely when the scheduled email delivery occurs ({timeZone}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isFirestoreAdminConnected && onConnectFirestoreAdmin && (
            <button
              type="button"
              onClick={() => void onConnectFirestoreAdmin()}
              className="inline-flex h-10 items-center gap-1.5 border border-white/25 px-3.5 text-[11px] tracking-[0.12em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Sync Firestore</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadDeliveries()}
            className="inline-flex h-10 items-center gap-1.5 border border-white/20 px-3 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowTestModal(true)}
            className="inline-flex h-10 items-center gap-2 border border-white/35 bg-black px-4 text-[11px] font-semibold tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
          >
            <Mail className="h-3.5 w-3.5 text-[#D99A9D]" />
            <span>Send Test Email</span>
          </button>
          <button
            type="button"
            disabled={runningDispatch}
            onClick={() => void handleRunScheduler()}
            className="inline-flex h-10 items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-4 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{runningDispatch ? 'Checking...' : 'Check & Dispatch Now'}</span>
          </button>
        </div>
      </div>

      {localError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border border-[#B85C62] bg-[#57282D]/65 px-4 py-3 text-xs text-white"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D99A9D]" />
          <span>{localError}</span>
        </div>
      )}

      {/* ============================================================== */}
      {/* 2 PRIMARY CONTROL PANELS: PASSWORD TO SEND + WHEN TO SEND IT   */}
      {/* ============================================================== */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* PANEL 1: WHAT'S THE PASSWORD SHOULD SEND THEM */}
        <div className="border border-[#B85C62]/40 bg-[#080808] p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-bold tracking-[0.2em] uppercase text-[#D99A9D]">
                <KeyRound className="h-4 w-4 text-[#CE777C]" />
                <span>1. Password To Send</span>
              </div>
              <h3 className="font-display text-lg text-white">
                What Password Is Sent To Customers
              </h3>
              <p className="text-xs text-neutral-400">
                This key is delivered in the automated emails and used by customers to unlock the storefront.
              </p>
            </div>
            <span
              className={`shrink-0 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] ${
                deliverablePassword
                  ? 'border-[#B85C62]/60 bg-[#57282D]/40 text-[#D99A9D]'
                  : 'border-yellow-500/50 bg-yellow-500/10 text-yellow-300'
              }`}
            >
              {deliverablePassword ? 'Active & Ready' : 'No Password Set'}
            </span>
          </div>

          {/* Current Active Password Visual Card */}
          <div className="border border-white/20 bg-black p-4 space-y-2">
            <div className="flex items-center justify-between text-[10px] tracking-[0.16em] uppercase text-neutral-400">
              <span>Active Early Access Password</span>
              <span>Casablanca Unlock Key</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div className="font-mono text-xl sm:text-2xl font-bold tracking-[0.16em] text-white select-all">
                {deliverablePassword ? (
                  showPassword ? (
                    deliverablePassword
                  ) : (
                    '••••••••••••'
                  )
                ) : (
                  <span className="text-neutral-500 italic text-base">Not configured yet</span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {deliverablePassword && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      title={showPassword ? 'Hide password' : 'Show password'}
                      className="border border-white/20 p-2 text-neutral-400 hover:text-white hover:border-[#B85C62]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyPassword()}
                      title="Copy password"
                      className="inline-flex items-center gap-1 border border-white/20 px-2.5 py-2 text-xs text-neutral-300 hover:text-white hover:border-[#B85C62]"
                    >
                      {copiedPassword ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[#D99A9D]" />
                          <span className="text-[10px] text-[#D99A9D]">COPIED</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span className="text-[10px]">COPY</span>
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Change / Set Password Input */}
          <div className="space-y-2">
            <label className="block text-[11px] tracking-[0.14em] uppercase text-neutral-300">
              Set New Early Access Password
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={editingPassword}
                onChange={(e) => setEditingPassword(e.target.value)}
                placeholder="e.g. CRESCENT-DROP-26"
                className="h-10 flex-1 border border-white/25 bg-black px-3 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleGeneratePassword}
                title="Generate stylish brand password"
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border border-white/25 bg-black px-3 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#CE777C]" />
                <span>Generate</span>
              </button>
              <button
                type="button"
                disabled={savingPassword || !editingPassword.trim()}
                onClick={() => void handleSavePassword()}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-4 text-xs font-semibold tracking-[0.16em] uppercase text-white hover:bg-[#B85C62] disabled:opacity-50"
              >
                {savingPassword ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                <span>Save Password</span>
              </button>
            </div>
            <p className="text-[11px] text-neutral-500">
              Saving updates both the encrypted email credential and the storefront unlock lock key automatically.
            </p>
          </div>

          {/* Live Email Preview Box */}
          <div className="border border-white/10 bg-black/60 p-3.5 space-y-2 text-left">
            <div className="flex items-center justify-between text-[10px] tracking-[0.16em] uppercase text-neutral-400">
              <span className="flex items-center gap-1.5">
                <Mail className="h-3 w-3 text-neutral-400" />
                <span>Email Customer Inbox Preview</span>
              </span>
              <span className="text-[10px] text-neutral-500 font-mono">From: CRESCENT &lt;access@crescentclub.store&gt;</span>
            </div>
            <div className="border border-white/20 bg-black p-3 text-center space-y-2">
              <p className="font-display tracking-[0.24em] text-xs text-white uppercase">CRESCENT</p>
              <p className="text-[9px] tracking-[0.16em] text-neutral-400 uppercase">EARLY ACCESS STOREFRONT KEY</p>
              <div className="border border-white bg-black py-2 px-3 inline-block">
                <span className="font-mono text-sm font-bold tracking-[0.2em] text-white uppercase">
                  {editingPassword.trim() || deliverablePassword || 'CRESCENT-DROP'}
                </span>
              </div>
              <div>
                <span className="inline-block border border-white bg-white text-black px-3 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em]">
                  UNLOCK STOREFRONT &rarr;
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* PANEL 2: WHICH TIME HE SHOULD SEND THE PASSWORD */}
        <div className="border border-[#B85C62]/40 bg-[#080808] p-5 sm:p-6 space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-bold tracking-[0.2em] uppercase text-[#D99A9D]">
                <Clock className="h-4 w-4 text-[#CE777C]" />
                <span>2. Delivery Schedule</span>
              </div>
              <h3 className="font-display text-lg text-white">
                Which Time To Send Passwords
              </h3>
              <p className="text-xs text-neutral-400">
                Choose the exact date &amp; time or lead-time for the automatic Resend dispatch to all registered customers.
              </p>
            </div>
            <span
              className={`shrink-0 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.14em] ${
                isWindowActive
                  ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                  : 'border-white/20 text-neutral-300'
              }`}
            >
              {isWindowActive ? 'Delivery Active' : 'Scheduled'}
            </span>
          </div>

          {/* Timing Mode Tabs */}
          <div className="grid grid-cols-3 border border-white/20 bg-black p-1 text-center">
            <button
              type="button"
              onClick={() => setTimingMode('exact')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 text-[10px] font-semibold tracking-[0.12em] uppercase transition-colors ${
                timingMode === 'exact'
                  ? 'bg-[#873D43] text-white'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              <Calendar className="h-3 w-3" />
              <span>Exact Date &amp; Time</span>
            </button>
            <button
              type="button"
              onClick={() => setTimingMode('relative')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 text-[10px] font-semibold tracking-[0.12em] uppercase transition-colors ${
                timingMode === 'relative'
                  ? 'bg-[#873D43] text-white'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              <Clock className="h-3 w-3" />
              <span>Lead Time</span>
            </button>
            <button
              type="button"
              onClick={() => setTimingMode('immediate')}
              className={`inline-flex items-center justify-center gap-1.5 py-2 text-[10px] font-semibold tracking-[0.12em] uppercase transition-colors ${
                timingMode === 'immediate'
                  ? 'bg-[#873D43] text-white'
                  : 'text-neutral-400 hover:text-white'
              }`}
            >
              <Zap className="h-3 w-3" />
              <span>Send Instantly</span>
            </button>
          </div>

          {/* Timing Mode Controls */}
          {timingMode === 'exact' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-300">
                  Exact Password Send Date &amp; Time ({timeZone})
                </label>
                <input
                  type="datetime-local"
                  value={exactSendDateTime}
                  onChange={(e) => setExactSendDateTime(e.target.value)}
                  className="w-full border border-white/25 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none [color-scheme:dark]"
                />
              </div>
              <p className="text-[11px] text-neutral-400 leading-relaxed">
                Passwords will automatically send to all registered customers at this exact time in Casablanca time.
              </p>
            </div>
          )}

          {timingMode === 'relative' && (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-300">
                  Public Drop Launch Date &amp; Time ({timeZone})
                </label>
                <input
                  type="datetime-local"
                  value={launchDateTime}
                  onChange={(e) => setLaunchDateTime(e.target.value)}
                  className="w-full border border-white/25 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none [color-scheme:dark]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-300">
                  Send Passwords How Long Before Launch?
                </label>
                <select
                  value={String(leadTimeMinutes)}
                  onChange={(e) => setLeadTimeMinutes(Number(e.target.value))}
                  className="w-full border border-white/25 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                >
                  <option value="15">15 minutes before launch</option>
                  <option value="30">30 minutes before launch</option>
                  <option value="60">1 hour before launch (Default)</option>
                  <option value="120">2 hours before launch</option>
                  <option value="180">3 hours before launch</option>
                  <option value="360">6 hours before launch</option>
                  <option value="720">12 hours before launch</option>
                  <option value="1440">24 hours before launch</option>
                  <option value="0">At exact launch time</option>
                </select>
              </div>
            </div>
          )}

          {timingMode === 'immediate' && (
            <div className="border border-[#B85C62]/50 bg-[#57282D]/35 p-3.5 text-xs text-neutral-200 space-y-1">
              <p className="font-semibold text-white flex items-center gap-2">
                <Zap className="h-4 w-4 text-[#D99A9D]" />
                <span>Instant Access Mode Active</span>
              </p>
              <p className="text-neutral-400">
                Whenever any customer enters their email address on the storefront, their Early Access password will be delivered immediately without waiting for a scheduled launch date.
              </p>
            </div>
          )}

          {/* Status readout & toggle */}
          <div className="border border-white/10 bg-black/70 p-3.5 space-y-2 font-mono text-xs">
            <div className="flex items-center justify-between text-neutral-400">
              <span>Next Scheduled Send:</span>
              <span className="text-[#D99A9D] font-bold">
                {summary?.scheduled_delivery_formatted || '—'}
              </span>
            </div>
            {timeRemainingLabel && (
              <div className="flex items-center justify-between text-neutral-400">
                <span>Countdown Status:</span>
                <span className="text-white">{timeRemainingLabel}</span>
              </div>
            )}
            <label className="flex items-center gap-2 pt-1 border-t border-white/10 cursor-pointer text-neutral-300">
              <input
                type="checkbox"
                checked={autoDeliveryEnabled}
                onChange={(e) => setAutoDeliveryEnabled(e.target.checked)}
                className="h-4 w-4 accent-[#B85C62]"
              />
              <span className="text-[11px] font-sans">Enable Automated Delivery via Background Cron</span>
            </label>
          </div>

          {/* Action Buttons: Save Schedule & Immediate Bulk Send */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={savingSchedule}
              onClick={() => void handleSaveSchedule()}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-4 text-xs font-semibold tracking-[0.16em] uppercase text-white hover:bg-[#B85C62] disabled:opacity-50"
            >
              {savingSchedule ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>Save Delivery Timing</span>
            </button>

            <button
              type="button"
              disabled={forcingSend || customers.length === 0}
              onClick={() => setShowForceModal(true)}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border border-white/30 bg-black px-4 text-xs font-semibold tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5 text-[#D99A9D]" />
              <span>Send To All Waiting Now ({pendingCount})</span>
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Modal for Immediate Bulk Send */}
      {showForceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md border border-[#B85C62] bg-[#0c0c0c] p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#D99A9D]" />
              <div className="space-y-1">
                <h4 className="font-display text-lg text-white">
                  Send Passwords To All Customers Now?
                </h4>
                <p className="text-xs text-neutral-300 leading-relaxed">
                  You are about to immediately deliver the Early Access password{' '}
                  <strong className="font-mono text-white">
                    "{deliverablePassword || editingPassword || 'CRESCENT-DROP'}"
                  </strong>{' '}
                  to all <strong>{pendingCount}</strong> pending registered customers via Resend.
                </p>
              </div>
            </div>

            <div className="border border-white/10 bg-black p-3 font-mono text-[11px] text-neutral-400">
              <p>Sender: CRESCENT &lt;access@crescentclub.store&gt;</p>
              <p>Recipients: {pendingCount} subscriber(s)</p>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowForceModal(false)}
                className="border border-white/20 px-4 py-2 text-xs uppercase tracking-[0.14em] text-neutral-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={forcingSend}
                onClick={() => void handleForceSendAll()}
                className="border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-bold uppercase tracking-[0.16em] text-white hover:bg-[#B85C62]"
              >
                {forcingSend ? 'Sending...' : 'Confirm & Dispatch Now'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* METRICS & DIAGNOSTICS OVERVIEW STRIP                           */}
      {/* ============================================================== */}
      {summary && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Total Registered', value: summary.counts.total, accent: 'text-white' },
              { label: 'Delivered (Sent)', value: summary.counts.sent, accent: 'text-[#D99A9D]' },
              { label: 'Pending Queue', value: summary.counts.pending, accent: 'text-neutral-200' },
              { label: 'Failed Deliveries', value: summary.counts.failed, accent: 'text-[#CE777C]' },
            ].map((stat) => (
              <div key={stat.label} className="border border-white/10 bg-[#080808] p-3.5">
                <p className="text-[10px] tracking-[0.14em] uppercase text-neutral-400">{stat.label}</p>
                <p className={`mt-1 font-mono text-2xl font-bold tabular-nums ${stat.accent}`}>
                  {stat.value}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* SEARCH & RECIPIENTS QUEUE TABLE                                */}
      {/* ============================================================== */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by customer email or delivery status..."
              aria-label="Search Early Access delivery emails"
              className="h-10 w-full border border-white/20 bg-black pl-9 pr-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
            />
          </div>
          <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500">
            {summary?.last_scheduler_run_at
              ? `Last cron check: ${formatCasablancaDateTime(summary.last_scheduler_run_at, timeZone)}`
              : 'Background scheduler active (every 15s)'}
          </div>
        </div>

        {loading && customers.length === 0 ? (
          <div className="border border-white/10 bg-[#080808] p-10 text-center font-mono text-xs uppercase tracking-[0.16em] text-neutral-400">
            Loading scheduled delivery queue...
          </div>
        ) : filteredCustomers.length === 0 ? (
          <div className="border border-white/10 bg-[#080808] p-10 text-center text-sm text-neutral-400">
            {searchQuery.trim()
              ? `No registered customers match "${searchQuery.trim()}".`
              : 'No customers registered for Early Access password delivery yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto border border-white/10 bg-[#080808]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                <tr>
                  <th className="px-4 py-3">Customer Email</th>
                  <th className="px-4 py-3">Delivery Status</th>
                  <th className="px-4 py-3">Registered At</th>
                  <th className="px-4 py-3">Sent At</th>
                  <th className="px-4 py-3">Delivery Details</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10">
                {filteredCustomers.map((c) => (
                  <tr key={c.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono text-white break-all">
                      <div className="flex items-center gap-2">
                        <Mail className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                        <span>{c.email}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {c.delivery_status === 'sent' ? (
                        <span className="inline-flex items-center gap-1 border border-[#B85C62]/60 bg-[#57282D]/55 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#D99A9D]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Sent</span>
                        </span>
                      ) : c.delivery_status === 'failed' ? (
                        <span className="inline-flex items-center gap-1 border border-[#B85C62] bg-[#57282D]/85 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-white">
                          <AlertTriangle className="h-3 w-3" />
                          <span>Failed</span>
                        </span>
                      ) : c.delivery_status === 'sending' ? (
                        <span className="inline-flex items-center gap-1 border border-white/30 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-white">
                          <Clock className="h-3 w-3 animate-spin" />
                          <span>Sending</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 border border-white/20 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-300">
                          <Clock className="h-3 w-3" />
                          <span>Pending</span>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-neutral-400 tabular-nums whitespace-nowrap">
                      {formatCasablancaDateTime(c.created_at, timeZone)}
                    </td>
                    <td className="px-4 py-3 font-mono text-neutral-300 tabular-nums whitespace-nowrap">
                      {c.sent_at ? formatCasablancaDateTime(c.sent_at, timeZone) : '—'}
                    </td>
                    <td className="px-4 py-3 max-w-[240px]">
                      {c.delivery_error ? (
                        <span className="font-mono text-[11px] text-[#D99A9D] break-words">
                          {c.delivery_error}
                        </span>
                      ) : c.message_id ? (
                        <span className="font-mono text-[10px] text-neutral-400">
                          {c.email_provider?.toUpperCase() || 'RESEND'} · {c.message_id.slice(0, 14)}
                        </span>
                      ) : (
                        <span className="text-[11px] text-neutral-500">
                          {summary?.window_active ? 'Ready for send' : 'Awaiting scheduled send time'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {(c.delivery_status === 'failed' ||
                          c.delivery_status === 'pending' ||
                          summary?.window_active) && (
                          <button
                            type="button"
                            disabled={retryingId === c.id}
                            onClick={() => void handleRetryCustomer(c)}
                            title="Send Early Access password to this customer"
                            aria-label={`Send password email to ${c.email}`}
                            className="inline-flex h-8 items-center gap-1 border border-[#B85C62]/60 px-2.5 font-mono text-[10px] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white disabled:opacity-40"
                          >
                            <RotateCw className={`h-3 w-3 ${retryingId === c.id ? 'animate-spin' : ''}`} />
                            <span>Send</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={deletingId === c.id}
                          onClick={() => void handleDeleteCustomer(c)}
                          aria-label={`Remove ${c.email}`}
                          className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showTestModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md border border-[#B85C62] bg-[#0c0c0c] p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <Mail className="mt-0.5 h-5 w-5 shrink-0 text-[#D99A9D]" />
              <div className="space-y-1">
                <h4 className="font-display text-lg text-white">Send Early Access Test Email</h4>
                <p className="text-xs text-neutral-300 leading-relaxed">
                  Dispatch a test email containing the active Early Access password (
                  <strong className="font-mono text-white">{deliverablePassword || 'CRESCENT-DROP'}</strong>) via Resend.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] tracking-[0.14em] uppercase text-neutral-300">
                Recipient Email Address (leave blank to send to admin)
              </label>
              <input
                type="email"
                value={testEmailInput}
                onChange={(e) => setTestEmailInput(e.target.value)}
                placeholder="e.g. your-email@gmail.com"
                className="h-10 w-full border border-white/25 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="border border-white/20 px-4 py-2 text-xs uppercase tracking-[0.14em] text-neutral-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingTest}
                onClick={() => void handleSendTestEmail()}
                className="border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-bold uppercase tracking-[0.16em] text-white hover:bg-[#B85C62]"
              >
                {sendingTest ? 'Sending Test...' : 'Send Test Email'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
