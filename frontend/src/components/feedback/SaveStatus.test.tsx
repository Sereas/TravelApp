import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SaveStatus } from "./SaveStatus";

describe("SaveStatus", () => {
  it("renders nothing when idle", () => {
    const { container } = render(<SaveStatus status="idle" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows Saving… as a polite status", () => {
    render(<SaveStatus status="saving" />);
    const el = screen.getByRole("status");
    expect(el).toHaveTextContent("Saving…");
    expect(el).toHaveAttribute("aria-live", "polite");
  });

  it("shows Saved as a polite status", () => {
    render(<SaveStatus status="saved" />);
    const el = screen.getByRole("status");
    expect(el).toHaveTextContent("Saved");
    expect(el).toHaveAttribute("aria-live", "polite");
  });

  it("shows a persistent error alert with the default message", () => {
    render(<SaveStatus status="error" />);
    const el = screen.getByRole("alert");
    expect(el).toHaveTextContent("Not saved");
    expect(el).toHaveAttribute("aria-live", "polite");
  });

  it("shows a custom error message after 'Not saved'", () => {
    render(<SaveStatus status="error" message="Party size was not saved" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Party size was not saved"
    );
  });

  it("renders no buttons without handlers", () => {
    render(<SaveStatus status="error" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("calls onRetry and onDismiss", async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    render(
      <SaveStatus status="error" onRetry={onRetry} onDismiss={onDismiss} />
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not render buttons in non-error states", () => {
    render(
      <SaveStatus status="saved" onRetry={() => {}} onDismiss={() => {}} />
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
