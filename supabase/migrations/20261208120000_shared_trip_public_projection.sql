-- S2: public share link gets its own allowlist projection.
--
-- The previous get_shared_trip_data reused the private itinerary shape and leaked
-- booking data (confirmation codes, booker names, party, prices, dates, status).
-- This version selects an explicit allowlist only. The owner's visibility choices
-- are four constants at the top of the function (flip + redeploy = one-line change):
--   c_notes           location notes
--   c_user_images     user-uploaded photo + crop
--   c_booking_status  requires_booking + booking status      (default: hidden)
--   c_booking_when    booking time + booking dates           (default: hidden)
-- The API layer (shared_projection.py / Public* models) is a second allowlist and
-- has no booking fields at all, so flipping a booking constant needs a model change too.
--
-- Nothing else about bookings is ever selected: no codes, bookers, party, prices,
-- notes, URLs or ids. Token validation (is_active, expires_at) is unchanged.
-- Grants: backend (service_role) only; the anon key must not reach this function.

CREATE OR REPLACE FUNCTION public.get_shared_trip_data(p_share_token text)
RETURNS json
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  c_notes          CONSTANT boolean := true;
  c_user_images    CONSTANT boolean := true;
  c_booking_status CONSTANT boolean := false;
  c_booking_when   CONSTANT boolean := false;

  v_trip_id uuid;
  v_trip json;
  v_locations json;
  v_itinerary_rows json;
BEGIN
  SELECT ts.trip_id INTO v_trip_id
  FROM trip_shares ts
  WHERE ts.share_token = p_share_token
    AND ts.is_active = true
    AND (ts.expires_at IS NULL OR ts.expires_at > now());
  IF v_trip_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT json_build_object('trip_name', t.trip_name, 'start_date', t.start_date, 'end_date', t.end_date)
    INTO v_trip
  FROM trips t
  WHERE t.trip_id = v_trip_id;

  -- Locations list (allowlist). Booking columns are scalar subqueries inside CASE,
  -- so they are only evaluated when the owner enables the matching constant.
  SELECT COALESCE(json_agg(row_to_json(loc_q)), '[]'::json) INTO v_locations FROM (
    SELECT l.location_id AS id, l.name, l.city, l.address, l.google_link, l.category,
           CASE WHEN c_notes THEN l.note END AS note,
           l.working_hours, l.useful_link, l.latitude, l.longitude,
           pp.photo_url AS image_url,
           CASE WHEN c_user_images THEN l.user_image_url END AS user_image_url,
           CASE WHEN c_user_images THEN l.user_image_crop END AS user_image_crop,
           pp.attribution_name, pp.attribution_uri,
           CASE WHEN c_booking_status THEN l.requires_booking END AS requires_booking,
           CASE WHEN c_booking_status THEN
             (SELECT lb.status FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_status,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_time FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_time,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_date_start FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_date_start,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_date_end FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_date_end
    FROM locations l
    LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
    WHERE l.trip_id = v_trip_id
    ORDER BY l.created_at
  ) loc_q;

  -- Itinerary rows (allowlist; same prefixed column names the API builder reads).
  SELECT COALESCE(json_agg(row_to_json(itin_q)), '[]'::json) INTO v_itinerary_rows FROM (
    SELECT d.day_id, d.date AS day_date, d.sort_order AS day_sort_order,
           d.created_at AS day_created_at, d.active_option_id AS day_active_option_id,
           o.option_id, o.option_index,
           o.starting_city AS option_starting_city, o.ending_city AS option_ending_city,
           o.created_at AS option_created_at,
           ol.id AS ol_id, ol.location_id, ol.sort_order AS ol_sort_order, ol.time_period,
           l.name AS loc_name, l.city AS loc_city, l.address AS loc_address,
           l.google_link AS loc_google_link, l.category AS loc_category,
           CASE WHEN c_notes THEN l.note END AS loc_note,
           l.working_hours AS loc_working_hours,
           l.useful_link AS loc_useful_link,
           l.latitude AS loc_latitude, l.longitude AS loc_longitude,
           pp.photo_url AS loc_photo_url,
           CASE WHEN c_user_images THEN l.user_image_url END AS loc_user_image_url,
           CASE WHEN c_user_images THEN l.user_image_crop END AS loc_user_image_crop,
           pp.attribution_name AS loc_attribution_name,
           pp.attribution_uri AS loc_attribution_uri,
           CASE WHEN c_booking_status THEN l.requires_booking END AS loc_requires_booking,
           CASE WHEN c_booking_status THEN
             (SELECT lb.status FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_status,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_time FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_time,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_date_start FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_date_start,
           CASE WHEN c_booking_when THEN
             (SELECT lb.booking_date_end FROM location_bookings lb WHERE lb.location_id = l.location_id)
           END AS booking_date_end
    FROM trip_days d
    LEFT JOIN day_options o ON o.day_id = d.day_id
    LEFT JOIN option_locations ol ON ol.option_id = o.option_id
    LEFT JOIN locations l ON l.trip_id = d.trip_id AND l.location_id = ol.location_id
    LEFT JOIN place_photos pp ON pp.google_place_id = l.google_place_id
    WHERE d.trip_id = v_trip_id
    ORDER BY d.sort_order, o.option_index NULLS LAST, ol.sort_order NULLS LAST
  ) itin_q;

  RETURN json_build_object('trip', v_trip, 'locations', v_locations, 'itinerary_rows', v_itinerary_rows);
END;
$$;

ALTER FUNCTION public.get_shared_trip_data(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_shared_trip_data(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_shared_trip_data(text) TO service_role;
