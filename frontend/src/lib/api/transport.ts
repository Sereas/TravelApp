import { createBrowserClient } from "@/lib/supabase";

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
    ...(options.headers as Record<string, string>),
  };

  if (shouldAuth) {
    const token = await getAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw apiErrorFromBody(body, res.status);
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

  const headers: Record<string, string> = {};
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers,
    body: formData,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw apiErrorFromBody(body, res.status);
  }

  return res.json();
}
