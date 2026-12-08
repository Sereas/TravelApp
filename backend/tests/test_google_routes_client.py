"""GoogleRoutesClient: request shape (H3 — transit estimates are 'departure now')."""

from unittest.mock import MagicMock

from backend.app.clients.google_routes import GoogleRoutesClient


def _client_with_response(payload: dict) -> tuple[GoogleRoutesClient, MagicMock]:
    client = GoogleRoutesClient("test-key")
    http = MagicMock()
    http.post.return_value.json.return_value = payload
    http.post.return_value.raise_for_status.return_value = None
    client._http = http
    return client, http


def test_transit_request_sends_no_departure_time():
    client, http = _client_with_response(
        {"routes": [{"duration": "600s", "distanceMeters": 1200, "polyline": {}}]}
    )
    leg = client.compute_leg(48.0, 2.0, 48.1, 2.1, "transit")

    body = http.post.call_args.kwargs["json"]
    assert body["travelMode"] == "TRANSIT"
    assert "departureTime" not in body and "arrivalTime" not in body
    assert leg.duration_seconds == 600
