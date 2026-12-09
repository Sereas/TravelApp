# Google Cloud spending cap

Project `travelapp-488520` (owns the Places and Routes keys). Three layers keep
the Google bill at $0 and stop it at $5 at worst:

1. **App caps** (Render env `GOOGLE_GLOBAL_DAILY_CAP_*`): the backend refuses
   with 429 before calling Google.
2. **Google per-day quotas** (Cloud Quotas, set below the monthly free usage):
   Google refuses with 429 immediately.
3. **Kill switch** (this function): the budget "TravelApp hard cap 5" ($5/month,
   emails at 50/90/100 %) publishes to Pub/Sub topic `billing-kill`; when the
   month's cost reaches $5 the function unlinks billing from the project, which
   stops every paid API. Cost data lags by hours, so this is a backstop.

| Google quota (per day) | Value | Monthly free usage it protects |
|---|---|---|
| `AutocompletePlacesRequestPerDayPerProject` | 300 | Autocomplete 10,000 |
| `GetPlaceRequestPerDayPerProject` | 150 | Place Details Pro 5,000; app splits it as list import 120 + resolve 15 + preview 10, so the autocomplete-session lookups (possibly billed as Enterprise, 1,000 free) stay under 1,000/month |
| `SearchTextRequestPerDayPerProject` | 200 | Text Search IDs only: unlimited |
| `SearchNearbyRequestPerDayPerProject` | 50 | Nearby Search Pro 5,000 |
| `GetPhotoMediaRequestPerDayPerProject` | 60 | Place Photos 1,000 free, then $7/1,000: a fully maxed month is ~1,860 photos ≈ $6, so the $5 kill switch could fire late in such a month |
| `routes` `ComputeRoutesRequestsPerDay` | 300 | Compute Routes Essentials 10,000 |

## Deploy

```bash
P=travelapp-488520; SA=billing-killer@$P.iam.gserviceaccount.com
gcloud functions deploy billing-kill --gen2 --project $P --region us-central1 \
  --runtime python312 --source infra/gcp/billing-kill --entry-point stop_billing \
  --trigger-topic billing-kill --service-account $SA --trigger-service-account $SA \
  --set-env-vars TARGET_PROJECT_ID=$P --max-instances 1 --memory 256Mi \
  --no-allow-unauthenticated --retry
```

`billing-killer` holds `roles/billing.projectManager` and `roles/eventarc.eventReceiver`
on the project, and `roles/run.invoker` on the `billing-kill` service only. Only the
Billing service and project owners/editors can publish to the topic; check that no
`allUsers`/`allAuthenticatedUsers` binding exists:
`gcloud pubsub topics get-iam-policy billing-kill --project $P`.

## Test (really disables billing: Places and Routes stop until you re-link)

```bash
gcloud pubsub topics publish billing-kill --project $P \
  --message='{"costAmount":5.01,"budgetAmount":5.0}'
gcloud billing projects describe $P --format="value(billingEnabled)"   # False
```

## Re-enable after it fired

Find out what spent the money first (Billing → Reports, group by SKU), then:

```bash
gcloud billing projects link travelapp-488520 --billing-account=<ACCOUNT_ID>
# then confirm the kill switch survived the billing gap:
gcloud functions describe billing-kill --project travelapp-488520 --region us-central1 --format='value(state)'  # ACTIVE
```
