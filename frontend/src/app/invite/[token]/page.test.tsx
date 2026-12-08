/// <reference types="vitest/globals" />
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import InvitePage from "./page";

const mockPush = vi.fn();
let token = "abc123";
vi.mock("next/navigation", () => ({
  useParams: () => ({ token }),
  useRouter: () => ({ push: mockPush, replace: vi.fn() }),
}));

vi.mock("@/lib/api", () => ({
  api: {
    members: {
      getInvitePreview: vi.fn(async () => ({
        status: "active",
        trip_name: "Paris",
      })),
      acceptInvitation: vi.fn(),
    },
  },
}));

vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
  }),
}));

describe("InvitePage — login redirect target", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    token = "abc123";
  });

  it("passes the invite path as an encoded redirect to /login", async () => {
    render(<InvitePage />);
    await userEvent.click(
      await screen.findByRole("button", { name: /log in/i })
    );
    expect(mockPush).toHaveBeenCalledWith("/login?redirect=%2Finvite%2Fabc123");
  });

  it("keeps hostile token characters inside the redirect value", async () => {
    token = "x&tab=signup#y";
    render(<InvitePage />);
    await userEvent.click(
      await screen.findByRole("button", { name: /sign up to join/i })
    );
    const url = new URL(mockPush.mock.calls[0][0], "https://x.invalid");
    expect(url.searchParams.get("redirect")).toBe("/invite/x&tab=signup#y");
    expect(url.searchParams.getAll("tab")).toEqual(["signup"]);
  });
});
