/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LoginForm } from "./LoginForm";

const mockPush = vi.fn();
let searchParams: Record<string, string> = {};
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => ({ get: (k: string) => searchParams[k] ?? null }),
}));

const mockSignInWithPassword = vi.fn();
const mockSignInWithOAuth = vi.fn();
const mockSignUp = vi.fn();
const mockReset = vi.fn();
vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      signInWithPassword: mockSignInWithPassword,
      signInWithOAuth: mockSignInWithOAuth,
      signUp: mockSignUp,
      resetPasswordForEmail: mockReset,
      getUser: () => Promise.resolve({ data: { user: null } }),
    },
  }),
}));

const track = vi.fn();
const identifyUser = vi.fn();
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => track(...a),
  identifyUser: (...a: unknown[]) => identifyUser(...a),
}));

async function fillAndSignIn() {
  await userEvent.type(screen.getByLabelText(/email/i), "user@test.com");
  await userEvent.type(screen.getByLabelText(/password/i), "password123");
  await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
  searchParams = {};
  mockSignInWithPassword.mockResolvedValue({
    data: { user: { id: "u1", email: "user@test.com" } },
    error: null,
  });
  mockSignInWithOAuth.mockResolvedValue({ error: null });
  mockSignUp.mockResolvedValue({ error: null });
  mockReset.mockResolvedValue({ error: null });
});

describe("LoginForm analytics", () => {
  it("identifies then tracks user_logged_in before navigating", async () => {
    render(<LoginForm />);
    await fillAndSignIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(identifyUser).toHaveBeenCalledWith({
      id: "u1",
      email: "user@test.com",
    });
    expect(track).toHaveBeenCalledWith("user_logged_in", {
      method: "password",
    });
    expect(identifyUser.mock.invocationCallOrder[0]).toBeLessThan(
      track.mock.invocationCallOrder[0]
    );
    expect(track.mock.invocationCallOrder[0]).toBeLessThan(
      mockPush.mock.invocationCallOrder[0]
    );
  });

  it("tracks login_failed with the error code only (never the message/email)", async () => {
    mockSignInWithPassword.mockResolvedValue({
      data: { user: null },
      error: {
        code: "invalid_credentials",
        message: "Invalid login for user@test.com",
      },
    });
    render(<LoginForm />);
    await fillAndSignIn();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("login_failed", {
        method: "password",
        code: "invalid_credentials",
      })
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("user@test.com");
    expect(track).not.toHaveBeenCalledWith("user_logged_in", expect.anything());
    expect(identifyUser).not.toHaveBeenCalled();
  });

  it("tolerates an error without a code", async () => {
    mockSignInWithPassword.mockResolvedValue({
      data: { user: null },
      error: { message: "x" },
    });
    render(<LoginForm />);
    await fillAndSignIn();
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("login_failed", {
        method: "password",
        code: undefined,
      })
    );
  });

  async function fillSignup() {
    await userEvent.type(screen.getByLabelText(/email/i), "new@test.com");
    await userEvent.type(screen.getByLabelText(/^password$/i), "password123");
    await userEvent.type(
      screen.getByLabelText(/confirm password/i),
      "password123"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /create account/i })
    );
  }

  it("tracks signup_started (via_invite=false)", async () => {
    searchParams = { tab: "signup" };
    render(<LoginForm />);
    await fillSignup();
    await waitFor(() => expect(mockSignUp).toHaveBeenCalled());
    expect(track).toHaveBeenCalledWith("signup_started", {
      method: "password",
      via_invite: false,
    });
  });

  it("tracks signup_started with via_invite=true for invite redirects", async () => {
    searchParams = { tab: "signup", redirect: "/invite/tok" };
    render(<LoginForm />);
    await fillSignup();
    await waitFor(() => expect(mockSignUp).toHaveBeenCalled());
    expect(track).toHaveBeenCalledWith("signup_started", {
      method: "password",
      via_invite: true,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain("tok");
  });

  it("does not track signup_started when passwords differ", async () => {
    searchParams = { tab: "signup" };
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), "new@test.com");
    await userEvent.type(screen.getByLabelText(/^password$/i), "password123");
    await userEvent.type(
      screen.getByLabelText(/confirm password/i),
      "different1"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /create account/i })
    );
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks oauth_started", async () => {
    render(<LoginForm />);
    await userEvent.click(
      screen.getByRole("button", { name: /continue with google/i })
    );
    await waitFor(() => expect(mockSignInWithOAuth).toHaveBeenCalled());
    expect(track).toHaveBeenCalledWith("oauth_started", {
      provider: "google",
      via_invite: false,
    });
  });

  it("tracks password_reset_requested on success only", async () => {
    render(<LoginForm />);
    await userEvent.type(screen.getByLabelText(/email/i), "user@test.com");
    await userEvent.click(
      screen.getByRole("button", { name: /forgot your password/i })
    );
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("password_reset_requested")
    );
    track.mockClear();
    mockReset.mockResolvedValue({ error: { message: "rate" } });
    await userEvent.click(
      screen.getByRole("button", { name: /forgot your password/i })
    );
    await waitFor(() => expect(mockReset).toHaveBeenCalledTimes(2));
    expect(track).not.toHaveBeenCalled();
  });
});
