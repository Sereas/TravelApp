/// <reference types="vitest/globals" />

const mockGetSession = vi.fn();
vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({ auth: { getSession: mockGetSession } }),
}));

const mockTrack = vi.fn();
const mockHeaders = vi.fn();
vi.mock("@/lib/analytics", async (orig) => ({
  ...(await orig<typeof import("@/lib/analytics")>()),
  track: (...a: unknown[]) => mockTrack(...a),
  getTracingHeaders: () => mockHeaders(),
}));

import { request, requestUpload, reportApiFailure } from "./transport";
import { importGoogleListStream } from "./locations";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

function res(status: number, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSession.mockResolvedValue({
    data: { session: { access_token: "jwt" } },
  });
  mockHeaders.mockReturnValue({});
  global.fetch = vi.fn();
});

const fetchMock = () => global.fetch as ReturnType<typeof vi.fn>;

describe("reportApiFailure", () => {
  it.each([500, 502, 503, 429, 0])("reports status %i", (status) => {
    reportApiFailure({ method: "GET", path: "/api/v1/trips", status });
    expect(mockTrack).toHaveBeenCalledWith("api_client_error", {
      method: "GET",
      route: "/api/v1/trips",
      status,
      code: undefined,
    });
  });

  it.each([400, 401, 403, 404, 409, 422])(
    "ignores expected 4xx %i",
    (status) => {
      reportApiFailure({ method: "GET", path: "/api/v1/trips", status });
      expect(mockTrack).not.toHaveBeenCalled();
    }
  );

  it("templates uuids and tokens in the route", () => {
    reportApiFailure({
      method: "POST",
      path: `/api/v1/trips/${UUID}/days?x=1`,
      status: 500,
    });
    reportApiFailure({
      method: "POST",
      path: "/api/v1/invitations/SECRETtok/accept",
      status: 500,
    });
    expect(mockTrack.mock.calls[0][1].route).toBe("/api/v1/trips/{id}/days");
    expect(mockTrack.mock.calls[1][1].route).toBe(
      "/api/v1/invitations/{token}/accept"
    );
    expect(JSON.stringify(mockTrack.mock.calls)).not.toContain("SECRETtok");
  });

  it("keeps safe codes and drops anything free-text like", () => {
    reportApiFailure({
      method: "GET",
      path: "/x",
      status: 500,
      code: "non_empty_days",
    });
    reportApiFailure({
      method: "GET",
      path: "/x",
      status: 500,
      code: "Bad input for a@b.co",
    });
    expect(mockTrack.mock.calls[0][1].code).toBe("non_empty_days");
    expect(mockTrack.mock.calls[1][1].code).toBeUndefined();
  });
});

describe("request() failure reporting", () => {
  it("reports 5xx without detail or message", async () => {
    fetchMock().mockResolvedValue(
      res(500, { detail: "db exploded for user@x.co at /shared/SECRETtok" })
    );
    await expect(
      request(`/api/v1/trips/${UUID}`, { method: "DELETE" })
    ).rejects.toMatchObject({ status: 500 });
    expect(mockTrack).toHaveBeenCalledTimes(1);
    const [name, props] = mockTrack.mock.calls[0];
    expect(name).toBe("api_client_error");
    expect(props).toEqual({
      method: "DELETE",
      route: "/api/v1/trips/{id}",
      status: 500,
      code: undefined,
    });
    expect(JSON.stringify(props)).not.toContain("user@x.co");
  });

  it("reports 429 and includes a structured code", async () => {
    fetchMock().mockResolvedValue(res(429, { detail: { code: "user_cap" } }));
    await expect(request("/api/v1/x")).rejects.toMatchObject({ status: 429 });
    expect(mockTrack.mock.calls[0][1]).toMatchObject({
      status: 429,
      code: "user_cap",
    });
  });

  it("does not report 4xx (including 422 with echoed input)", async () => {
    fetchMock().mockResolvedValue(
      res(422, { detail: [{ msg: "bad", input: "private note" }] })
    );
    await expect(
      request("/api/v1/x", { method: "POST" })
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it("reports a network failure as status 0 and rethrows the original error", async () => {
    const err = new TypeError("Failed to fetch");
    fetchMock().mockRejectedValue(err);
    await expect(request("/api/v1/trips")).rejects.toBe(err);
    expect(mockTrack.mock.calls[0][1]).toMatchObject({
      status: 0,
      method: "GET",
    });
  });

  it("does not report user aborts", async () => {
    const err = new DOMException("aborted", "AbortError");
    fetchMock().mockRejectedValue(err);
    await expect(request("/api/v1/trips")).rejects.toBe(err);
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it("does not report successes", async () => {
    fetchMock().mockResolvedValue(res(200, { ok: 1 }));
    await request("/api/v1/trips");
    expect(mockTrack).not.toHaveBeenCalled();
  });
});

describe("requestUpload() failure reporting", () => {
  const file = new File(["x"], "a.png", { type: "image/png" });

  it("reports 5xx with the route template", async () => {
    fetchMock().mockResolvedValue(res(503));
    await expect(
      requestUpload(`/api/v1/trips/${UUID}/locations/${UUID}/photo`, file)
    ).rejects.toMatchObject({ status: 503 });
    expect(mockTrack.mock.calls[0][1]).toMatchObject({
      method: "POST",
      route: "/api/v1/trips/{id}/locations/{id}/photo",
      status: 503,
    });
  });

  it("reports network failure", async () => {
    fetchMock().mockRejectedValue(new TypeError("net"));
    await expect(requestUpload("/api/v1/x", file)).rejects.toThrow("net");
    expect(mockTrack.mock.calls[0][1].status).toBe(0);
  });
});

describe("SSE import failure reporting", () => {
  const url = `/api/v1/trips/${UUID}/locations/import-google-list-stream`;

  it("reports 5xx", async () => {
    fetchMock().mockResolvedValue(
      res(500, { detail: "boom https://maps.app.goo.gl/SECRET" })
    );
    await expect(
      importGoogleListStream(
        UUID,
        { google_list_url: "https://maps.app.goo.gl/SECRET" },
        vi.fn()
      )
    ).rejects.toMatchObject({ status: 500 });
    expect(mockTrack.mock.calls[0][1]).toEqual({
      method: "POST",
      route: url.replace(UUID, "{id}"),
      status: 500,
      code: undefined,
    });
    expect(JSON.stringify(mockTrack.mock.calls)).not.toContain("SECRET");
  });

  it("reports 429 but not 4xx", async () => {
    fetchMock().mockResolvedValue(res(429, { detail: { code: "global_cap" } }));
    await expect(
      importGoogleListStream(UUID, { google_list_url: "u" }, vi.fn())
    ).rejects.toMatchObject({ status: 429 });
    expect(mockTrack.mock.calls[0][1]).toMatchObject({
      status: 429,
      code: "global_cap",
    });

    mockTrack.mockClear();
    fetchMock().mockResolvedValue(res(400, { detail: "bad url" }));
    await expect(
      importGoogleListStream(UUID, { google_list_url: "u" }, vi.fn())
    ).rejects.toMatchObject({ status: 400 });
    expect(mockTrack).not.toHaveBeenCalled();
  });

  it("reports network failures but not aborts", async () => {
    fetchMock().mockRejectedValue(new TypeError("net"));
    await expect(
      importGoogleListStream(UUID, { google_list_url: "u" }, vi.fn())
    ).rejects.toThrow("net");
    expect(mockTrack.mock.calls[0][1].status).toBe(0);

    mockTrack.mockClear();
    fetchMock().mockRejectedValue(new DOMException("a", "AbortError"));
    await expect(
      importGoogleListStream(UUID, { google_list_url: "u" }, vi.fn())
    ).rejects.toThrow();
    expect(mockTrack).not.toHaveBeenCalled();
  });
});

describe("PostHog tracing headers on backend requests", () => {
  const tracing = {
    "X-PostHog-Session-Id": "sess-1",
    "X-PostHog-Distinct-Id": "user-1",
  };

  it("request() adds them when analytics is active", async () => {
    mockHeaders.mockReturnValue(tracing);
    fetchMock().mockResolvedValue(res(200));
    await request("/api/v1/trips");
    expect(fetchMock().mock.calls[0][1].headers).toMatchObject(tracing);
  });

  it("request() sends none when analytics is inactive", async () => {
    fetchMock().mockResolvedValue(res(200));
    await request("/api/v1/trips");
    const h = fetchMock().mock.calls[0][1].headers;
    expect(Object.keys(h).filter((k) => k.startsWith("X-PostHog"))).toEqual([]);
  });

  it("requestUpload() adds them", async () => {
    mockHeaders.mockReturnValue(tracing);
    fetchMock().mockResolvedValue(res(200));
    await requestUpload("/api/v1/x", new File(["x"], "a.png"));
    expect(fetchMock().mock.calls[0][1].headers).toMatchObject(tracing);
  });

  it("the SSE import adds them", async () => {
    mockHeaders.mockReturnValue(tracing);
    fetchMock().mockResolvedValue({
      ...res(200),
      body: {
        getReader: () => ({ read: () => Promise.resolve({ done: true }) }),
      },
    });
    await importGoogleListStream(UUID, { google_list_url: "u" }, vi.fn());
    expect(fetchMock().mock.calls[0][1].headers).toMatchObject(tracing);
  });

  it("never overrides an explicit caller header", async () => {
    mockHeaders.mockReturnValue(tracing);
    fetchMock().mockResolvedValue(res(200));
    await request("/api/v1/x", { headers: { "X-PostHog-Session-Id": "mine" } });
    expect(fetchMock().mock.calls[0][1].headers["X-PostHog-Session-Id"]).toBe(
      "mine"
    );
  });
});
