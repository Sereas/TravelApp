import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GlobalError from "./global-error";

const captureError = vi.fn();
vi.mock("@/lib/analytics", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

function makeError(digest?: string) {
  const err = new Error("secret-token-abc123 user@example.com") as Error & {
    digest?: string;
  };
  err.stack = "Error: STACKTRACE-MARKER\n    at somewhere";
  if (digest) err.digest = digest;
  return err;
}

// global-error replaces the root layout, so it renders <html><body>. Mount it
// on `document` itself to avoid invalid nesting inside a <div> container.
function renderGlobal(error: Error & { digest?: string }, reset = vi.fn()) {
  const view = render(<GlobalError error={error} reset={reset} />, {
    container: document,
  });
  return { ...view, reset };
}

beforeEach(() => vi.clearAllMocks());

describe("app/global-error.tsx", () => {
  it("reports once on mount with the global boundary source and digest", () => {
    const error = makeError("g10b4l");
    const { rerender, reset } = renderGlobal(error);
    rerender(<GlobalError error={error} reset={reset} />);
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(captureError).toHaveBeenCalledWith(error, {
      source: "global_error_boundary",
      digest: "g10b4l",
    });
  });

  it("renders its own html and body elements", () => {
    renderGlobal(makeError());
    expect(document.documentElement.tagName).toBe("HTML");
    expect(document.body).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  });

  it("never leaks the message or stack", () => {
    renderGlobal(makeError("abc"));
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("secret-token-abc123");
    expect(text).not.toContain("user@example.com");
    expect(text).not.toContain("STACKTRACE-MARKER");
  });

  it("calls reset when Try again is clicked", async () => {
    const { reset } = renderGlobal(makeError());
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
