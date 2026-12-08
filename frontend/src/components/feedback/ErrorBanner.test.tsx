/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ErrorBanner } from "./ErrorBanner";

describe("ErrorBanner", () => {
  it("renders error message with alert role", () => {
    render(<ErrorBanner message="Something went wrong" />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
  });

  it("renders retry button when onRetry provided", async () => {
    const handleRetry = vi.fn();
    render(<ErrorBanner message="Failed to load" onRetry={handleRetry} />);
    const retryBtn = screen.getByRole("button", { name: /try again/i });
    await userEvent.click(retryBtn);
    expect(handleRetry).toHaveBeenCalledOnce();
  });

  it("does not render retry button when onRetry is not provided", () => {
    render(<ErrorBanner message="Error" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders a Dismiss button (default label) when onDismiss is provided, without Try again", async () => {
    const onDismiss = vi.fn();
    render(<ErrorBanner message="Failed" onDismiss={onDismiss} />);
    expect(
      screen.queryByRole("button", { name: /try again/i })
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("supports custom retryLabel and dismissLabel and renders both actions", async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    render(
      <ErrorBanner
        message="Failed"
        onRetry={onRetry}
        retryLabel="Retry move"
        onDismiss={onDismiss}
        dismissLabel="Close"
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry move" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: /try again/i })
    ).not.toBeInTheDocument();
  });
});
