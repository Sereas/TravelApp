/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const m = {
  listMembers: vi.fn(),
  listInvitations: vi.fn(),
  createInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  removeMember: vi.fn(),
  getShare: vi.fn(),
  createShare: vi.fn(),
  revokeShare: vi.fn(),
};
vi.mock("@/lib/api", () => ({
  api: {
    members: {
      listMembers: (...a: unknown[]) => m.listMembers(...a),
      listInvitations: (...a: unknown[]) => m.listInvitations(...a),
      createInvitation: (...a: unknown[]) => m.createInvitation(...a),
      revokeInvitation: (...a: unknown[]) => m.revokeInvitation(...a),
      removeMember: (...a: unknown[]) => m.removeMember(...a),
    },
    sharing: {
      getShare: (...a: unknown[]) => m.getShare(...a),
      createShare: (...a: unknown[]) => m.createShare(...a),
      revokeShare: (...a: unknown[]) => m.revokeShare(...a),
    },
  },
}));
const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...a: unknown[]) => track(...a) }));

import { ShareTripDialog } from "./ShareTripDialog";

const INVITE = {
  id: "i1",
  invite_url: "https://x.test/invite/SECRET",
  expires_at: "2099-01-01T00:00:00Z",
  created_at: "2026-01-01T00:00:00Z",
  revoked_at: null,
  is_active: true,
};
const SHARE = {
  share_token: "tok",
  share_url: "https://x.test/shared/SECRET",
  created_at: "2026-01-01T00:00:00Z",
  expires_at: null,
};
const MEMBER = {
  id: "m1",
  user_id: "u1",
  email: "ed@example.test",
  role: "editor",
  joined_at: "2026-01-01T00:00:00Z",
};

let writeText: ReturnType<typeof vi.fn>;

function setup() {
  render(
    <ShareTripDialog
      tripId="t1"
      open
      onOpenChange={() => {}}
      userRole="owner"
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  m.listMembers.mockResolvedValue([MEMBER]);
  m.listInvitations.mockResolvedValue([]);
  m.getShare.mockResolvedValue(null);
  m.createInvitation.mockResolvedValue(INVITE);
  m.revokeInvitation.mockResolvedValue(undefined);
  m.removeMember.mockResolvedValue(undefined);
  m.createShare.mockResolvedValue(SHARE);
  m.revokeShare.mockResolvedValue(undefined);
});

const click = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole("button", { name }));

describe("ShareTripDialog analytics — invites and members", () => {
  it("tracks invite_link_created after success", async () => {
    setup();
    await click(/create invite link/i);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_link_created")
    );
  });

  it("does not track invite_link_created when the API fails", async () => {
    m.createInvitation.mockRejectedValue(new Error("x"));
    setup();
    await click(/create invite link/i);
    await screen.findByText(/failed to create invite link/i);
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks invite_link_copied without the URL", async () => {
    m.listInvitations.mockResolvedValue([INVITE]);
    setup();
    await click("Copy invite link");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_link_copied")
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRET");
  });

  it("tracks invite_link_revoked via the confirm dialog", async () => {
    m.listInvitations.mockResolvedValue([INVITE]);
    setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "Revoke" })
    );
    const confirm = (
      await screen.findAllByRole("button", { name: "Revoke" })
    ).at(-1)!;
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("invite_link_revoked")
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRET");
  });

  it("does not track a failed copy", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    m.listInvitations.mockResolvedValue([INVITE]);
    setup();
    await click("Copy invite link");
    await screen.findByText(/failed to copy link/i);
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks member_removed after success and not on failure", async () => {
    setup();
    await click("Remove ed@example.test");
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove" })
    );
    await waitFor(() => expect(track).toHaveBeenCalledWith("member_removed"));
    expect(JSON.stringify(track.mock.calls)).not.toContain("ed@example.test");
  });

  it("does not track member_removed on failure", async () => {
    m.removeMember.mockRejectedValue(new Error("x"));
    setup();
    await click("Remove ed@example.test");
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove" })
    );
    await screen.findByText(/failed to remove member/i);
    expect(track).not.toHaveBeenCalled();
  });
});

describe("ShareTripDialog analytics — public link", () => {
  it("tracks share_link_enabled", async () => {
    setup();
    await click(/enable public link/i);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("share_link_enabled")
    );
  });

  it("does not track share_link_enabled on failure", async () => {
    m.createShare.mockRejectedValue(new Error("x"));
    setup();
    await click(/enable public link/i);
    await screen.findByText(/failed to enable sharing/i);
    expect(track).not.toHaveBeenCalled();
  });

  it("tracks share_link_copied and share_link_disabled", async () => {
    m.getShare.mockResolvedValue(SHARE);
    setup();
    await click("Copy public link");
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("share_link_copied")
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Disable" })
    );
    const confirm = (
      await screen.findAllByRole("button", { name: "Disable" })
    ).at(-1)!;
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith("share_link_disabled")
    );
    expect(JSON.stringify(track.mock.calls)).not.toContain("SECRET");
  });
});
