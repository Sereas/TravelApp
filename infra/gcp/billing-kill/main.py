"""Hard spending cap for the Google Cloud project behind the Maps keys.

A Cloud Billing budget publishes its status to the `billing-kill` Pub/Sub
topic several times a day. When the month's actual cost reaches the budget
amount, this function unlinks the billing account from the project, which
stops every paid Google API (Places and Routes then return 403 and the app's
Google features turn off).

Re-enable after investigating:
    gcloud billing projects link travelapp-488520 --billing-account=<ACCOUNT_ID>

Google's cost data lags by hours, so spending can overshoot the budget a
little before this fires. The per-API daily quotas are the immediate limit;
this is the backstop. Deploy: see README.md next to this file.
"""

import base64
import json
import os

import functions_framework
import google.auth
from google.auth.transport.requests import AuthorizedSession

PROJECT_ID = os.environ["TARGET_PROJECT_ID"]
_BILLING_INFO_URL = f"https://cloudbilling.googleapis.com/v1/projects/{PROJECT_ID}/billingInfo"


def should_stop(notification: dict) -> bool:
    """True when the month's actual cost has reached the budget amount."""
    try:
        cost = float(notification["costAmount"])
        budget = float(notification["budgetAmount"])
    except (KeyError, TypeError, ValueError):
        return False
    return budget > 0 and cost >= budget


def _session() -> AuthorizedSession:
    credentials, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-billing"])
    return AuthorizedSession(credentials)


@functions_framework.cloud_event
def stop_billing(cloud_event) -> None:
    data = cloud_event.data["message"]["data"]
    notification = json.loads(base64.b64decode(data).decode("utf-8"))
    cost = notification.get("costAmount")
    budget = notification.get("budgetAmount")

    if not should_stop(notification):
        print(json.dumps({"event": "budget_ok", "cost": cost, "budget": budget}))
        return

    # Unlinking is idempotent, and needs only roles/billing.projectManager on
    # the project (reading billingInfo would need billing-account access too).
    resp = _session().put(_BILLING_INFO_URL, json={"billingAccountName": ""}, timeout=30)
    if not resp.ok:
        print(
            json.dumps(
                {
                    "event": "billing_disable_failed",
                    "status": resp.status_code,
                    "body": resp.text[:500],
                }
            )
        )
    resp.raise_for_status()
    print(
        json.dumps(
            {"event": "billing_disabled", "project": PROJECT_ID, "cost": cost, "budget": budget}
        )
    )
