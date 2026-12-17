// POST /api/coo-club-join
// Shopify webhook handler for a member joining (first sign-in / account creation).
// Mints the per-member code, adds the CooClub tag, writes the account metafields,
// stamps the Klaviyo profile, records consent only if the box was ticked.
//
// TRIGGER (open item, Section B): point the webhook at the account-creation event,
// NOT a plain customers/create — that also fires for guest checkout. The
// idempotency + optional state guard below are a safety net, not a substitute.

import { verifyShopifyHmac } from "../lib/verify.js";
import {
  addCustomerTag,
  getCooClubMeta,
  getCustomerState,
  mintMemberCode,
  setCodeMetafields,
  shopifyConfigFromEnv,
} from "../lib/shopify.js";
import { codeSettingsFromEnv, codeWindow, generateCode } from "../lib/codes.js";
import { klaviyoConfigFromEnv, subscribeToList, trackIssued, upsertProfile } from "../lib/klaviyo.js";

export const config = { runtime: "edge" };

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const env = process.env as Record<string, string | undefined>;
  const TAG = env.COOCLUB_TAG ?? "CooClub";

  const raw = new Uint8Array(await req.arrayBuffer());
  const ok = await verifyShopifyHmac(raw, req.headers.get("X-Shopify-Hmac-Sha256"), env.SHOPIFY_WEBHOOK_SECRET ?? "");
  if (!ok) return new Response("Invalid HMAC", { status: 401 });

  let payload: { id: number | string; email?: string; email_marketing_consent?: { state?: string } | null };
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  const customerId = String(payload.id);
  const email = payload.email;
  if (!email) return new Response("No email; skipped", { status: 200 });

  // The webhook snapshot can lag the ticked box, so treat it only as a fallback.
  const payloadConsent = payload.email_marketing_consent?.state === "subscribed";

  try {
    const shopify = shopifyConfigFromEnv(env);
    const settings = codeSettingsFromEnv(env);
    const klaviyo = klaviyoConfigFromEnv(env);

    // Idempotency: one code per member even if the event is redelivered.
    const existing = await getCooClubMeta(shopify, customerId);
    if (existing.code) return new Response("Already a member; skipped", { status: 200 });

    // Source of truth for consent: the customer's current marketing state in
    // Shopify. Fall back to the webhook payload if the query is unavailable.
    const consent = existing.marketingState === "SUBSCRIBED" || payloadConsent;

    // Optional guest guard: skip a customer with no account (classic state).
    if ((env.COOCLUB_GUARD_STATE ?? "false") === "true") {
      const state = await getCustomerState(shopify, customerId);
      if (state === "DISABLED") return new Response("Guest/no-account; skipped", { status: 200 });
    }

    const { startsAt, endsAt, expiresDate } = codeWindow(settings.expiryDays);
    const code = generateCode();

    // 1) Mint the member's discount.
    const discountNodeId = await mintMemberCode(shopify, {
      code,
      customerId,
      collectionId: settings.collectionId,
      percentage: settings.percentage,
      startsAt,
      endsAt,
      combinesWith: settings.combinesWith,
    });

    // 2) Tag (independent of consent, so unsubscribe can't strip it).
    await addCustomerTag(shopify, customerId, TAG);

    // 3) Metafields = account display + the store the order handler reads.
    await setCodeMetafields(shopify, customerId, { code, discountNodeId, expiresDate, status: "active" });

    // 4) Klaviyo: profile (always) + Coo Club Members list (always) +
    //    News and Offers list (only if checkbox was ticked).
    await upsertProfile(klaviyo, email, {
      coo_club_member: true,
      coo_club_code: code,
      coo_club_code_expires: expiresDate,
    });
    if (klaviyo.listId) {
      await subscribeToList(klaviyo, email, klaviyo.listId, "Coo Club sign-in");
    }
    if (consent && klaviyo.offersListId) {
      await subscribeToList(klaviyo, email, klaviyo.offersListId, "Coo Club sign-in (opted in)");
    }
    await trackIssued(klaviyo, email, code, expiresDate);

    return new Response(JSON.stringify({ ok: true, code, consent }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    console.error("coo-club-join error", err);
    // 500 => Shopify retries; the idempotency guard prevents a duplicate code.
    return new Response(`Error: ${err instanceof Error ? err.message : String(err)}`, { status: 500 });
  }
}
