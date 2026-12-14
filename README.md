# Coo Club backbone (Vercel Edge + Shopify + Klaviyo)

The service behind the Coo Club membership. On a member joining it mints their
per-member discount code, adds the `CooClub` tag, writes the account metafields,
and stamps the Klaviyo profile — then enforces the first-order rule on their next
order. Maps to Sections B, C, E and G of the build runbook.

Two endpoints, both Vercel Edge functions:

| Route | Shopify webhook | Does |
| --- | --- | --- |
| `POST /api/coo-club-join` | account-creation event | mint code · add `CooClub` tag · set metafields · upsert Klaviyo profile · record consent only if box ticked · fire *Coo Club Code Issued* |
| `POST /api/coo-club-order` | `orders/create` | first order used the code → mark used; first order **without** it → deactivate the code (first-order rule) |

No database: the Shopify customer **metafields** (`coo_club.*`) are the operational
store, and issued/used tracking lives in the Shopify Discounts list + the Klaviyo
*Coo Club Code Issued* metric (Section G).

## Layout

```
api/   coo-club-join.ts   coo-club-order.ts     # Edge handlers
lib/   shopify.ts klaviyo.ts verify.ts codes.ts # shared, Web-standard APIs
```

## Shopify app (Dev Dashboard)

New apps are created in the Shopify **Dev Dashboard** (admin-created custom apps
were deprecated Jan 2026). A Dev Dashboard app has no static Admin token — it uses
the **client credentials grant**, so this service exchanges a client id/secret for
a short-lived (24h) token itself.

1. Dev Dashboard → create an app.
2. On the app **version**, add Admin API scopes: `read_customers`, `write_customers`,
   `read_discounts`, `write_discounts` → release.
3. Install the app on your store.
4. App → **Settings** → copy **Client ID** → `SHOPIFY_CLIENT_ID` and **Client secret**
   → `SHOPIFY_CLIENT_SECRET`.
5. `SHOPIFY_WEBHOOK_SECRET` = the same **Client secret** (used to verify webhook HMAC).

(Legacy path: an existing admin-created custom app still works — set
`SHOPIFY_ADMIN_TOKEN` instead and skip the client id/secret.)

## Webhooks

Create two webhooks (Admin API, or Settings → Notifications → Webhooks), both
JSON, pointing at your deployed URLs:

- **Join** → `https://<app>.vercel.app/api/coo-club-join`
  Subscribe to the **account-creation** event, not a plain `customers/create` —
  that also fires for guest checkout. Confirming the exact topic for new customer
  accounts is the one open item (Section B). As an interim you can use
  `customers/create` with `COOCLUB_GUARD_STATE=true`; the handler is idempotent
  so a redelivery never double-issues.
- **Order** → `https://<app>.vercel.app/api/coo-club-order`
  Subscribe to `orders/create`.

If you create webhooks from the Admin **Notifications** page, use the signing
secret shown there as `SHOPIFY_WEBHOOK_SECRET` instead of the app secret.

## Klaviyo

- `KLAVIYO_API_KEY` — a private API key with profile + list + event scopes.
- `KLAVIYO_LIST_ID` — the Coo Club Members / newsletter list; consent is recorded
  against it, only when the sign-in box was ticked. The code goes on the profile
  as `coo_club_code` for the welcome email and the flow gate (Section D).

## Deploy

```bash
npm install
npx vercel link            # link to your Vercel project
# set each var from .env.example:
npx vercel env add SHOPIFY_SHOP
# ...repeat for every key in .env.example...
npm run deploy             # vercel --prod
```

`npm run typecheck` validates the TypeScript without deploying.

## Behaviour notes

- **Consent (Section C):** the join payload's `email_marketing_consent.state ===
  "subscribed"` is the ticked box. Only then is `subscribeConsent` called. The code
  never unsubscribes anyone, so an earlier unsubscribe is preserved.
- **First-order rule (Section E):** the order handler acts only while the member's
  metafield `status` is `active`, so exactly the first order after joining resolves
  the code (to `used` or `voided`); later orders are ignored.
- **Stacking:** `COOCLUB_COMBINE_PRODUCT=true` lets the code combine with the Build
  Your Own Kit product discount. Never combines with shipping.
- **Idempotency:** a member with a `coo_club.code` metafield is skipped, so a
  redelivered join event won't mint a second code.
# House-of-COO
