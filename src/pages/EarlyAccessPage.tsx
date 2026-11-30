import React, { Suspense, lazy, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, Lock, Mail } from 'lucide-react';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { CrescentLogo3D } from '../components/CrescentLogo3D';
import { InstagramIcon } from '../components/InstagramIcon';
import type { LegalDocType } from '../components/LegalModals';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest } from '../lib/api';
import { pad2, DEFAULT_LAUNCH_TIMEZONE, DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES, formatCasablancaDateTime, getScheduledDeliveryEpochMs } from '../lib/countdown';
import { registerCustomerForEarlyAccessPassword } from '../lib/earlyAccessCustomers';
import { isValidWaitlistEmail, registerWaitlistEmail } from '../lib/waitlist';

const LegalModal = lazy(() =>
  import('../components/LegalModals').then((m) => ({ default: m.LegalModal }))
);

const COUNTRY_CODES = [
  { code: '+212', label: 'MA +212' },
  { code: '+33', label: 'FR +33' },
  { code: '+34', label: 'ES +34' },
  { code: '+44', label: 'UK +44' },
  { code: '+1', label: 'US +1' },
  { code: '+971', label: 'AE +971' },
  { code: '+966', label: 'SA +966' },
  { code: '+49', label: 'DE +49' },
  { code: '+39', label: 'IT +39' },
  { code: '+31', label: 'NL +31' },
  { code: '+32', label: 'BE +32' },
  { code: '+41', label: 'CH +41' },
];

export const EarlyAccessPage: React.FC = () => {
  const {
    settings,
    countdown,
    navigate,
    customerUser,
    triggerBoutiqueIntro,
    isVisitorLocked,
    unlockStoreWithPassword,
  } = useCrescent();

  const [legalDoc, setLegalDoc] = useState<LegalDocType>(null);

  // Early Access Password Unlock State
  const [accessPassword, setAccessPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Early Access Request Mode ("email" default + existing "phone" VIP SMS preserved)
  const [accessRequestMode, setAccessRequestMode] = useState<'email' | 'phone'>('email');
  const [earlyEmail, setEarlyEmail] = useState('');
  const [earlyEmailBusy, setEarlyEmailBusy] = useState(false);
  const [earlyEmailSuccess, setEarlyEmailSuccess] = useState<string | null>(null);
  const [earlyEmailError, setEarlyEmailError] = useState<string | null>(null);

  // VIP Phone Registration State
  const [countryCode, setCountryCode] = useState('+212');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [subBusy, setSubBusy] = useState(false);
  const [subSuccess, setSubSuccess] = useState<string | null>(null);
  const [subError, setSubError] = useState<string | null>(null);

  // Email Waitlist State ("STAY UPDATED")
  const [waitlistEmail, setWaitlistEmail] = useState('');
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [waitlistSuccess, setWaitlistSuccess] = useState<string | null>(null);
  const [waitlistError, setWaitlistError] = useState<string | null>(null);

  const handleEnterStore = () => {
    if (isVisitorLocked) return;
    triggerBoutiqueIntro();
    navigate('/store');
  };

  const handlePasswordUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = accessPassword.trim();
    if (!candidate) {
      setUnlockError('Enter the Early Access password.');
      return;
    }
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      await unlockStoreWithPassword(candidate);
      setAccessPassword('');
      triggerBoutiqueIntro();
      navigate('/store');
    } catch (err) {
      setUnlockError(
        err instanceof Error ? err.message : 'Unable to verify Early Access password.'
      );
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = phoneNumber.trim();
    if (!cleaned) {
      setSubError('Enter your mobile number.');
      return;
    }
    setSubBusy(true);
    setSubError(null);
    setSubSuccess(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/early-access/subscribe', {
        method: 'POST',
        body: {
          country_code: countryCode,
          phone_number: cleaned,
        },
      });
      setSubSuccess(res.message || 'You are registered for CRESCENT Early Access.');
      setPhoneNumber('');
    } catch (err) {
      setSubError(
        err instanceof Error ? err.message : 'Unable to complete Early Access registration.'
      );
    } finally {
      setSubBusy(false);
    }
  };

  const handleEarlyAccessEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = earlyEmail.trim().toLowerCase();
    if (!isValidWaitlistEmail(cleaned)) {
      setEarlyEmailError('Please enter a valid email address.');
      setEarlyEmailSuccess(null);
      return;
    }
    setEarlyEmailBusy(true);
    setEarlyEmailError(null);
    setEarlyEmailSuccess(null);
    try {
      const res = await registerCustomerForEarlyAccessPassword(cleaned);
      if (res.deliveryStatus === 'failed') {
        setEarlyEmailError(
          res.message || 'Unable to deliver the Early Access password. Please try again shortly.'
        );
        setEarlyEmailSuccess(null);
      } else {
        setEarlyEmailSuccess(res.message || 'Your Early Access password has been sent to your email.');
        setEarlyEmail('');
      }
    } catch (err) {
      setEarlyEmailError(
        err instanceof Error
          ? err.message
          : 'Unable to deliver your Early Access password right now. Please try again.'
      );
      setEarlyEmailSuccess(null);
    } finally {
      setEarlyEmailBusy(false);
    }
  };

  const handleWaitlistSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = waitlistEmail.trim().toLowerCase();
    if (!isValidWaitlistEmail(cleaned)) {
      setWaitlistError('Please enter a valid email address.');
      setWaitlistSuccess(null);
      return;
    }
    setWaitlistBusy(true);
    setWaitlistError(null);
    setWaitlistSuccess(null);
    try {
      await registerWaitlistEmail(cleaned);
      setWaitlistSuccess("You're on the list. We'll keep you updated.");
      setWaitlistEmail('');
    } catch (err) {
      setWaitlistError(
        err instanceof Error ? err.message : 'Unable to add your email to the waitlist right now.'
      );
    } finally {
      setWaitlistBusy(false);
    }
  };

  const stayUpdatedCard = (
    <form
      onSubmit={handleWaitlistSubmit}
      className="space-y-3 border border-white/25 bg-black/90 p-5 text-left backdrop-blur-md"
    >
      <div className="space-y-1">
        <div className="inline-flex items-center gap-2 text-[11px] font-bold tracking-[0.2em] uppercase text-white">
          <Mail className="h-3.5 w-3.5 text-white" />
          <span>STAY UPDATED</span>
        </div>
        <p className="text-xs leading-relaxed text-neutral-300">
          Not ready for this drop? Get notified about future CRESCENT releases.
        </p>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="email"
          inputMode="email"
          autoComplete="email"
          value={waitlistEmail}
          onChange={(e) => {
            setWaitlistEmail(e.target.value);
            if (waitlistError) setWaitlistError(null);
            if (waitlistSuccess) setWaitlistSuccess(null);
          }}
          placeholder="Email address"
          aria-label="Email address for release updates"
          className="min-h-[44px] flex-1 border border-white/25 bg-black px-3.5 font-mono text-sm text-white placeholder:text-neutral-500 focus:border-white focus:outline-none"
        />
        <button
          type="submit"
          disabled={waitlistBusy}
          className="min-h-[44px] shrink-0 border border-white bg-white px-5 text-xs font-bold tracking-[0.2em] uppercase text-black transition-colors hover:bg-neutral-200 disabled:opacity-50"
        >
          {waitlistBusy ? 'SAVING...' : 'NOTIFY ME'}
        </button>
      </div>

      {waitlistSuccess && (
        <p className="flex items-center gap-2 border border-white/30 bg-white/5 px-3 py-2 text-xs text-white">
          <Check className="h-3.5 w-3.5 shrink-0 text-white" />
          <span>{waitlistSuccess}</span>
        </p>
      )}

      {waitlistError && (
        <p role="alert" className="border border-white/35 bg-white/10 px-3 py-2 text-xs text-white">
          {waitlistError}
        </p>
      )}
    </form>
  );

  const showCountdown =
    settings.show_countdown !== false &&
    Boolean((settings.launch_date_iso || '').trim()) &&
    countdown.targetEpochMs > 0 &&
    !countdown.isLaunched;

  const launchTimeZone = settings.launch_timezone || DEFAULT_LAUNCH_TIMEZONE;
  const deliveryOffsetMinutes =
    typeof settings.password_delivery_offset_minutes === 'number'
      ? settings.password_delivery_offset_minutes
      : DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES;
  const scheduledDeliveryEpochMs = getScheduledDeliveryEpochMs(
    settings.launch_date_iso,
    launchTimeZone,
    deliveryOffsetMinutes
  );
  const isDeliveryWindowOpen =
    scheduledDeliveryEpochMs > 0 && Date.now() >= scheduledDeliveryEpochMs;
  const scheduledDeliveryLabel =
    scheduledDeliveryEpochMs > 0
      ? formatCasablancaDateTime(scheduledDeliveryEpochMs, launchTimeZone)
      : null;

  return (
    <div className="relative flex min-h-screen flex-col justify-between overflow-x-hidden bg-transparent text-white">
      <AtmosphericCanvas intensity="high" />

      {/* Minimal Top Bar */}
      <header className="relative z-10 flex items-center justify-between gap-2 border-b border-white/10 bg-black/70 px-4 py-4 backdrop-blur-md sm:gap-4 sm:px-10 sm:py-5">
        <span className="text-[10px] sm:text-[11px] font-medium tracking-[0.2em] uppercase text-neutral-200 whitespace-nowrap truncate">
          {settings.header_location_label || 'CRESCENT · Casablanca'}
        </span>
        <div className="flex items-center gap-3 sm:gap-5 shrink-0">
          {isVisitorLocked ? (
            <span className="inline-flex items-center gap-1.5 border border-[#B85C62]/55 bg-[#57282D]/60 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-[0.18em] uppercase text-[#D99A9D] whitespace-nowrap">
              <Lock className="h-3 w-3 text-[#CE777C]" />
              <span>{settings.early_access_badge || 'Private Access'}</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => navigate('/account')}
              className="inline-flex min-h-[40px] items-center border border-white/30 bg-black/80 px-3 py-1.5 sm:px-4 text-[10px] sm:text-[11px] font-medium tracking-[0.16em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D] whitespace-nowrap shrink-0"
            >
              {customerUser ? 'Account' : 'Sign In'}
            </button>
          )}
          <InstagramIcon />
        </div>
      </header>

      {/* Center Stage */}
      <main className="relative z-10 mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6 text-center">
        <div className="crescent-hero-enter relative mb-8 flex flex-col items-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -inset-x-10 -inset-y-6 rounded-full"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.45) 55%, rgba(0,0,0,0) 80%)',
            }}
          />
          <CrescentLogo3D size="hero" interactive spin3D />
        </div>

        {isVisitorLocked ? (
          <div className="crescent-hero-enter w-full max-w-md space-y-6">
            <div className="space-y-2.5 border border-[#B85C62]/30 bg-black/85 p-5 backdrop-blur-md">
              <h1 className="sr-only">CRESCENT</h1>
              <p className="text-xs font-bold tracking-[0.26em] uppercase text-[#D99A9D]">
                {settings.early_access_heading || 'Early Access Locked'}
              </p>
              <p className="mx-auto max-w-md text-xs sm:text-sm font-medium leading-relaxed tracking-[0.16em] uppercase text-white">
                {settings.brand_tagline || 'Deconstructed Street Armor. Born in Casablanca.'}
              </p>
              {settings.early_access_message && (
                <p className="mx-auto max-w-md pt-1 text-xs leading-relaxed text-[#BDBDBD]">
                  {settings.early_access_message}
                </p>
              )}
            </div>

            {showCountdown && (
              <div
                aria-label="Drop countdown"
                className="mx-auto grid max-w-sm grid-cols-4 gap-2 border border-[#B85C62]/40 bg-black/88 px-3 py-3.5 backdrop-blur-md"
              >
                {[
                  { label: 'Days', value: String(countdown.days).padStart(2, '0') },
                  { label: 'Hrs', value: pad2(countdown.hours) },
                  { label: 'Min', value: pad2(countdown.minutes) },
                  { label: 'Sec', value: pad2(countdown.seconds) },
                ].map((unit) => (
                  <div key={unit.label} className="flex flex-col items-center">
                    <span className="font-mono text-lg sm:text-xl font-bold tracking-wider text-[#D99A9D] tabular-nums">
                      {unit.value}
                    </span>
                    <span className="mt-0.5 text-[9px] tracking-[0.2em] uppercase text-[#BDBDBD]">
                      {unit.label}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Password Access Box */}
            {settings.show_store_password_box !== false && (
              <form
                onSubmit={handlePasswordUnlock}
                className="space-y-3 border border-white/20 bg-[#060608]/90 p-5 text-left backdrop-blur-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="early-access-password"
                    className="inline-flex items-center gap-2 text-[11px] font-semibold tracking-[0.18em] uppercase text-[#D99A9D]"
                  >
                    <Lock className="h-3.5 w-3.5 text-[#B85C62]" />
                    <span>Enter Store Password</span>
                  </label>
                  {!settings.has_store_password && (
                    <span className="font-mono text-[10px] tracking-[0.12em] uppercase text-[#BDBDBD]/75">
                      VIP Drop Pending
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative flex-1">
                    <input
                      id="early-access-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="off"
                      value={accessPassword}
                      onChange={(e) => {
                        setAccessPassword(e.target.value);
                        if (unlockError) setUnlockError(null);
                      }}
                      placeholder="Password"
                      className="min-h-[46px] w-full border border-white/25 bg-black px-3.5 pr-10 font-mono text-sm text-white placeholder:text-neutral-500 focus:border-[#B85C62] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#BDBDBD] hover:text-[#D99A9D]"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={unlockBusy}
                    className="inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-6 text-xs font-bold tracking-[0.2em] uppercase text-white transition-colors hover:border-[#CE777C] hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    <span>{unlockBusy ? 'Verifying...' : 'Enter'}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                {unlockError && (
                  <p
                    role="alert"
                    className="border border-[#B85C62]/55 bg-[#57282D]/60 px-3 py-2 text-xs text-[#D99A9D]"
                  >
                    {unlockError}
                  </p>
                )}
              </form>
            )}

            {/* Early Access Password Delivery Registration (Email + existing VIP Phone preserved) */}
            {settings.early_access_enabled && (
              <div className="space-y-3 border border-white/20 bg-[#060608]/90 p-5 text-left backdrop-blur-md">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-white">
                    Request Early Access Password
                  </p>
                  <div
                    role="tablist"
                    aria-label="Early Access registration method"
                    className="inline-flex border border-white/20 bg-black"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={accessRequestMode === 'email'}
                      onClick={() => setAccessRequestMode('email')}
                      className={`px-2.5 py-1 text-[10px] font-semibold tracking-[0.14em] uppercase transition-colors ${
                        accessRequestMode === 'email'
                          ? 'bg-[#873D43] text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      Email
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={accessRequestMode === 'phone'}
                      onClick={() => setAccessRequestMode('phone')}
                      className={`border-l border-white/20 px-2.5 py-1 text-[10px] font-semibold tracking-[0.14em] uppercase transition-colors ${
                        accessRequestMode === 'phone'
                          ? 'bg-[#873D43] text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      SMS / Phone
                    </button>
                  </div>
                </div>

                {accessRequestMode === 'email' ? (
                  <form onSubmit={handleEarlyAccessEmailSubmit} className="space-y-3">
                    <p className="text-xs leading-relaxed text-[#BDBDBD]">
                      Enter your email to receive your private CRESCENT Early Access password directly in your inbox.
                    </p>

                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        value={earlyEmail}
                        onChange={(e) => {
                          setEarlyEmail(e.target.value);
                          if (earlyEmailError) setEarlyEmailError(null);
                          if (earlyEmailSuccess) setEarlyEmailSuccess(null);
                        }}
                        placeholder="Email address"
                        aria-label="Email address for Early Access password"
                        className="min-h-[44px] flex-1 border border-white/25 bg-black px-3.5 font-mono text-sm text-white placeholder:text-neutral-500 focus:border-[#B85C62] focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={earlyEmailBusy}
                        className="min-h-[44px] shrink-0 border border-[#B85C62]/70 bg-black px-5 text-xs font-bold tracking-[0.2em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                      >
                        {earlyEmailBusy
                          ? 'Sending...'
                          : settings.early_access_cta_label || 'Get Password'}
                      </button>
                    </div>

                    {earlyEmailSuccess && (
                      <p className="flex items-center gap-2 border border-[#B85C62]/55 bg-[#57282D]/45 px-3 py-2 text-xs text-[#D99A9D]">
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#CE777C]" />
                        <span>{earlyEmailSuccess}</span>
                      </p>
                    )}

                    {earlyEmailError && (
                      <p
                        role="alert"
                        className="border border-[#B85C62]/55 bg-[#57282D]/60 px-3 py-2 text-xs text-[#D99A9D]"
                      >
                        {earlyEmailError}
                      </p>
                    )}
                  </form>
                ) : (
                  <form onSubmit={handleSubscribe} className="space-y-3">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <select
                        aria-label="Country code"
                        value={countryCode}
                        onChange={(e) => setCountryCode(e.target.value)}
                        className="min-h-[44px] border border-white/25 bg-black px-3 font-mono text-xs text-white focus:border-[#B85C62] focus:outline-none sm:w-28"
                      >
                        {COUNTRY_CODES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="tel"
                        inputMode="tel"
                        value={phoneNumber}
                        onChange={(e) => {
                          setPhoneNumber(e.target.value);
                          if (subError) setSubError(null);
                        }}
                        placeholder="Mobile number"
                        className="min-h-[44px] flex-1 border border-white/25 bg-black px-3.5 font-mono text-sm text-white placeholder:text-neutral-500 focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={subBusy}
                      className="min-h-[44px] w-full border border-[#B85C62]/70 bg-black px-5 text-xs font-bold tracking-[0.2em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                    >
                      {subBusy ? 'Registering...' : settings.early_access_cta_label || 'Notify Me'}
                    </button>

                    {subSuccess && (
                      <p className="flex items-center gap-2 border border-[#B85C62]/55 bg-[#57282D]/45 px-3 py-2 text-xs text-[#D99A9D]">
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#CE777C]" />
                        <span>{subSuccess}</span>
                      </p>
                    )}

                    {subError && (
                      <p role="alert" className="border border-[#B85C62]/55 bg-[#57282D]/60 px-3 py-2 text-xs text-[#D99A9D]">
                        {subError}
                      </p>
                    )}
                  </form>
                )}
              </div>
            )}

            {/* Separate Email Waitlist Section */}
            {settings.show_stay_updated_section !== false && stayUpdatedCard}
          </div>
        ) : (
          <div className="crescent-hero-enter w-full space-y-6">
            <div className="mx-auto inline-block border border-[#B85C62]/30 bg-black/80 px-6 py-3.5 backdrop-blur-md">
              <h1 className="sr-only">CRESCENT</h1>
              <p className="mx-auto max-w-md text-xs sm:text-sm font-semibold leading-relaxed tracking-[0.18em] uppercase text-[#D99A9D]">
                {settings.brand_tagline || 'Deconstructed Street Armor. Born in Casablanca.'}
              </p>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={handleEnterStore}
                className="inline-flex min-h-[52px] items-center gap-3 border border-[#CE777C]/70 bg-[#873D43] px-11 py-3.5 text-xs font-bold tracking-[0.24em] uppercase text-white shadow-[0_0_28px_rgba(184,92,98,0.28)] transition-all hover:bg-[#B85C62] hover:border-[#D99A9D] active:scale-[0.98]"
              >
                <span>{settings.homepage_cta_label || 'ENTER'}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            {settings.show_stay_updated_section !== false && (
              <div className="mx-auto w-full max-w-md pt-2">
                {stayUpdatedCard}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Minimal Legal & Navigation Footer */}
      <footer className="relative z-10 border-t border-white/10 bg-black/78 px-5 py-6 backdrop-blur-md sm:px-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 text-[11px] tracking-[0.16em] uppercase text-[#BDBDBD] sm:flex-row">
          <div className="flex flex-wrap items-center justify-center gap-6">
            <button
              type="button"
              onClick={() => setLegalDoc('terms')}
              className="hover:text-[#D99A9D] transition-colors"
            >
              Terms of Service
            </button>
            <button
              type="button"
              onClick={() => setLegalDoc('privacy')}
              className="hover:text-[#D99A9D] transition-colors"
            >
              Privacy Policy
            </button>
            <InstagramIcon showLabel />
          </div>

          {!isVisitorLocked && (
            <div className="flex items-center gap-6 text-white">
              <button
                type="button"
                onClick={handleEnterStore}
                className="hover:text-[#D99A9D] transition-colors"
              >
                Storefront
              </button>
              <button
                type="button"
                onClick={() => navigate('/account')}
                className="hover:text-[#D99A9D] transition-colors"
              >
                Account
              </button>
            </div>
          )}
        </div>
      </footer>

      {legalDoc && (
        <Suspense fallback={null}>
          <LegalModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
        </Suspense>
      )}
    </div>
  );
};
