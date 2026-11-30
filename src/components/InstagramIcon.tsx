import React from 'react';
import { useCrescent } from '../context/CrescentContext';

export const CRESCENT_INSTAGRAM_URL = 'https://www.instagram.com/crescentclub12/';

function sanitizeExternalHttpUrl(raw: string | undefined, fallback: string): string {
  const candidate = (raw || '').trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // fallback if invalid URL
  }
  return fallback;
}

interface InstagramIconProps {
  className?: string;
  showLabel?: boolean;
}

export const InstagramIcon: React.FC<InstagramIconProps> = ({ className = '', showLabel = false }) => {
  const { settings } = useCrescent();
  const handle = (settings.instagram_handle || '@crescentclub12').trim() || '@crescentclub12';
  const href = sanitizeExternalHttpUrl(settings.instagram_url, CRESCENT_INSTAGRAM_URL);

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`CRESCENT Official Instagram (${handle})`}
      className={`group inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 text-white transition-all duration-200 hover:text-[#D99A9D] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#B85C62] ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[18px] w-[18px] transition-transform duration-200 group-hover:scale-110"
        aria-hidden="true"
      >
        <rect x="2.5" y="2.5" width="19" height="19" rx="5" />
        <circle cx="12" cy="12" r="4.25" />
        <circle cx="17.5" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
      </svg>
      {showLabel && (
        <span className="text-xs tracking-[0.14em] uppercase whitespace-nowrap shrink-0">
          {handle}
        </span>
      )}
    </a>
  );
};
