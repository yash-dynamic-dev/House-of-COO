// Klaviyo client: profile upsert, consent subscribe, and the "issued" event.
// Consent is only ever SET when the member ticked the box (Section C). This
// module never unsubscribes anyone, so an earlier unsubscribe is preserved.

export interface KlaviyoConfig {
  apiKey: string; // private key, pk_...
  revision: string; // API revision date, e.g. "2025-07-15"
  listId?: string; // Coo Club Members / newsletter list for consent
}

export function klaviyoConfigFromEnv(env: Record<string, string | undefined>): KlaviyoConfig {
  const apiKey = env.KLAVIYO_API_KEY;
  if (!apiKey) throw new Error("KLAVIYO_API_KEY must be set");
  return { apiKey, revision: env.KLAVIYO_REVISION ?? "2025-07-15", listId: env.KLAVIYO_LIST_ID };
}

function headers(cfg: KlaviyoConfig): HeadersInit {
  return {
    Authorization: `Klaviyo-API-Key ${cfg.apiKey}`,
    revision: cfg.revision,
    accept: "application/vnd.api+json",
    "content-type": "application/vnd.api+json",
  };
}

function kFetch(cfg: KlaviyoConfig, path: string, init: RequestInit): Promise<Response> {
  return fetch(`https://a.klaviyo.com${path}`, { ...init, headers: headers(cfg) });
}

// Create-or-update a profile, returning its Klaviyo id.
export async function upsertProfile(
  cfg: KlaviyoConfig,
  email: string,
  properties: Record<string, unknown>,
): Promise<string> {
  const body = JSON.stringify({ data: { type: "profile", attributes: { email, properties } } });
  let res = await kFetch(cfg, "/api/profiles/", { method: "POST", body });

  if (res.status === 201) return (await res.json()).data.id as string;

  if (res.status === 409) {
    const json = await res.json();
    const id = json?.errors?.[0]?.meta?.duplicate_profile_id as string | undefined;
    if (!id) throw new Error(`Klaviyo upsert 409 without duplicate id: ${JSON.stringify(json)}`);
    const patch = JSON.stringify({ data: { type: "profile", id, attributes: { email, properties } } });
    res = await kFetch(cfg, `/api/profiles/${id}/`, { method: "PATCH", body: patch });
    if (!res.ok) throw new Error(`Klaviyo PATCH ${res.status}: ${await res.text()}`);
    return id;
  }
  throw new Error(`Klaviyo upsert ${res.status}: ${await res.text()}`);
}

// Record marketing consent on the list; Klaviyo stamps its own timestamp and the
// custom_source gives the source (Section C). Call ONLY when the box was ticked.
export async function subscribeConsent(cfg: KlaviyoConfig, email: string, source = "Coo Club sign-in"): Promise<void> {
  if (!cfg.listId) throw new Error("KLAVIYO_LIST_ID must be set to record consent");
  const body = JSON.stringify({
    data: {
      type: "profile-subscription-bulk-create-job",
      attributes: {
        custom_source: source,
        profiles: {
          data: [
            {
              type: "profile",
              attributes: { email, subscriptions: { email: { marketing: { consent: "SUBSCRIBED" } } } },
            },
          ],
        },
      },
      relationships: { list: { data: { type: "list", id: cfg.listId } } },
    },
  });
  const res = await kFetch(cfg, "/api/profile-subscription-bulk-create-jobs/", { method: "POST", body });
  if (!res.ok) throw new Error(`Klaviyo subscribeConsent ${res.status}: ${await res.text()}`);
}

// A metric event so code issuance is visible in Klaviyo (Section G tracking).
export async function trackIssued(cfg: KlaviyoConfig, email: string, code: string, expiresDate: string): Promise<void> {
  const body = JSON.stringify({
    data: {
      type: "event",
      attributes: {
        metric: { data: { type: "metric", attributes: { name: "Coo Club Code Issued" } } },
        profile: { data: { type: "profile", attributes: { email } } },
        properties: { coo_club_code: code, expires_at: expiresDate },
      },
    },
  });
  const res = await kFetch(cfg, "/api/events/", { method: "POST", body });
  if (!res.ok) throw new Error(`Klaviyo trackIssued ${res.status}: ${await res.text()}`);
}
