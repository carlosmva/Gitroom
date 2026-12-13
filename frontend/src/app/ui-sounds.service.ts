import { Injectable } from '@angular/core';
import { SYNTH_VOICING, SynthTheme, impulseResponse, synthesize } from './sound-synth';

export type UiSoundName =
  | 'click'
  | 'select'
  | 'success'
  | 'error'
  | 'toggle'
  | 'open'
  | 'back'
  | 'park';

export type SoundTheme = SynthTheme | 'kenney';

export const SOUND_THEMES: readonly { id: SoundTheme; label: string; note: string }[] = [
  { id: 'glass', label: 'Glass', note: 'Bright, airy chimes with a little room around them.' },
  { id: 'soft', label: 'Soft', note: 'Warm, muted taps, like a small marimba.' },
  { id: 'kenney', label: 'Classic', note: 'The recorded Kenney interface set (CC0).' },
];

const FILES: Record<UiSoundName, string> = {
  click: 'click_003.ogg',
  select: 'select_002.ogg',
  success: 'confirmation_002.ogg',
  error: 'error_004.ogg',
  toggle: 'toggle_002.ogg',
  open: 'open_002.ogg',
  back: 'back_001.ogg',
  park: 'drop_003.ogg',
};

const ENABLED_KEY = 'gitroom.sounds';
const THEME_KEY = 'gitroom.soundTheme';
const VOLUME_KEY = 'gitroom.soundVolume';
const DEFAULT_VOLUME = 0.6;
/** Synth voices are finished well within this; their nodes are disconnected afterwards. */
const VOICE_LIFETIME_MS = 2500;

@Injectable({ providedIn: 'root' })
export class UiSoundsService {
  private enabled = readStored(ENABLED_KEY) !== '0';
  private themeValue: SoundTheme = SOUND_THEMES.find((theme) => theme.id === readStored(THEME_KEY))?.id ?? 'glass';
  private volumeValue = parseVolume(readStored(VOLUME_KEY));
  private readonly files = new Map<UiSoundName, HTMLAudioElement>();
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private reverb: ConvolverNode | null = null;

  get soundsOn(): boolean {
    return this.enabled;
  }

  set soundsOn(value: boolean) {
    this.enabled = value;
    store(ENABLED_KEY, value ? '1' : '0');
  }

  get theme(): SoundTheme {
    return this.themeValue;
  }

  set theme(value: SoundTheme) {
    this.themeValue = value;
    store(THEME_KEY, value);
  }

  /** 0 to 1. */
  get volume(): number {
    return this.volumeValue;
  }

  set volume(value: number) {
    this.volumeValue = Math.min(Math.max(value, 0), 1);
    store(VOLUME_KEY, String(this.volumeValue));
    if (this.master) this.master.gain.value = this.volumeValue;
  }

  play(name: UiSoundName): void {
    if (!this.enabled || this.volumeValue === 0) return;
    if (this.themeValue === 'kenney') this.playFile(name);
    else this.playSynth(this.themeValue, name);
  }

  private playFile(name: UiSoundName): void {
    let audio = this.files.get(name);
    if (!audio) {
      audio = new Audio(`sounds/kenney/${FILES[name]}`);
      audio.preload = 'auto';
      this.files.set(name, audio);
    }
    audio.volume = this.volumeValue;
    audio.currentTime = 0;
    void audio.play().catch(() => {
      // Browsers block audio until the user interacts; the next tap still plays.
    });
  }

  private playSynth(theme: SynthTheme, name: UiSoundName): void {
    const ctx = this.audio();
    if (!ctx || !this.master || !this.reverb) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const voicing = SYNTH_VOICING[theme];
    const voice = ctx.createGain();
    const nodes: AudioNode[] = [voice];
    let dry: AudioNode = voice;
    if (voicing.lowpass) {
      const warmth = ctx.createBiquadFilter();
      warmth.type = 'lowpass';
      warmth.frequency.value = voicing.lowpass;
      dry = dry.connect(warmth);
      nodes.push(warmth);
    }
    dry.connect(this.master);
    const send = ctx.createGain();
    send.gain.value = voicing.wet;
    dry.connect(send).connect(this.reverb);
    nodes.push(send);
    synthesize(ctx, voice, theme, name, ctx.currentTime + 0.005);
    window.setTimeout(() => nodes.forEach((node) => node.disconnect()), VOICE_LIFETIME_MS);
  }

  /** One context for the app's lifetime: master volume → soft limiter → speakers, with a shared room reverb. */
  private audio(): AudioContext | null {
    if (this.context) return this.context;
    if (typeof AudioContext === 'undefined') return null;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    const master = ctx.createGain();
    master.gain.value = this.volumeValue;
    // Overlapping sounds (a click landing on a chime) are caught here instead of clipping.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 6;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    master.connect(limiter).connect(ctx.destination);
    const reverb = ctx.createConvolver();
    reverb.buffer = impulseResponse(ctx, 1.1);
    reverb.connect(master);
    this.context = ctx;
    this.master = master;
    this.reverb = reverb;
    return ctx;
  }
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The setting still applies for this visit.
  }
}

function parseVolume(raw: string | null): number {
  const value = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : DEFAULT_VOLUME;
}
