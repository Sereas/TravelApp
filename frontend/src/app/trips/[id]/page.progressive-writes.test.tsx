/// <reference types="vitest/globals" />
/**
 * Writes that happen while places are still loading (the Itinerary tab is
 * usable by then), and refresh failures. TripView is a probe.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import TripDetailPage from "./page";

vi.mock("@/features/trip-view", () => ({
  TripView: function Probe(props: {
    placesLoading?: boolean;
    placesError?: { message: string } | null;
    locations: Array<{ id: string; requires_booking: string | null }>;
    itineraryState: {
      itinerary: {
        days: Array<{
          options: Array<{
            locations: Array<{ location: { requires_booking: string | null } }>;
          }>;
        }>;
      } | null;
    };
    itineraryMutations: {
      handleLocationBookingToggle: (id: string, s: string) => Promise<void>;
    };
    onRefreshData?: () => void;
  }) {
    const [result, setResult] = useState("idle");
    const summary =
      props.itineraryState.itinerary?.days[0]?.options[0]?.locations[0]
        ?.location;
    return (
      <div>
        <span data-testid="loading">{String(!!props.placesLoading)}</span>
        <span data-testid="error">{props.placesError?.message ?? "none"}</span>
        <span data-testid="summary">{summary?.requires_booking ?? "none"}</span>
        <span data-testid="grid">
          {props.locations.map((l) => l.requires_booking ?? "null").join(",")}
        </span>
        <span data-testid="result">{result}</span>
        <button
          onClick={() =>
            props.itineraryMutations
              .handleLocationBookingToggle("loc-1", "no")
              .then(
                () => setResult("resolved"),
                (e: Error) => setResult(`rejected:${e.message}`)
              )
          }
        >
          to no
        </button>
        <button
          onClick={() =>
            props.itineraryMutations
              .handleLocationBookingToggle("loc-1", "yes")
              .then(
                () => setResult("resolved"),
                (e: Error) => setResult(`rejected:${e.message}`)
              )
          }
        >
          to yes
        </button>
        <button onClick={() => props.onRefreshData?.()}>refresh</button>
      </div>
    );
  },
}));
vi.mock("@/features/trip-view/usePinHighlight", () => ({
  usePinHighlight: () => ({
    highlightedLocationId: null,
    handlePinClick: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ id: "trip-1" }),
}));

const m = {
  getTrip: vi.fn(),
  list: vi.fn(),
  listMembers: vi.fn(),
  getItinerary: vi.fn(),
  upsert: vi.fn(),
  del: vi.fn(),
};
vi.mock("@/lib/api", () => ({
  api: {
    members: { listMembers: (...a: unknown[]) => m.listMembers(...a) },
    trips: { get: (...a: unknown[]) => m.getTrip(...a) },
    locations: { list: (...a: unknown[]) => m.list(...a) },
    itinerary: { get: (...a: unknown[]) => m.getItinerary(...a) },
    bookings: {
      upsert: (...a: unknown[]) => m.upsert(...a),
      delete: (...a: unknown[]) => m.del(...a),
    },
  },
  ApiError: class ApiError extends Error {},
}));

const trip = { id: "trip-1", name: "Paris", role: "owner" };
const loc = (requires_booking: string | null) => ({
  id: "loc-1",
  name: "Eiffel Tower",
  requires_booking,
});
const tree = (requires_booking: string) => ({
  days: [
    {
      id: "d1",
      sort_order: 0,
      options: [
        {
          id: "o1",
          option_index: 1,
          locations: [
            {
              id: "ol1",
              location_id: "loc-1",
              sort_order: 0,
              location: { id: "loc-1", name: "Eiffel Tower", requires_booking },
            },
          ],
          routes: [],
        },
      ],
    },
  ],
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getTrip.mockResolvedValue(trip);
  m.listMembers.mockResolvedValue([]);
  m.getItinerary.mockResolvedValue(tree("yes_done"));
});

describe("writes while places are loading", () => {
  it("a failed toggle restores the real previous status from the itinerary", async () => {
    const locs = deferred<unknown[]>();
    m.list.mockReturnValue(locs.promise);
    m.del.mockRejectedValue(new Error("boom"));
    render(<TripDetailPage />);
    await waitFor(() =>
      expect(screen.getByTestId("summary")).toHaveTextContent("yes_done")
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("true");

    await userEvent.click(screen.getByText("to no"));

    await waitFor(() =>
      expect(screen.getByTestId("result")).toHaveTextContent("rejected:boom")
    );
    expect(screen.getByTestId("summary")).toHaveTextContent("yes_done");
  });

  it("a successful toggle during loading survives the late (stale) locations response", async () => {
    const stale = deferred<unknown[]>();
    m.list.mockReturnValueOnce(stale.promise).mockResolvedValue([loc("no")]); // fresh refetch after the write
    m.del.mockResolvedValue(undefined);
    render(<TripDetailPage />);
    await waitFor(() =>
      expect(screen.getByTestId("summary")).toHaveTextContent("yes_done")
    );

    await userEvent.click(screen.getByText("to no"));
    await waitFor(() =>
      expect(screen.getByTestId("result")).toHaveTextContent("resolved")
    );

    // The GET that started before the write lands with the OLD status.
    await act(async () => stale.resolve([loc("yes_done")]));

    await waitFor(() => expect(m.list).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId("grid")).toHaveTextContent("no")
    );
    expect(screen.getByTestId("grid")).not.toHaveTextContent("yes_done");
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });

  it("does not refetch locations when nothing was written during loading", async () => {
    m.list.mockResolvedValue([loc("yes_done")]);
    render(<TripDetailPage />);
    await waitFor(() =>
      expect(screen.getByTestId("grid")).toHaveTextContent("yes_done")
    );
    expect(m.list).toHaveBeenCalledTimes(1);
  });
});

describe("silent refresh failure", () => {
  it("turns a stuck loading state into the error state", async () => {
    const first = deferred<unknown[]>();
    m.list
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("refresh down"));
    render(<TripDetailPage />);
    await screen.findByTestId("loading");

    await userEvent.click(screen.getByText("refresh"));

    await waitFor(() =>
      expect(screen.getByTestId("error")).toHaveTextContent("refresh down")
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
  });

  it("keeps the places and shows a notice when status is already ready", async () => {
    m.list
      .mockResolvedValueOnce([loc("yes")])
      .mockRejectedValueOnce(new Error("refresh down"));
    render(<TripDetailPage />);
    await waitFor(() =>
      expect(screen.getByTestId("grid")).toHaveTextContent("yes")
    );
    await userEvent.click(screen.getByText("refresh"));
    expect(await screen.findByRole("alert")).toHaveTextContent("refresh down");
    expect(screen.getByTestId("error")).toHaveTextContent("none");
    expect(screen.getByTestId("grid")).toHaveTextContent("yes");
  });
});
