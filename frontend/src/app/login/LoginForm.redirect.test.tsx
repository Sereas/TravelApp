/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LoginForm } from "./LoginForm";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefresh = vi.fn();
let searchParams: Record<string, string> = {};
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    refresh: mockRefresh,
    replace: mockReplace,
  }),
  useSearchParams: () => ({ get: (k: string) => searchParams[k] ?? null }),
}));

const mockSignInWithPassword = vi.fn();
const mockSignInWithOAuth = vi.fn();
const mockSignUp = vi.fn();
const mockGetUser = vi.fn();

vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      signInWithPassword: mockSignInWithPassword,
      signInWithOAuth: mockSignInWithOAuth,
      signUp: mockSignUp,
      getUser: () => mockGetUser(),
    },
  }),
}));

const EVIL = "https://evil.example";

async function submitLogin() {
  await userEvent.type(screen.getByLabelText(/email/i), "user@test.com");
  await userEvent.type(screen.getByLabelText(/password/i), "password123");
  await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));
}

describe("LoginForm — redirect parameter handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParams = {};
    mockGetUser.mockResolvedValue({ data: { user: null } });
    mockSignInWithPassword.mockResolvedValue({ error: null });
    mockSignInWithOAuth.mockResolvedValue({ error: null });
    mockSignUp.mockResolvedValue({ error: null });
  });

  it("goes to the default destination when ?redirect is an external URL", async () => {
    searchParams = { redirect: EVIL };
    render(<LoginForm />);
    await submitLogin();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/trips"));
    expect(mockPush).not.toHaveBeenCalledWith(EVIL);
  });

  it.each(["//evil.example", "/\\evil.example", "javascript:alert(1)"])(
    "falls back to /trips for ?redirect=%s",
    async (bad) => {
      searchParams = { redirect: bad };
      render(<LoginForm />);
      await submitLogin();

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/trips"));
      expect(mockPush).toHaveBeenCalledTimes(1);
    }
  );

  it("honours a safe internal ?redirect", async () => {
    searchParams = { redirect: "/invite/abc123" };
    render(<LoginForm />);
    await submitLogin();

    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/invite/abc123")
    );
  });

  it("does not replace() to an external URL for an already signed-in user", async () => {
    searchParams = { redirect: EVIL };
    mockGetUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    render(<LoginForm />);

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/trips"));
    expect(mockReplace).not.toHaveBeenCalledWith(EVIL);
  });

  it("does not forward an unsafe redirect into the signup callback URL", async () => {
    searchParams = { redirect: EVIL, tab: "signup" };
    render(<LoginForm />);

    await userEvent.type(screen.getByLabelText(/email/i), "new@test.com");
    await userEvent.type(screen.getByLabelText(/^password$/i), "password123");
    await userEvent.type(
      screen.getByLabelText(/confirm password/i),
      "password123"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /create account/i })
    );

    await waitFor(() => expect(mockSignUp).toHaveBeenCalled());
    const url = mockSignUp.mock.calls[0][0].options.emailRedirectTo as string;
    expect(url).not.toContain("evil");
    expect(url).not.toContain("next=");
  });

  it("does not forward an unsafe redirect into the Google OAuth callback URL", async () => {
    searchParams = { redirect: "//evil.example" };
    render(<LoginForm />);
    await userEvent.click(
      screen.getByRole("button", { name: /continue with google/i })
    );

    await waitFor(() => expect(mockSignInWithOAuth).toHaveBeenCalled());
    const url = mockSignInWithOAuth.mock.calls[0][0].options
      .redirectTo as string;
    expect(url).not.toContain("evil");
    expect(url).not.toContain("next=");
  });

  it("forwards a safe redirect (encoded) into the OAuth callback URL", async () => {
    searchParams = { redirect: "/invite/abc123" };
    render(<LoginForm />);
    await userEvent.click(
      screen.getByRole("button", { name: /continue with google/i })
    );

    await waitFor(() => expect(mockSignInWithOAuth).toHaveBeenCalled());
    const url = mockSignInWithOAuth.mock.calls[0][0].options
      .redirectTo as string;
    expect(url).toContain("next=%2Finvite%2Fabc123");
  });
});
