// POST /api/coo-club-order
// Shopify "Order created" webhook. Enforces the first-order rule (Section E):
// the member's code is valid only on their first order after joining, and
// expires if that first order is placed without it.
//
// Subscribe this function to orders/create.

import { verifyShopifyHmac } from "../lib/verify.js";
import { deactivateCode, getCooClubMeta, setCodeStatus, shopifyConfigFromEnv } from "../lib/shopify.js";

export const config = { runtime: "edge" };

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const env = process.env as Record<string, string | undefined>;

  const raw = new Uint8Array(await req.arrayBuffer());
  const ok = await verifyShopifyHmac(raw, req.headers.get("X-Shopify-Hmac-Sha256"), env.SHOPIFY_WEBHOOK_SECRET ?? "");
  if (!ok) return new Response("Invalid HMAC", { status: 401 });

  let order: {
    id: number | string;
    name?: string;
    customer?: { id: number | string } | null;
    discount_codes?: { code: string }[];
  };
  try {
    order = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }

  const customerId = order.customer?.id ? String(order.customer.id) : null;
  if (!customerId) return new Response("Guest order; skipped", { status: 200 });

  try {
    const shopify = shopifyConfigFromEnv(env);
    const meta = await getCooClubMeta(shopify, customerId);

    // Only act on a member whose code is still active => this is the first order
    // after joining. Once resolved (used/voided), later orders are ignored.
    if (!meta.code || meta.status !== "active" || !meta.discountNodeId) {
      return new Response("No active member code; skipped", { status: 200 });
    }

    const usedCodes = (order.discount_codes ?? []).map((d) => d.code.toUpperCase());
    const usedTheirCode = usedCodes.includes(meta.code.toUpperCase());

    if (usedTheirCode) {
      // Redeemed on the first order: mark used for the account display.
      await setCodeStatus(shopify, customerId, "used");
      return new Response(JSON.stringify({ ok: true, action: "used", code: meta.code }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    // First order placed WITHOUT the code => void it.
    await deactivateCode(shopify, meta.discountNodeId);
    await setCodeStatus(shopify, customerId, "voided");
    return new Response(JSON.stringify({ ok: true, action: "voided", code: meta.code }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    console.error("coo-club-order error", err);
    return new Response(`Error: ${err instanceof Error ? err.message : String(err)}`, { status: 500 });
  }
}
