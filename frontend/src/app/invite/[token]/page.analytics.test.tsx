/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import InvitePage from "./page";

const mockPush = vi.fn();
const mockReplace = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ token: "SECRETTOKEN" }),
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

const mockPreview = vi.fn();
const mockAccept = vi.fn();
vi.mock("@/lib/api", () => ({
  api: {
    members: {
      getInvitePreview: (...a: unknown[]) => mockPreview(...a),
      acceptInvitation: (...a: unknown[]) => mockAccept(...a),
    },
  },
}));

let user: unknown = null;
vi.mock("@/lib/supabase", () => ({
  createBrowserClient: () => ({
    auth: { getUser: async () => ({ data: { user } }) },
  }),
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

class HttpError extends Error {
  constructor(
    m: string,
    public status: number
  ) {
    super(m);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  user = null;
  mockPreview.mockResolvedValue({ status: "active", trip_name: "Paris" });
});

describe("InvitePage analytics", () => {
  it("tracks invite_viewed with the preview status", async () => {
    render(<InvitePage />);
    await screen.findByRole("button", { name: /sign up to join/i });
    expect(track).toHaveBeenCalledWith("invite_viewed", { status: "active" });
  });

  it("tracks expired previews", async () => {
    mockPreview.mockResolvedValue({ status: "expired", trip_name: "x" });
    render(<InvitePage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_viewed", { status: "expired" })
    );
  });

  it("tracks not_found and error outcomes", async () => {
    mockPreview.mockRejectedValue(new HttpError("nf", 404));
    const first = render(<InvitePage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_viewed", {
        status: "not_found",
      })
    );
    first.unmount();
    track.mockClear();
    mockPreview.mockRejectedValue(new Error("boom"));
    render(<InvitePage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_viewed", { status: "error" })
    );
  });

  it("tracks click intent for sign up and log in", async () => {
    render(<InvitePage />);
    await userEvent.click(
      await screen.findByRole("button", { name: /sign up to join/i })
    );
    expect(track).toHaveBeenCalledWith("invite_signup_clicked");
    await userEvent.click(screen.getByRole("button", { name: /log in/i }));
    expect(track).toHaveBeenCalledWith("invite_login_clicked");
  });

  it("tracks invite_accepted after the accept call resolves", async () => {
    user = { id: "u1" };
    mockAccept.mockResolvedValue({ trip_id: "t1" });
    render(<InvitePage />);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_accepted", { trip_id: "t1" })
    );
    expect(mockReplace).toHaveBeenCalledWith("/trips/t1");
  });

  it("does not track invite_accepted when accept fails", async () => {
    user = { id: "u1" };
    mockAccept.mockRejectedValue(new Error("net"));
    render(<InvitePage />);
    await screen.findByRole("button", { name: /sign up to join/i });
    expect(track.mock.calls.map((c) => c[0])).not.toContain("invite_accepted");
  });

  it("never sends the token", async () => {
    render(<InvitePage />);
    await screen.findByRole("button", { name: /sign up to join/i });
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRETTOKEN");
  });
});
