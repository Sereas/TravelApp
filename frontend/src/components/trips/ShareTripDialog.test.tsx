/// <reference types="vitest/globals" />
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SHARE_VISIBILITY_SUMMARY } from "@/lib/share-visibility";

const mockListMembers = vi.fn();
const mockListInvitations = vi.fn();
const mockGetShare = vi.fn();
const mockCreateShare = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    members: {
      listMembers: (...a: unknown[]) => mockListMembers(...a),
      listInvitations: (...a: unknown[]) => mockListInvitations(...a),
    },
    sharing: {
      getShare: (...a: unknown[]) => mockGetShare(...a),
      createShare: (...a: unknown[]) => mockCreateShare(...a),
      revokeShare: vi.fn(),
    },
  },
}));

import { ShareTripDialog } from "./ShareTripDialog";

const SHARE = {
  share_token: "tok",
  share_url: "https://example.test/shared/tok",
  created_at: "2026-01-01T00:00:00Z",
  expires_at: null,
};

function setup() {
  return render(
    <ShareTripDialog
      tripId="t1"
      open
      onOpenChange={() => {}}
      userRole="owner"
    />
  );
}

describe("ShareTripDialog public view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListMembers.mockResolvedValue([]);
    mockListInvitations.mockResolvedValue([]);
  });

  it("shows the visibility summary before sharing is enabled, with no preview link", async () => {
    mockGetShare.mockResolvedValue(null);
    setup();
    expect(await screen.findByText(SHARE_VISIBILITY_SUMMARY)).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /see what recipients see/i })
    ).toBeNull();
  });

  it("shows the summary and a safe new-tab preview link once enabled", async () => {
    mockGetShare.mockResolvedValue(null);
    mockCreateShare.mockResolvedValue(SHARE);
    setup();
    await userEvent.click(
      await screen.findByRole("button", { name: /enable public link/i })
    );
    const link = await screen.findByRole("link", {
      name: /see what recipients see/i,
    });
    expect(link).toHaveAttribute("href", SHARE.share_url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText(SHARE_VISIBILITY_SUMMARY)).toBeVisible();
  });

  it("keeps the share URL, its container and the preview anchor out of autocapture and replay", async () => {
    mockGetShare.mockResolvedValue(SHARE);
    setup();
    const anchor = await screen.findByRole("link", {
      name: /see what recipients see/i,
    });
    expect(anchor).toHaveClass("ph-no-capture", "ph-mask");
    const urlText = screen.getByText(SHARE.share_url);
    expect(urlText).toHaveClass("ph-no-capture", "ph-mask");
  });

  it("keeps the invite URL out of autocapture and replay", async () => {
    mockGetShare.mockResolvedValue(null);
    mockListInvitations.mockResolvedValue([
      {
        id: "i1",
        invite_url: "https://example.test/invite/SECRET",
        expires_at: "2099-01-01T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
        revoked_at: null,
        is_active: true,
      },
    ]);
    setup();
    const el = await screen.findByText("https://example.test/invite/SECRET");
    expect(el).toHaveClass("ph-no-capture", "ph-mask");
  });

  it("shows the preview link and summary when a share already exists", async () => {
    mockGetShare.mockResolvedValue(SHARE);
    setup();
    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: /see what recipients see/i })
      ).toHaveAttribute("href", SHARE.share_url)
    );
    expect(screen.getByText(SHARE_VISIBILITY_SUMMARY)).toBeVisible();
  });
});

describe("ShareTripDialog member emails", () => {
  it("masks member emails in session replay", async () => {
    vi.clearAllMocks();
    mockGetShare.mockResolvedValue(null);
    mockListInvitations.mockResolvedValue([]);
    mockListMembers.mockResolvedValue([
      {
        id: "m1",
        user_id: "u1",
        email: "ed@example.test",
        role: "editor",
        joined_at: "2026-01-01T00:00:00Z",
      },
    ]);
    setup();
    expect(await screen.findByText("ed@example.test")).toHaveClass("ph-mask");
  });
});

describe("ShareTripDialog remove-member control", () => {
  it("is excluded from autocapture because its aria-label carries the email", async () => {
    vi.clearAllMocks();
    mockGetShare.mockResolvedValue(null);
    mockListInvitations.mockResolvedValue([]);
    mockListMembers.mockResolvedValue([
      {
        id: "m1",
        user_id: "u1",
        email: "ed@example.test",
        role: "editor",
        joined_at: "2026-01-01T00:00:00Z",
      },
    ]);
    render(
      <ShareTripDialog
        tripId="t1"
        open
        onOpenChange={() => {}}
        userRole="owner"
      />
    );
    expect(
      await screen.findByRole("button", { name: "Remove ed@example.test" })
    ).toHaveClass("ph-no-capture");
  });
});

describe("ShareTripDialog remove-member confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetShare.mockResolvedValue(null);
    mockListInvitations.mockResolvedValue([]);
    mockListMembers.mockResolvedValue([
      {
        id: "m1",
        user_id: "u1",
        email: "ed@example.test",
        role: "editor",
        joined_at: "2026-01-01T00:00:00Z",
      },
    ]);
  });

  it("warns that removing a member also turns off the current invite link", async () => {
    setup();
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove ed@example.test" })
    );
    expect(
      await screen.findByText(
        /Removing a member also turns off the current invite link\. Create a new one to invite others\./
      )
    ).toBeVisible();
    expect(screen.getByText(/ed@example\.test will lose access/)).toBeVisible();
  });
});
