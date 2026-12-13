import { Component, ElementRef, inject } from '@angular/core';
import { ToastService } from './toast.service';

@Component({
  selector: 'grm-toast-stack',
  standalone: true,
  templateUrl: './toast-stack.component.html',
})
export class ToastStackComponent {
  readonly toasts = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Keyboard users get time to read; a mouse click must not freeze the timers after the pointer leaves. */
  focusEntered(event: FocusEvent): void {
    if (event.target instanceof Element && event.target.matches(':focus-visible')) this.toasts.hold('focus');
  }

  focusLeft(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && this.host.nativeElement.contains(next)) return;
    this.toasts.release('focus');
  }
}
