import type { UiSoundName } from './ui-sounds.service';

export type SynthTheme = 'glass' | 'soft';

/** How a theme's voices are routed: reverb send level and an optional warming low-pass (Hz). */
export const SYNTH_VOICING: Record<SynthTheme, { wet: number; lowpass: number | null }> = {
  glass: { wet: 0.22, lowpass: null },
  soft: { wet: 0.08, lowpass: 2400 },
};

type Partial = readonly [ratio: number, level: number, decayScale: number];

interface ToneOptions {
  gain: number;
  /** Seconds from peak to silence. */
  decay: number;
  attack?: number;
  type?: OscillatorType;
  /** Pitch sweep target and how long the sweep takes. */
  glideTo?: number;
  glideTime?: number;
  /** Extra sine layers above the fundamental: ratio, relative level, and how much faster they fade. */
  partials?: readonly Partial[];
}

/** Inharmonic overtones (2.76×, 5.4×) give struck glass its shimmer. */
const BELL: readonly Partial[] = [
  [2.76, 0.32, 0.55],
  [5.4, 0.1, 0.3],
];
/** A strong fast-fading 4th partial reads as a mallet on wood. */
const MARIMBA: readonly Partial[] = [[3.99, 0.18, 0.2]];

type Recipe = (ctx: BaseAudioContext, out: AudioNode, at: number) => void;

/**
 * Level trims in dB, measured: each sound rendered through the app's real chain at full volume, loudest
 * 50 ms window brought to a target (click -30, navigation -26, park -25, error -24, success -23 dBFS).
 * Without them the set spanned ~28 dB and the success chime clipped. Every peak now sits near -9 dBFS or lower.
 */
const LEVELS: Record<SynthTheme, Record<UiSoundName, number>> = {
  glass: { click: 13, select: 1.5, toggle: -2, open: -0.5, back: 6.5, success: -8.5, error: -0.5, park: -1 },
  soft: { click: 19, select: 2.5, toggle: -4, open: 3, back: 3, success: -8.5, error: -4.5, park: -3 },
};

const GLASS: Record<UiSoundName, Recipe> = {
  click: (ctx, out, at) => {
    tick(ctx, out, at, { gain: 0.35, duration: 0.018, frequency: 5200, q: 0.9 });
    tone(ctx, out, at, 2637, { gain: 0.05, decay: 0.04 });
  },
  select: (ctx, out, at) => tone(ctx, out, at, 1318.5, { gain: 0.16, decay: 0.22, partials: BELL }),
  toggle: (ctx, out, at) => {
    tone(ctx, out, at, 1046.5, { gain: 0.12, decay: 0.1, partials: BELL });
    tone(ctx, out, at + 0.055, 1568, { gain: 0.12, decay: 0.16, partials: BELL });
  },
  success: (ctx, out, at) => {
    tone(ctx, out, at, 1046.5, { gain: 0.13, decay: 0.45, partials: BELL });
    tone(ctx, out, at + 0.07, 1318.5, { gain: 0.13, decay: 0.45, partials: BELL });
    tone(ctx, out, at + 0.14, 1568, { gain: 0.14, decay: 0.8, partials: BELL });
  },
  error: (ctx, out, at) => {
    const voice = { gain: 0.16, decay: 0.16, type: 'triangle', partials: [[2.01, 0.2, 0.5]] } as const;
    tone(ctx, out, at, 466.2, voice);
    tone(ctx, out, at + 0.12, 370, voice);
  },
  open: (ctx, out, at) => {
    tone(ctx, out, at, 784, { gain: 0.1, decay: 0.2, glideTo: 1175, glideTime: 0.12 });
    tone(ctx, out, at + 0.09, 1568, { gain: 0.07, decay: 0.3, partials: BELL });
  },
  back: (ctx, out, at) => tone(ctx, out, at, 1175, { gain: 0.1, decay: 0.18, glideTo: 784, glideTime: 0.12 }),
  park: (ctx, out, at) => {
    tone(ctx, out, at, 220, { gain: 0.22, decay: 0.28, glideTo: 147, glideTime: 0.16 });
    tick(ctx, out, at, { gain: 0.2, duration: 0.03, frequency: 1800 });
  },
};

const SOFT: Record<UiSoundName, Recipe> = {
  click: (ctx, out, at) => tick(ctx, out, at, { gain: 0.4, duration: 0.025, frequency: 1400, q: 0.7 }),
  select: (ctx, out, at) => tone(ctx, out, at, 659.3, { gain: 0.2, decay: 0.14, partials: MARIMBA }),
  toggle: (ctx, out, at) => {
    tone(ctx, out, at, 523.3, { gain: 0.18, decay: 0.09, partials: MARIMBA });
    tone(ctx, out, at + 0.05, 784, { gain: 0.18, decay: 0.12, partials: MARIMBA });
  },
  success: (ctx, out, at) => {
    tone(ctx, out, at, 523.3, { gain: 0.18, decay: 0.3, partials: MARIMBA });
    tone(ctx, out, at + 0.08, 659.3, { gain: 0.18, decay: 0.3, partials: MARIMBA });
    tone(ctx, out, at + 0.16, 784, { gain: 0.2, decay: 0.45, partials: MARIMBA });
  },
  error: (ctx, out, at) => {
    tone(ctx, out, at, 293.7, { gain: 0.22, decay: 0.16, type: 'triangle' });
    tone(ctx, out, at + 0.13, 246.9, { gain: 0.22, decay: 0.2, type: 'triangle' });
  },
  open: (ctx, out, at) => tone(ctx, out, at, 392, { gain: 0.15, decay: 0.18, glideTo: 587.3, glideTime: 0.12, partials: MARIMBA }),
  back: (ctx, out, at) => tone(ctx, out, at, 587.3, { gain: 0.15, decay: 0.18, glideTo: 392, glideTime: 0.12, partials: MARIMBA }),
  park: (ctx, out, at) => {
    tone(ctx, out, at, 130.8, { gain: 0.3, decay: 0.25, glideTo: 98, glideTime: 0.15 });
    tick(ctx, out, at, { gain: 0.3, duration: 0.04, frequency: 800 });
  },
};

/** Schedules one UI sound into `out`, starting at context time `at`. */
export function synthesize(ctx: BaseAudioContext, out: AudioNode, theme: SynthTheme, name: UiSoundName, at: number): void {
  const trim = ctx.createGain();
  trim.gain.value = 10 ** (LEVELS[theme][name] / 20);
  trim.connect(out);
  (theme === 'glass' ? GLASS : SOFT)[name](ctx, trim, at);
}

/** A short, dark room: decaying stereo noise. Enough space to make dry beeps feel placed, not echoey. */
export function impulseResponse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.round(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 4;
  }
  return buffer;
}

function tone(ctx: BaseAudioContext, out: AudioNode, at: number, frequency: number, options: ToneOptions): void {
  const attack = options.attack ?? 0.004;
  const layers: readonly Partial[] = [[1, 1, 1], ...(options.partials ?? [])];
  for (const [ratio, level, decayScale] of layers) {
    const oscillator = ctx.createOscillator();
    oscillator.type = ratio === 1 ? (options.type ?? 'sine') : 'sine';
    oscillator.frequency.setValueAtTime(frequency * ratio, at);
    if (options.glideTo) {
      oscillator.frequency.exponentialRampToValueAtTime(options.glideTo * ratio, at + (options.glideTime ?? options.decay));
    }
    const envelope = ctx.createGain();
    const end = at + attack + options.decay * decayScale;
    // Exponential ramps cannot start from zero; 0.0001 is -80 dB, inaudible.
    envelope.gain.setValueAtTime(0.0001, at);
    envelope.gain.exponentialRampToValueAtTime(options.gain * level, at + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(envelope).connect(out);
    oscillator.start(at);
    oscillator.stop(end + 0.02);
  }
}

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

function tick(ctx: BaseAudioContext, out: AudioNode, at: number, options: { gain: number; duration: number; frequency: number; q?: number }): void {
  let noise = noiseBuffers.get(ctx);
  if (!noise) {
    noise = ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.1), ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ctx, noise);
  }
  const source = ctx.createBufferSource();
  source.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = options.frequency;
  filter.Q.value = options.q ?? 1.2;
  const envelope = ctx.createGain();
  envelope.gain.setValueAtTime(options.gain, at);
  envelope.gain.exponentialRampToValueAtTime(0.0001, at + options.duration);
  source.connect(filter).connect(envelope).connect(out);
  source.start(at);
  source.stop(at + options.duration + 0.01);
}
