import { createBrowserClient } from "@/lib/supabase";
import { getTracingHeaders, routeTemplate, track } from "@/lib/analytics";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

export class ApiError extends Error {
  /**
   * `detail` is whatever FastAPI sent: usually a string, but structured
   * errors (e.g. 409 `{code, non_empty_day_ids}`) keep their object shape and
   * validation errors arrive as an array.
   */
  constructor(
    message: string,
    public status: number,
    public detail?: unknown
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** Machine-readable error code when `detail` is an object with a `code`. */
  get code(): string | undefined {
    const d = this.detail;
    if (d && typeof d === "object" && !Array.isArray(d)) {
      const code = (d as { code?: unknown }).code;
      return typeof code === "string" ? code : undefined;
    }
    return undefined;
  }
}

/** Turn FastAPI's `detail` (string | object | validation array) into text. */
function describeDetail(detail: unknown, status: number): string {
  const fallback = `Request failed with status ${status}`;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((item) =>
        item && typeof item === "object" && "msg" in item
          ? String((item as { msg: unknown }).msg)
          : typeof item === "string"
            ? item
            : ""
      )
      .filter(Boolean);
    return msgs.length > 0 ? msgs.join("; ") : fallback;
  }
  if (detail && typeof detail === "object") {
    const { message, code } = detail as { message?: unknown; code?: unknown };
    if (typeof message === "string" && message) return message;
    if (typeof code === "string" && code) return `${fallback} (${code})`;
  }
  return fallback;
}

/** Build an ApiError from a parsed (or empty) error response body. */
export function apiErrorFromBody(body: unknown, status: number): ApiError {
  const detail =
    body && typeof body === "object"
      ? (body as { detail?: unknown }).detail
      : undefined;
  return new ApiError(describeDetail(detail, status), status, detail);
}

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

/**
 * Report an unexpected API failure to analytics: network errors (status 0),
 * 5xx and 429 only. Other 4xx are normal flows and the backend already records
 * them. Sends the route TEMPLATE and the machine code, never `detail`/`message`
 * (422 details echo user input).
 */
export function reportApiFailure(info: {
  method: string;
  path: string;
  status: number;
  code?: string;
}): void {
  const { status } = info;
  if (!(status === 0 || status === 429 || status >= 500)) return;
  track("api_client_error", {
    method: info.method.toUpperCase(),
    route: routeTemplate(info.path),
    status,
    code: info.code && SAFE_CODE.test(info.code) ? info.code : undefined,
  });
}

/** fetch() that reports network failures (not user aborts) and rethrows. */
export async function fetchReporting(
  path: string,
  init: RequestInit,
  method: string
): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, init);
  } catch (err) {
    if (!isAbort(err)) {
      reportApiFailure({ method, path, status: 0 });
    }
    throw err;
  }
}

/** Throw an ApiError for a non-ok response, reporting it first. */
export async function throwApiError(
  res: Response,
  method: string,
  path: string
): Promise<never> {
  const body = await res.json().catch(() => ({}));
  const error = apiErrorFromBody(body, res.status);
  reportApiFailure({ method, path, status: res.status, code: error.code });
  throw error;
}

export async function getAccessToken(): Promise<string | null> {
  const supabase = createBrowserClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

/**
 * Typed HTTP request helper.
 *
 * @param path    API path (will be prefixed with API_BASE)
 * @param options Standard RequestInit options
 * @param flags   `auth: false` to skip the Bearer token (public endpoints)
 */
export async function request<T>(
  path: string,
  options: RequestInit = {},
  flags: { auth?: boolean } = { auth: true }
): Promise<T> {
  const shouldAuth = flags.auth !== false;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...getTracingHeaders(),
    ...(options.headers as Record<string, string>),
  };

  if (shouldAuth) {
    const token = await getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  const res = await fetchReporting(
    path,
    { ...options, headers },
    options.method ?? "GET"
  );

  if (res.status === 204) {
    return undefined as T;
  }

  if (!res.ok) {
    return throwApiError(res, options.method ?? "GET", path);
  }

  return res.json();
}

export async function requestUpload<T>(
  path: string,
  file: File,
  extraFields?: Record<string, string>
): Promise<T> {
  const token = await getAccessToken();
  const formData = new FormData();
  formData.append("file", file);
  if (extraFields) {
    for (const [key, value] of Object.entries(extraFields)) {
      formData.append(key, value);
    }
  }

  const headers: Record<string, string> = { ...getTracingHeaders() };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetchReporting(
    path,
    { method: "POST", headers, body: formData },
    "POST"
  );

  if (res.status === 204) {
    return undefined as T;
  }

  if (!res.ok) {
    return throwApiError(res, "POST", path);
  }

  return res.json();
}
