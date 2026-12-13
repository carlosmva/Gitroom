import { Injectable, computed, signal } from '@angular/core';

export type ToastKind = 'success' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  /** Full lifetime in ms; drives the progress bar. */
  duration: number;
}

interface ToastTimer {
  remaining: number;
  startedAt: number;
  handle: number | null;
}

const DURATION: Record<ToastKind, number> = { success: 4000, error: 8000 };
const MAX_TOASTS = 5;

@Injectable({ providedIn: 'root' })
export class ToastService {
  private nextId = 1;
  private readonly timers = new Map<number, ToastTimer>();
  private readonly holds = new Set<string>();
  private readonly list = signal<Toast[]>([]);
  private readonly openId = signal<number | null>(null);
  private readonly held = signal(false);

  /** Newest first. */
  readonly toasts = this.list.asReadonly();
  readonly paused = this.held.asReadonly();
  readonly expandedId = computed(() => this.openId() ?? this.list()[0]?.id ?? null);

  success(message: string): void {
    this.push('success', message);
  }

  error(message: string): void {
    this.push('error', message);
  }

  expand(id: number): void {
    this.openId.set(id);
  }

  dismiss(id: number): void {
    const timer = this.timers.get(id);
    if (timer?.handle != null) window.clearTimeout(timer.handle);
    this.timers.delete(id);
    this.list.update((toasts) => toasts.filter((toast) => toast.id !== id));
    if (this.openId() === id) this.openId.set(null);
    // The stack element is removed when empty, so mouseleave/focusout may never arrive.
    if (!this.list().length && this.holds.size) {
      this.holds.clear();
      this.held.set(false);
    }
  }

  dismissAll(): void {
    for (const toast of this.list()) this.dismiss(toast.id);
  }

  /** Timers stop while any reason (hover, keyboard focus) holds the stack. */
  hold(reason: string): void {
    if (this.holds.has(reason)) return;
    this.holds.add(reason);
    if (this.holds.size > 1) return;
    const now = Date.now();
    for (const timer of this.timers.values()) {
      if (timer.handle == null) continue;
      window.clearTimeout(timer.handle);
      timer.handle = null;
      timer.remaining -= now - timer.startedAt;
    }
    this.held.set(true);
  }

  release(reason: string): void {
    if (!this.holds.delete(reason) || this.holds.size) return;
    for (const [id, timer] of this.timers) this.start(id, timer);
    this.held.set(false);
  }

  private push(kind: ToastKind, message: string): void {
    // A repeat replaces the old toast so it moves to the top with a fresh timer.
    const repeat = this.list().find((toast) => toast.kind === kind && toast.message === message);
    if (repeat) this.dismiss(repeat.id);

    const toast: Toast = { id: this.nextId++, kind, message, duration: DURATION[kind] };
    const timer: ToastTimer = { remaining: toast.duration, startedAt: 0, handle: null };
    this.timers.set(toast.id, timer);
    if (!this.holds.size) this.start(toast.id, timer);
    this.list.update((toasts) => [toast, ...toasts]);
    this.openId.set(null);

    for (const stale of this.list().slice(MAX_TOASTS)) this.dismiss(stale.id);
  }

  private start(id: number, timer: ToastTimer): void {
    timer.startedAt = Date.now();
    timer.handle = window.setTimeout(() => this.dismiss(id), Math.max(timer.remaining, 0));
  }
}
