/// <reference types="vitest/globals" />
import { render } from "@testing-library/react";
import { AnalyticsIdentity } from "./AnalyticsIdentity";

type AuthCb = (event: string, session: unknown) => void;
let authCb: AuthCb | null = null;
const unsubscribe = vi.fn();

vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      onAuthStateChange: (cb: AuthCb) => {
        authCb = cb;
        return { data: { subscription: { unsubscribe } } };
      },
    },
  }),
}));

const clearTripPrefetch = vi.fn();
vi.mock("@/features/trip-view/trip-prefetch", () => ({
  clearTripPrefetch: () => clearTripPrefetch(),
}));

const identifyUser = vi.fn();
const resetUser = vi.fn();
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({
  identifyUser: (...a: unknown[]) => identifyUser(...a),
  resetUser: () => resetUser(),
  track: (...a: unknown[]) => track(...a),
}));

const user = {
  id: "u1",
  email: "a@b.co",
  created_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "google" },
};

function setCookie(v: string | null) {
  document.cookie = "ph_auth_evt=; Max-Age=0; Path=/";
  if (v) document.cookie = `ph_auth_evt=${v}; Path=/`;
}

beforeEach(() => {
  vi.clearAllMocks();
  authCb = null;
  setCookie(null);
});

describe("AnalyticsIdentity", () => {
  it("renders nothing", () => {
    const { container } = render(<AnalyticsIdentity />);
    expect(container.innerHTML).toBe("");
  });

  it("identifies when a session with a user exists", () => {
    render(<AnalyticsIdentity />);
    authCb!("INITIAL_SESSION", { user });
    expect(identifyUser).toHaveBeenCalledWith(user);
    expect(resetUser).not.toHaveBeenCalled();
  });

  it("does NOT reset when the initial session is empty (anonymous visitor)", () => {
    render(<AnalyticsIdentity />);
    authCb!("INITIAL_SESSION", null);
    expect(resetUser).not.toHaveBeenCalled();
    expect(identifyUser).not.toHaveBeenCalled();
  });

  it("resets only on SIGNED_OUT", () => {
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_OUT", null);
    expect(resetUser).toHaveBeenCalledTimes(1);
    authCb!("TOKEN_REFRESHED", { user });
    expect(resetUser).toHaveBeenCalledTimes(1);
  });

  it("clears the trip prefetch on SIGNED_OUT", () => {
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_OUT", null);
    expect(clearTripPrefetch).toHaveBeenCalledTimes(1);
  });

  it("clears the trip prefetch when a different user signs in", () => {
    render(<AnalyticsIdentity />);
    authCb!("INITIAL_SESSION", { user });
    expect(clearTripPrefetch).not.toHaveBeenCalled();
    authCb!("TOKEN_REFRESHED", { user });
    authCb!("SIGNED_IN", { user });
    expect(clearTripPrefetch).not.toHaveBeenCalled();
    authCb!("SIGNED_IN", { user: { ...user, id: "u2" } });
    expect(clearTripPrefetch).toHaveBeenCalledTimes(1);
  });

  it("does not clear on the first session of an anonymous visitor", () => {
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_IN", { user });
    expect(clearTripPrefetch).not.toHaveBeenCalled();
  });

  it("unsubscribes on unmount", () => {
    const { unmount } = render(<AnalyticsIdentity />);
    unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it.each([
    ["signup:google", "user_signed_up", "google"],
    ["signup:email", "user_signed_up", "email"],
    ["login:google", "user_logged_in", "google"],
  ])(
    "consumes ph_auth_evt=%s after identify and deletes the cookie",
    (cookie, evt, method) => {
      setCookie(cookie);
      render(<AnalyticsIdentity />);
      authCb!("SIGNED_IN", { user });
      expect(track).toHaveBeenCalledWith(evt, { method });
      expect(identifyUser.mock.invocationCallOrder[0]).toBeLessThan(
        track.mock.invocationCallOrder[0]
      );
      expect(document.cookie).not.toContain("ph_auth_evt");
    }
  );

  it("decodes the percent-encoded cookie written by the server route", () => {
    setCookie("signup%3Agoogle");
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_IN", { user });
    expect(track).toHaveBeenCalledWith("user_signed_up", { method: "google" });
  });

  it("emits the auth event only once across repeated auth events", () => {
    setCookie("signup:google");
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_IN", { user });
    authCb!("INITIAL_SESSION", { user });
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("ignores a malformed or tampered cookie but still deletes it", () => {
    setCookie("signup:<script>");
    render(<AnalyticsIdentity />);
    authCb!("SIGNED_IN", { user });
    expect(track).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain("ph_auth_evt");
  });

  it("does not consume the cookie without a user", () => {
    setCookie("signup:google");
    render(<AnalyticsIdentity />);
    authCb!("INITIAL_SESSION", null);
    expect(track).not.toHaveBeenCalled();
    expect(document.cookie).toContain("ph_auth_evt=signup:google");
  });
});
