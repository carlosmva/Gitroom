import { Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';

const SHOW_DELAY_MS = 220;
/** Space between the trigger and the bubble, and the minimum gap kept to every window edge. */
const GAP = 8;
const EDGE = 8;

/**
 * One tooltip for the whole app, for any element with `data-tip`. It lives at the top of the app in a
 * fixed layer, so no container's overflow or stacking order can clip or cover it, and it is clamped
 * inside the window. `.above` on the trigger prefers placing it above; it flips when there is no room.
 */
@Component({
  selector: 'grm-tooltip-layer',
  standalone: true,
  template: '<div #bubble class="tooltip" id="grm-tooltip" role="tooltip" hidden></div>',
})
export class TooltipLayerComponent implements OnInit, OnDestroy {
  private readonly zone = inject(NgZone);
  @ViewChild('bubble', { static: true }) private bubbleRef!: ElementRef<HTMLDivElement>;
  private host: HTMLElement | null = null;
  private timer: number | null = null;

  private readonly onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const host = tipHost(event.target);
    if (host === this.host) return;
    this.hide();
    if (host) this.schedule(host);
  };
  private readonly onPointerOut = (event: PointerEvent) => {
    if (!this.host && this.timer === null) return;
    const next = event.relatedTarget;
    if (next instanceof Node && (this.host ?? this.pending)?.contains(next)) return;
    this.hide();
  };
  /** Keyboard focus shows the tip at once; a mouse click focusing a button does not. */
  private readonly onFocusIn = (event: FocusEvent) => {
    const host = tipHost(event.target);
    if (host && event.target instanceof Element && event.target.matches(':focus-visible')) this.show(host);
  };
  private readonly onHide = () => this.hide();
  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.hide();
  };
  private pending: HTMLElement | null = null;

  ngOnInit(): void {
    // Hover fires constantly; keeping it out of Angular avoids app-wide change detection on every move.
    this.zone.runOutsideAngular(() => {
      document.addEventListener('pointerover', this.onPointerOver);
      document.addEventListener('pointerout', this.onPointerOut);
      document.addEventListener('pointerdown', this.onHide, true);
      document.addEventListener('focusin', this.onFocusIn);
      document.addEventListener('focusout', this.onHide);
      document.addEventListener('keydown', this.onKey);
      window.addEventListener('scroll', this.onHide, true);
      window.addEventListener('resize', this.onHide);
    });
  }

  ngOnDestroy(): void {
    this.hide();
    document.removeEventListener('pointerover', this.onPointerOver);
    document.removeEventListener('pointerout', this.onPointerOut);
    document.removeEventListener('pointerdown', this.onHide, true);
    document.removeEventListener('focusin', this.onFocusIn);
    document.removeEventListener('focusout', this.onHide);
    document.removeEventListener('keydown', this.onKey);
    window.removeEventListener('scroll', this.onHide, true);
    window.removeEventListener('resize', this.onHide);
  }

  private schedule(host: HTMLElement): void {
    this.pending = host;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.pending = null;
      if (host.isConnected) this.show(host);
    }, SHOW_DELAY_MS);
  }

  private show(host: HTMLElement): void {
    const text = host.dataset['tip'];
    if (!text) return;
    this.hide();
    this.host = host;
    const bubble = this.bubbleRef.nativeElement;
    bubble.textContent = text;
    bubble.hidden = false;
    bubble.classList.remove('shown');
    const trigger = host.getBoundingClientRect();
    const size = bubble.getBoundingClientRect();
    const roomBelow = window.innerHeight - trigger.bottom - GAP - EDGE;
    const roomAbove = trigger.top - GAP - EDGE;
    const preferAbove = host.classList.contains('above');
    const above = preferAbove ? roomAbove >= size.height || roomAbove > roomBelow : roomBelow < size.height && roomAbove > roomBelow;
    const top = above ? trigger.top - GAP - size.height : trigger.bottom + GAP;
    const centered = trigger.left + trigger.width / 2 - size.width / 2;
    const left = Math.min(Math.max(centered, EDGE), window.innerWidth - EDGE - size.width);
    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(Math.max(EDGE, top))}px`;
    bubble.dataset['side'] = above ? 'above' : 'below';
    host.setAttribute('aria-describedby', bubble.id);
    // Next frame so the fade-in transition runs from the measured position.
    requestAnimationFrame(() => {
      if (this.host === host) bubble.classList.add('shown');
    });
  }

  private hide(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = null;
    if (!this.host) return;
    this.host.removeAttribute('aria-describedby');
    this.host = null;
    const bubble = this.bubbleRef.nativeElement;
    bubble.classList.remove('shown');
    bubble.hidden = true;
  }
}

function tipHost(target: EventTarget | null): HTMLElement | null {
  const host = target instanceof Element ? target.closest('[data-tip]') : null;
  return host instanceof HTMLElement ? host : null;
}
