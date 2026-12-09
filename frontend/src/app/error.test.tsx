import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ErrorPage from "./error";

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

beforeEach(() => vi.clearAllMocks());

describe("app/error.tsx", () => {
  it("reports the error once on mount with the boundary source and digest", () => {
    const error = makeError("d1g3st");
    render(<ErrorPage error={error} reset={vi.fn()} />);
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(captureError).toHaveBeenCalledWith(error, {
      source: "error_boundary",
      digest: "d1g3st",
    });
  });

  it("does not report twice when re-rendered with the same error", () => {
    const error = makeError("d1g3st");
    const reset = vi.fn();
    const { rerender } = render(<ErrorPage error={error} reset={reset} />);
    rerender(<ErrorPage error={error} reset={reset} />);
    expect(captureError).toHaveBeenCalledTimes(1);
  });

  it("reports without a digest when the error has none", () => {
    const error = makeError();
    render(<ErrorPage error={error} reset={vi.fn()} />);
    expect(captureError).toHaveBeenCalledWith(error, {
      source: "error_boundary",
      digest: undefined,
    });
  });

  it("renders a heading and never leaks the message or stack", () => {
    render(<ErrorPage error={makeError("abc")} reset={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("secret-token-abc123");
    expect(text).not.toContain("user@example.com");
    expect(text).not.toContain("STACKTRACE-MARKER");
  });

  it("shows the digest as an error reference only when present", () => {
    const { unmount } = render(
      <ErrorPage error={makeError("d1g3st")} reset={vi.fn()} />
    );
    expect(screen.getByText(/error reference/i)).toBeInTheDocument();
    expect(document.body.textContent).toContain("d1g3st");
    unmount();

    render(<ErrorPage error={makeError()} reset={vi.fn()} />);
    expect(screen.queryByText(/error reference/i)).not.toBeInTheDocument();
  });

  it("calls reset when Try again is clicked", async () => {
    const reset = vi.fn();
    render(<ErrorPage error={makeError()} reset={reset} />);
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("links back to the trips list", () => {
    render(<ErrorPage error={makeError()} reset={vi.fn()} />);
    expect(
      screen.getByRole("link", { name: /back to my trips/i })
    ).toHaveAttribute("href", "/trips");
  });
});
