// Shopify Admin GraphQL client + the mutations the Coo Club backbone needs.
// Web-standard APIs only (global fetch) => runs on the Vercel Edge runtime.

export interface ShopifyConfig {
  shop: string; // e.g. "coo-club.myshopify.com"
  apiVersion: string; // e.g. "2025-07"
  // Dev Dashboard app (client credentials grant) — preferred for new apps:
  clientId?: string;
  clientSecret?: string;
  // Legacy admin-created custom app static token (shpat_...), still supported:
  adminToken?: string;
}

export function shopifyConfigFromEnv(env: Record<string, string | undefined>): ShopifyConfig {
  const shop = env.SHOPIFY_SHOP;
  const apiVersion = env.SHOPIFY_API_VERSION ?? "2025-07";
  if (!shop) throw new Error("SHOPIFY_SHOP must be set");
  const clientId = env.SHOPIFY_CLIENT_ID;
  const clientSecret = env.SHOPIFY_CLIENT_SECRET;
  const adminToken = env.SHOPIFY_ADMIN_TOKEN;
  if (!adminToken && !(clientId && clientSecret)) {
    throw new Error(
      "Set SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (Dev Dashboard app) or SHOPIFY_ADMIN_TOKEN (legacy custom app)",
    );
  }
  return { shop, apiVersion, clientId, clientSecret, adminToken };
}

// Dev Dashboard apps have no static token: exchange client id/secret for a
// short-lived access token (24h) and cache it on the warm instance.
let cachedToken: { token: string; expiresAt: number } | null = null;

export async function getAccessToken(cfg: ShopifyConfig): Promise<string> {
  if (cfg.adminToken) return cfg.adminToken;
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAt > now + 60_000) return cachedToken.token;
  const res = await fetch(`https://${cfg.shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: cfg.clientId ?? "",
      client_secret: cfg.clientSecret ?? "",
    }),
  });
  if (!res.ok) throw new Error(`Shopify token grant ${res.status}: ${await res.text()}`);
  const json = await res.json();
  cachedToken = { token: json.access_token as string, expiresAt: now + Number(json.expires_in ?? 86400) * 1000 };
  return cachedToken.token;
}

export async function shopifyGraphQL<T = unknown>(
  cfg: ShopifyConfig,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const token = await getAccessToken(cfg);
  const url = `https://${cfg.shop}/admin/api/${cfg.apiVersion}/graphql.json`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Shopify GraphQL HTTP ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (json.errors) throw new Error(`Shopify GraphQL errors: ${JSON.stringify(json.errors)}`);
  return json.data as T;
}

export function customerGid(id: string | number): string {
  return String(id).startsWith("gid://") ? String(id) : `gid://shopify/Customer/${id}`;
}
export function collectionGid(id: string | number): string {
  return String(id).startsWith("gid://") ? String(id) : `gid://shopify/Collection/${id}`;
}

export interface CombinesWith {
  orderDiscounts: boolean;
  productDiscounts: boolean;
  shippingDiscounts: boolean;
}

export interface MintCodeArgs {
  code: string;
  customerId: string | number;
  collectionId: string | number;
  percentage: number; // 0.15
  startsAt: string;
  endsAt: string;
  combinesWith: CombinesWith; // stacks AFTER Build Your Own Kit
}

const MINT_CODE = /* GraphQL */ `
  mutation CreateMemberCode($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

export async function mintMemberCode(cfg: ShopifyConfig, a: MintCodeArgs): Promise<string> {
  const data = await shopifyGraphQL<{
    discountCodeBasicCreate: {
      codeDiscountNode: { id: string } | null;
      userErrors: { field: string[]; message: string }[];
    };
  }>(cfg, MINT_CODE, {
    basicCodeDiscount: {
      title: `Coo Club member - ${a.code}`,
      code: a.code,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      usageLimit: 1,
      appliesOncePerCustomer: true,
      customerSelection: { customers: { add: [customerGid(a.customerId)] } },
      customerGets: {
        value: { percentage: a.percentage },
        items: { collections: { add: [collectionGid(a.collectionId)] } },
      },
      combinesWith: a.combinesWith,
    },
  });
  const { codeDiscountNode, userErrors } = data.discountCodeBasicCreate;
  if (userErrors.length || !codeDiscountNode) throw new Error(`mintMemberCode: ${JSON.stringify(userErrors)}`);
  return codeDiscountNode.id;
}

const ADD_TAGS = /* GraphQL */ `
  mutation AddTags($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } }
  }
`;

export async function addCustomerTag(cfg: ShopifyConfig, customerId: string | number, tag: string): Promise<void> {
  const data = await shopifyGraphQL<{ tagsAdd: { userErrors: { field: string[]; message: string }[] } }>(
    cfg,
    ADD_TAGS,
    { id: customerGid(customerId), tags: [tag] },
  );
  if (data.tagsAdd.userErrors.length) throw new Error(`addCustomerTag: ${JSON.stringify(data.tagsAdd.userErrors)}`);
}

const SET_METAFIELDS = /* GraphQL */ `
  mutation SetMetafields($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message } }
  }
`;

// The metafields ARE the operational store: code shown in the account, plus the
// discount node id + status the order handler reads. Namespace: coo_club.
export async function setCodeMetafields(
  cfg: ShopifyConfig,
  customerId: string | number,
  fields: { code: string; discountNodeId: string; expiresDate: string; status: string },
): Promise<void> {
  const ownerId = customerGid(customerId);
  const data = await shopifyGraphQL<{ metafieldsSet: { userErrors: { field: string[]; message: string }[] } }>(
    cfg,
    SET_METAFIELDS,
    {
      metafields: [
        { ownerId, namespace: "coo_club", key: "code", type: "single_line_text_field", value: fields.code },
        { ownerId, namespace: "coo_club", key: "discount_node_id", type: "single_line_text_field", value: fields.discountNodeId },
        { ownerId, namespace: "coo_club", key: "status", type: "single_line_text_field", value: fields.status },
        { ownerId, namespace: "coo_club", key: "expires_at", type: "date", value: fields.expiresDate },
      ],
    },
  );
  if (data.metafieldsSet.userErrors.length) throw new Error(`setCodeMetafields: ${JSON.stringify(data.metafieldsSet.userErrors)}`);
}

const GET_META = /* GraphQL */ `
  query GetCooClub($id: ID!) {
    customer(id: $id) {
      id
      emailMarketingConsent { marketingState }
      code: metafield(namespace: "coo_club", key: "code") { value }
      discount: metafield(namespace: "coo_club", key: "discount_node_id") { value }
      status: metafield(namespace: "coo_club", key: "status") { value }
    }
  }
`;

export interface CooClubMeta {
  code: string | null;
  discountNodeId: string | null;
  status: string | null;
  // Current marketing-consent state read from Shopify (SUBSCRIBED when the
  // sign-in box was ticked). More reliable than the webhook payload snapshot.
  marketingState: string | null;
}

export async function getCooClubMeta(cfg: ShopifyConfig, customerId: string | number): Promise<CooClubMeta> {
  const data = await shopifyGraphQL<{
    customer:
      | {
          emailMarketingConsent: { marketingState: string } | null;
          code: { value: string } | null;
          discount: { value: string } | null;
          status: { value: string } | null;
        }
      | null;
  }>(cfg, GET_META, { id: customerGid(customerId) });
  const c = data.customer;
  return {
    code: c?.code?.value ?? null,
    discountNodeId: c?.discount?.value ?? null,
    status: c?.status?.value ?? null,
    marketingState: c?.emailMarketingConsent?.marketingState ?? null,
  };
}

const SET_STATUS = /* GraphQL */ `
  mutation SetStatus($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message } }
  }
`;

export async function setCodeStatus(cfg: ShopifyConfig, customerId: string | number, status: string): Promise<void> {
  const ownerId = customerGid(customerId);
  await shopifyGraphQL(cfg, SET_STATUS, {
    metafields: [{ ownerId, namespace: "coo_club", key: "status", type: "single_line_text_field", value: status }],
  });
}

const DEACTIVATE = /* GraphQL */ `
  mutation Deactivate($id: ID!) {
    discountCodeDeactivate(id: $id) { codeDiscountNode { id } userErrors { field message } }
  }
`;

export async function deactivateCode(cfg: ShopifyConfig, discountNodeId: string): Promise<void> {
  const data = await shopifyGraphQL<{ discountCodeDeactivate: { userErrors: { field: string[]; message: string }[] } }>(
    cfg,
    DEACTIVATE,
    { id: discountNodeId },
  );
  if (data.discountCodeDeactivate.userErrors.length) throw new Error(`deactivateCode: ${JSON.stringify(data.discountCodeDeactivate.userErrors)}`);
}

// Optional guest guard (classic accounts expose state DISABLED for no-account).
const GET_CUSTOMER = /* GraphQL */ `
  query GetCustomer($id: ID!) { customer(id: $id) { id state } }
`;

export async function getCustomerState(cfg: ShopifyConfig, customerId: string | number): Promise<string | null> {
  const data = await shopifyGraphQL<{ customer: { state: string } | null }>(cfg, GET_CUSTOMER, {
    id: customerGid(customerId),
  });
  return data.customer?.state ?? null;
}
