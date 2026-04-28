import { request } from "./transport";
import type { BookingResponse, UpsertBookingBody } from "./types";

export const getBooking = (tripId: string, locationId: string) =>
  request<BookingResponse>(
    `/api/v1/trips/${tripId}/locations/${locationId}/booking`
  );

export const upsertBooking = (
  tripId: string,
  locationId: string,
  body: UpsertBookingBody
) =>
  request<BookingResponse>(
    `/api/v1/trips/${tripId}/locations/${locationId}/booking`,
    { method: "PUT", body: JSON.stringify(body) }
  );

export const deleteBooking = (tripId: string, locationId: string) =>
  request<void>(`/api/v1/trips/${tripId}/locations/${locationId}/booking`, {
    method: "DELETE",
  });
