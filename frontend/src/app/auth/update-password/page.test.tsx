/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import UpdatePasswordPage from "./page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const mockUpdateUser = vi.fn();
vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: {
      getSession: () =>
        Promise.resolve({ data: { session: { access_token: "t" } } }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
      updateUser: mockUpdateUser,
    },
  }),
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({
  track: (...a: unknown[]) => track(...a),
}));

async function submit(password: string, confirm: string) {
  await userEvent.type(
    await screen.findByLabelText(/^new password$/i),
    password
  );
  await userEvent.type(screen.getByLabelText(/confirm password/i), confirm);
  await userEvent.click(
    screen.getByRole("button", { name: /update password/i })
  );
}

describe("UpdatePasswordPage analytics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateUser.mockResolvedValue({ error: null });
  });

  it("tracks password_updated after a successful update", async () => {
    render(<UpdatePasswordPage />);
    await submit("password123", "password123");
    await waitFor(() => expect(track).toHaveBeenCalledWith("password_updated"));
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("does not track when the update fails", async () => {
    mockUpdateUser.mockResolvedValue({ error: { message: "weak" } });
    render(<UpdatePasswordPage />);
    await submit("password123", "password123");
    await screen.findByText(/weak/);
    expect(track).not.toHaveBeenCalled();
  });

  it("does not track when validation fails", async () => {
    render(<UpdatePasswordPage />);
    await submit("password123", "different12");
    await screen.findByText(/do not match/i);
    expect(track).not.toHaveBeenCalled();
  });
});
