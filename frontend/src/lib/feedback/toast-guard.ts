/**
 * Toasts render in their own portal, outside any open Dialog or Sheet. Radix
 * reads a click or focus landing there as an "outside" interaction and closes
 * the modal. Dialog and Sheet call this from `onInteractOutside` so a toast
 * (for example its Undo or Try again button) never dismisses the modal under it.
 *
 * Deliberately free of any `sonner` import: it only matches the library's
 * documented host attribute.
 */
export function keepOpenForToasts(event: {
  target: EventTarget | null;
  preventDefault: () => void;
}): void {
  const target = event.target;
  if (target instanceof Element && target.closest("[data-sonner-toaster]")) {
    event.preventDefault();
  }
}
