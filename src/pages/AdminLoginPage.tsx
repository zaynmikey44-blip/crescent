import React, { useEffect, useState } from 'react';
import { KeyRound, Lock, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { CrescentLogo3D } from '../components/CrescentLogo3D';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest } from '../lib/api';

export const AdminLoginPage: React.FC = () => {
  const { loginOwnerWithPasscode, setupOwnerPasscode, navigate } = useCrescent();

  const [checkingStatus, setCheckingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [needsEmailBinding, setNeedsEmailBinding] = useState(false);
  const [envControlled, setEnvControlled] = useState(false);

  const [email, setEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ needsSetup: boolean; needsEmailBinding?: boolean; envControlled: boolean }>(
      '/api/admin/status'
    )
      .then((status) => {
        if (!active) return;
        setNeedsSetup(Boolean(status.needsSetup));
        setNeedsEmailBinding(Boolean(status.needsEmailBinding));
        setEnvControlled(Boolean(status.envControlled));
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to reach owner portal.');
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanEmail = email.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Enter a valid owner email address.');
      return;
    }

    if (needsSetup) {
      if (passcode.length < 8) {
        setErrorMsg('Owner password must be at least 8 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setErrorMsg('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (needsSetup) {
        await setupOwnerPasscode(cleanEmail, passcode);
      } else {
        await loginOwnerWithPasscode(cleanEmail, passcode);
      }
      setPasscode('');
      setConfirmPasscode('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center bg-black px-4 py-12 text-white">
      <AtmosphericCanvas intensity="subtle" />

      <div className="relative z-10 w-full max-w-md space-y-8">
        <div className="flex flex-col items-center text-center">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="mb-6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
          >
            <CrescentLogo3D size="md" interactive={false} />
          </button>
          <p className="text-[11px] tracking-[0.22em] uppercase text-[#D99A9D]">
            Restricted Access
          </p>
          <h1 className="mt-2 font-display text-3xl text-white">
            {needsSetup ? 'Claim Owner Access' : 'Owner Portal'}
          </h1>
        </div>

        <div className="border border-[#B85C62]/30 bg-[#080808] p-6 sm:p-8 space-y-6">
          <div className="flex items-start gap-2.5 border border-[#B85C62]/25 bg-black p-3.5 text-xs leading-relaxed text-[#BDBDBD]">
            {needsSetup || needsEmailBinding ? (
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#D99A9D]" />
            ) : (
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#D99A9D]" />
            )}
            <span>
              {needsSetup
                ? 'Set your CRESCENT owner email and password to claim studio administration. Any email address works.'
                : needsEmailBinding
                  ? 'Enter the owner email you want linked to this portal along with your existing owner password to verify and bind it.'
                  : 'Sign in with your CRESCENT owner email and password to manage products, orders, and drop settings.'}
            </span>
          </div>

          {checkingStatus ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs tracking-[0.16em] uppercase text-[#D99A9D]">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              <span>Checking Portal Status...</span>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="owner-email"
                  className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]"
                >
                  {needsSetup || needsEmailBinding ? 'Bind Owner Email' : 'Owner Email'}
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#CE777C]" />
                  <input
                    id="owner-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@crescent.studio"
                    className="h-12 w-full border border-white/20 bg-black pl-10 pr-4 text-base sm:text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="owner-passcode"
                  className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]"
                >
                  {needsSetup ? 'Create Owner Password (min 8 chars)' : 'Owner Password'}
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#CE777C]" />
                  <input
                    id="owner-passcode"
                    type="password"
                    required
                    minLength={needsSetup ? 8 : 1}
                    autoComplete={needsSetup ? 'new-password' : 'current-password'}
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder={needsSetup ? 'Choose a strong password' : 'Enter owner password'}
                    className="h-12 w-full border border-white/20 bg-black pl-10 pr-4 font-mono text-base sm:text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              {needsSetup && (
                <div>
                  <label
                    htmlFor="owner-passcode-confirm"
                    className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]"
                  >
                    Confirm Owner Password
                  </label>
                  <input
                    id="owner-passcode-confirm"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmPasscode}
                    onChange={(e) => setConfirmPasscode(e.target.value)}
                    placeholder="Re-enter password"
                    className="h-12 w-full border border-white/20 bg-black px-4 font-mono text-base sm:text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              )}

              {errorMsg && (
                <div className="border border-[#B85C62]/70 bg-[#57282D]/60 p-3 text-xs leading-relaxed text-[#D99A9D]">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full min-h-[48px] items-center justify-center gap-2.5 border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-semibold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>{needsSetup ? 'Claiming Portal...' : 'Signing In...'}</span>
                  </>
                ) : (
                  <span>{needsSetup ? 'Claim Owner Portal' : 'Enter Dashboard'}</span>
                )}
              </button>

              {envControlled && (
                <p className="text-center font-mono text-[11px] text-[#BDBDBD]">
                  Secured by server credentials
                </p>
              )}
            </form>
          )}

          <div className="flex items-center justify-between border-t border-white/10 pt-4 text-xs text-[#BDBDBD]">
            <button type="button" onClick={() => navigate('/')} className="hover:text-[#D99A9D] transition-colors">
              Return Home
            </button>
            <span className="font-mono text-[11px] text-neutral-500">Email & Password Protected</span>
          </div>
        </div>
      </div>
    </div>
  );
};
