/// <reference types="vitest/globals" />

const ph = vi.hoisted(() => ({
  __loaded: true,
  capture: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
  captureException: vi.fn(),
  get_distinct_id: vi.fn(() => "anon-1"),
  get_session_id: vi.fn(() => "sess-1"),
}));
vi.mock("posthog-js", () => ({ default: ph }));

import {
  track,
  identifyUser,
  resetUser,
  captureError,
  getTracingHeaders,
  isAnalyticsActive,
  routeTemplate,
  emailDomain,
} from "./index";

beforeEach(() => {
  vi.clearAllMocks();
  ph.__loaded = true;
  ph.get_distinct_id.mockReturnValue("anon-1");
  ph.get_session_id.mockReturnValue("sess-1");
});

describe("track", () => {
  it("captures the event with props", () => {
    track("user_logged_in", { method: "password" });
    expect(ph.capture).toHaveBeenCalledWith("user_logged_in", {
      method: "password",
    });
  });

  it("captures prop-less events", () => {
    track("password_updated");
    expect(ph.capture).toHaveBeenCalledWith("password_updated", undefined);
  });

  it("is a no-op before init", () => {
    ph.__loaded = false;
    track("password_updated");
    expect(ph.capture).not.toHaveBeenCalled();
  });

  it("never throws when posthog throws", () => {
    ph.capture.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    expect(() => track("password_updated")).not.toThrow();
  });
});

describe("identifyUser", () => {
  const user = {
    id: "11111111-1111-1111-1111-111111111111",
    email: "Jane@Example.COM",
    created_at: "2026-01-02T03:04:05Z",
    app_metadata: { provider: "google" },
  };

  it("identifies with $set and $set_once", () => {
    expect(identifyUser(user)).toBe(true);
    expect(ph.identify).toHaveBeenCalledWith(
      user.id,
      {
        email: "Jane@Example.COM",
        email_domain: "example.com",
        auth_provider: "google",
      },
      { signed_up_at: "2026-01-02T03:04:05Z" }
    );
  });

  it("defaults provider to email and omits missing email", () => {
    identifyUser({ id: "u1" });
    expect(ph.identify).toHaveBeenCalledWith(
      "u1",
      { auth_provider: "email" },
      {}
    );
  });

  it("is idempotent when already identified as that user", () => {
    ph.get_distinct_id.mockReturnValue(user.id);
    expect(identifyUser(user)).toBe(false);
    expect(ph.identify).not.toHaveBeenCalled();
  });

  it("is a no-op before init", () => {
    ph.__loaded = false;
    expect(identifyUser(user)).toBe(false);
    expect(ph.identify).not.toHaveBeenCalled();
  });
});

describe("emailDomain", () => {
  it.each([
    ["a@B.com", "b.com"],
    ["nodomain", undefined],
    [undefined, undefined],
    ["a@", undefined],
  ])("%s -> %s", (input, expected) => {
    expect(emailDomain(input)).toBe(expected);
  });
});

describe("resetUser / captureError", () => {
  it("resets", () => {
    resetUser();
    expect(ph.reset).toHaveBeenCalledTimes(1);
  });
  it("reset no-op before init", () => {
    ph.__loaded = false;
    resetUser();
    expect(ph.reset).not.toHaveBeenCalled();
  });
  it("captures exceptions with props", () => {
    const err = new Error("x");
    captureError(err, { digest: "d1" });
    expect(ph.captureException).toHaveBeenCalledWith(err, { digest: "d1" });
  });
  it("captureError no-op before init and never throws", () => {
    ph.__loaded = false;
    captureError(new Error("x"));
    expect(ph.captureException).not.toHaveBeenCalled();
    ph.__loaded = true;
    ph.captureException.mockImplementationOnce(() => {
      throw new Error("b");
    });
    expect(() => captureError(new Error("x"))).not.toThrow();
  });
});

describe("getTracingHeaders / isAnalyticsActive", () => {
  it("returns both headers when initialised", () => {
    expect(isAnalyticsActive()).toBe(true);
    expect(getTracingHeaders()).toEqual({
      "X-PostHog-Session-Id": "sess-1",
      "X-PostHog-Distinct-Id": "anon-1",
    });
  });
  it("returns {} before init", () => {
    ph.__loaded = false;
    expect(isAnalyticsActive()).toBe(false);
    expect(getTracingHeaders()).toEqual({});
  });
  it("omits values that are missing or not header-safe", () => {
    ph.get_session_id.mockReturnValue("");
    ph.get_distinct_id.mockReturnValue("bad id\nx");
    expect(getTracingHeaders()).toEqual({});
  });
  it("returns {} when posthog throws", () => {
    ph.get_session_id.mockImplementation(() => {
      throw new Error("x");
    });
    expect(getTracingHeaders()).toEqual({});
    ph.get_session_id.mockReturnValue("sess-1");
  });
});

describe("routeTemplate", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000";
  it.each([
    [`/api/v1/trips/${uuid}/days/${uuid}`, "/api/v1/trips/{id}/days/{id}"],
    ["/api/v1/shared/SECRETtok-en_1", "/api/v1/shared/{token}"],
    ["/api/v1/shared/SECRETtok/x?y=1", "/api/v1/shared/{token}/x"],
    [
      "/api/v1/invitations/abcDEF123/accept",
      "/api/v1/invitations/{token}/accept",
    ],
    // Frontend page paths (page_not_found) carry invite tokens too.
    ["/invite/abcDEF123/extra", "/invite/{token}/extra"],
    ["/shared/SECRETtok/nope", "/shared/{token}/nope"],
    [`/api/v1/trips/${uuid}?include=1#f`, "/api/v1/trips/{id}"],
    ["/api/v1/trips", "/api/v1/trips"],
    [`/api/v1/trips/${uuid.toUpperCase()}`, "/api/v1/trips/{id}"],
  ])("%s -> %s", (input, expected) => {
    expect(routeTemplate(input)).toBe(expected);
  });
});
