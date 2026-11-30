/**
 * CRESCENT — Centralized Premium Faded Red Theme Palette
 * Single source of truth for primary brand accents, dark surfaces, contrast pairs, and hover/focus states.
 */
export const CRESCENT_THEME = {
  redPrimary: '#B85C62',
  redHover: '#CE777C',
  redLight: '#D99A9D',
  redDark: '#873D43',
  redDeep: '#57282D',
  white: '#FFFFFF',
  textSecondary: '#BDBDBD',
  darkInk: '#0B0607',
} as const;

export const CRESCENT_BUTTON_CLASSES = {
  primarySolid:
    'border border-[#B85C62]/75 bg-[#873D43] text-white hover:bg-[#B85C62] hover:border-[#CE777C]',
  primarySubtle:
    'border border-[#B85C62]/60 bg-[#57282D]/60 text-[#D99A9D] hover:bg-[#873D43] hover:text-white hover:border-[#CE777C]',
  outlineAccent:
    'border border-[#B85C62]/65 bg-black/80 text-[#D99A9D] hover:bg-[#873D43] hover:text-white hover:border-[#CE777C]',
  badgeLight:
    'bg-[#D99A9D] text-[#0B0607] font-bold',
  badgeDark:
    'border border-[#B85C62]/55 bg-[#57282D]/70 text-[#D99A9D]',
} as const;
