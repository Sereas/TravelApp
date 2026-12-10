export type DeviceKind = "mobile" | "desktop";

/** Coarse viewport class shared by every event that reports a device. */
export function deviceKind(): DeviceKind {
  try {
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 767px)").matches
    ) {
      return "mobile";
    }
  } catch {
    // fall through
  }
  return "desktop";
}
