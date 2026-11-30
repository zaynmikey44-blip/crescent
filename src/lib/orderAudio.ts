export type OrderSoundPresetId =
  | 'crescent-chime'
  | 'atelier-bell'
  | 'monolith-pulse'
  | 'silent';

export interface OrderSoundPreset {
  id: OrderSoundPresetId;
  label: string;
  description: string;
}

export const ORDER_SOUND_PRESETS: OrderSoundPreset[] = [
  {
    id: 'crescent-chime',
    label: 'Crescent Two-Tone',
    description: 'Warm rising fifth chime (G5 -> D6) with crisp overtone',
  },
  {
    id: 'atelier-bell',
    label: 'Atelier Bell',
    description: 'Bright airy chime (A5 -> E6) with quick boutique decay',
  },
  {
    id: 'monolith-pulse',
    label: 'Monolith Chime',
    description: 'Deep minimal two-tone chime (D5 -> A5)',
  },
  {
    id: 'silent',
    label: 'Silent (Visual Only)',
    description: 'Show in-app alert banner without playing audio',
  },
];

export interface OrderSoundSettings {
  preset: OrderSoundPresetId;
  volume: number; // 0 to 1
  muted: boolean;
}

const SOUND_SETTINGS_KEY = 'crescent_owner_sound_settings_v1';
const PLAYED_ORDER_IDS_KEY = 'crescent_owner_chime_played_ids_v1';
const MAX_PLAYED_IDS = 250;

const DEFAULT_SOUND_SETTINGS: OrderSoundSettings = {
  preset: 'crescent-chime',
  volume: 0.85,
  muted: false,
};

let sharedAudioCtx: AudioContext | null = null;
const sessionPlayedOrderIds = new Set<string>();

function getAudioContextClass(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: typeof AudioContext };
  return window.AudioContext || w.webkitAudioContext || null;
}

function getOrCreateAudioContext(): AudioContext | null {
  const Ctx = getAudioContextClass();
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export async function unlockOrderAudio(): Promise<boolean> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function loadOrderSoundSettings(): OrderSoundSettings {
  if (typeof window === 'undefined') return DEFAULT_SOUND_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SOUND_SETTINGS_KEY);
    if (!raw) return DEFAULT_SOUND_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<OrderSoundSettings>;
    const validPreset = ORDER_SOUND_PRESETS.some((p) => p.id === parsed.preset)
      ? (parsed.preset as OrderSoundPresetId)
      : DEFAULT_SOUND_SETTINGS.preset;
    const volume =
      typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.min(1, Math.max(0, parsed.volume))
        : DEFAULT_SOUND_SETTINGS.volume;
    const muted = typeof parsed.muted === 'boolean' ? parsed.muted : false;
    return { preset: validPreset, volume, muted };
  } catch {
    return DEFAULT_SOUND_SETTINGS;
  }
}

export function saveOrderSoundSettings(settings: OrderSoundSettings): void {
  if (typeof window === 'undefined') return;
  try {
    const sanitized: OrderSoundSettings = {
      preset: ORDER_SOUND_PRESETS.some((p) => p.id === settings.preset)
        ? settings.preset
        : DEFAULT_SOUND_SETTINGS.preset,
      volume: Math.min(1, Math.max(0, Number(settings.volume) || 0)),
      muted: Boolean(settings.muted),
    };
    window.localStorage.setItem(SOUND_SETTINGS_KEY, JSON.stringify(sanitized));
  } catch {
    // ignore storage quota failures
  }
}

function readPersistedPlayedIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PLAYED_ORDER_IDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function hasPlayedOrderChime(orderId: string): boolean {
  if (!orderId) return false;
  if (sessionPlayedOrderIds.has(orderId)) return true;
  const stored = readPersistedPlayedIds();
  if (stored.includes(orderId)) {
    sessionPlayedOrderIds.add(orderId);
    return true;
  }
  return false;
}

export function markOrderChimePlayed(orderId: string): void {
  if (!orderId) return;
  sessionPlayedOrderIds.add(orderId);
  if (typeof window === 'undefined') return;
  try {
    const stored = readPersistedPlayedIds().filter((id) => id !== orderId);
    stored.push(orderId);
    const trimmed = stored.slice(-MAX_PLAYED_IDS);
    window.localStorage.setItem(PLAYED_ORDER_IDS_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota failures
  }
}

interface ToneSpec {
  freq: number;
  harmonicFreq: number;
  delaySec: number;
  durationSec: number;
  wave: OscillatorType;
  harmonicGainRatio: number;
}

function getPresetTones(preset: OrderSoundPresetId): ToneSpec[] {
  switch (preset) {
    case 'crescent-chime':
      // Original pleasant two-tone rising fifth (G5 -> D6)
      return [
        {
          freq: 783.99,
          harmonicFreq: 1567.98,
          delaySec: 0,
          durationSec: 0.24,
          wave: 'sine',
          harmonicGainRatio: 0.22,
        },
        {
          freq: 1174.66,
          harmonicFreq: 2349.32,
          delaySec: 0.115,
          durationSec: 0.44,
          wave: 'sine',
          harmonicGainRatio: 0.28,
        },
      ];
    case 'atelier-bell':
      // Original bright rising fifth (A5 -> E6)
      return [
        {
          freq: 880,
          harmonicFreq: 1760,
          delaySec: 0,
          durationSec: 0.2,
          wave: 'triangle',
          harmonicGainRatio: 0.18,
        },
        {
          freq: 1318.51,
          harmonicFreq: 2637.02,
          delaySec: 0.105,
          durationSec: 0.42,
          wave: 'sine',
          harmonicGainRatio: 0.24,
        },
      ];
    case 'monolith-pulse':
      // Original warm lower fifth (D5 -> A5)
      return [
        {
          freq: 587.33,
          harmonicFreq: 1174.66,
          delaySec: 0,
          durationSec: 0.22,
          wave: 'sine',
          harmonicGainRatio: 0.16,
        },
        {
          freq: 880,
          harmonicFreq: 1760,
          delaySec: 0.125,
          durationSec: 0.45,
          wave: 'sine',
          harmonicGainRatio: 0.2,
        },
      ];
    case 'silent':
    default:
      return [];
  }
}

export async function playOrderArrivalSound(options?: {
  preset?: OrderSoundPresetId;
  volume?: number;
  ignoreMute?: boolean;
}): Promise<boolean> {
  const settings = loadOrderSoundSettings();
  const preset = options?.preset ?? settings.preset;
  const muted = options?.ignoreMute ? false : settings.muted;
  const volume = Math.min(1, Math.max(0, options?.volume ?? settings.volume));

  if (preset === 'silent' || muted || volume <= 0.005) {
    return false;
  }

  const tones = getPresetTones(preset);
  if (tones.length === 0) return false;

  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') {
      return false;
    }

    const masterGain = ctx.createGain();
    // Curve loudness perceptually so slider feels natural and gentle at max
    const peakGain = Math.pow(volume, 1.35) * 0.28;
    masterGain.gain.setValueAtTime(1, ctx.currentTime);
    masterGain.connect(ctx.destination);

    const now = ctx.currentTime + 0.01;

    for (const tone of tones) {
      const startAt = now + tone.delaySec;
      const stopAt = startAt + tone.durationSec + 0.03;

      // Fundamental oscillator
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = tone.wave;
      osc.frequency.setValueAtTime(tone.freq, startAt);

      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + tone.durationSec);

      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(startAt);
      osc.stop(stopAt);

      // Subtle octave overtone for shimmer
      const harmOsc = ctx.createOscillator();
      const harmGain = ctx.createGain();
      harmOsc.type = 'sine';
      harmOsc.frequency.setValueAtTime(tone.harmonicFreq, startAt);

      const harmPeak = Math.max(0.0002, peakGain * tone.harmonicGainRatio);
      harmGain.gain.setValueAtTime(0.0001, startAt);
      harmGain.gain.linearRampToValueAtTime(harmPeak, startAt + 0.01);
      harmGain.gain.exponentialRampToValueAtTime(
        0.0001,
        startAt + tone.durationSec * 0.68
      );

      harmOsc.connect(harmGain);
      harmGain.connect(masterGain);
      harmOsc.start(startAt);
      harmOsc.stop(stopAt);
    }

    return true;
  } catch {
    return false;
  }
}
