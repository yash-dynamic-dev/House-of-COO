// Coo Club code generation + the per-member settings (Section E).

// Unambiguous alphabet: no 0/O, 1/I to avoid read-back errors in the account UI.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const b of bytes) suffix += ALPHABET[b % ALPHABET.length];
  return `COOCLUB-${suffix}`; // COOCLUB-XXXXXX
}

export interface CodeSettings {
  percentage: number; // 0.15 = 15%
  expiryDays: number; // 90
  collectionId: string; // eligible-merchandise collection id or gid
  combinesWith: { orderDiscounts: boolean; productDiscounts: boolean; shippingDiscounts: boolean };
}

export function codeSettingsFromEnv(env: Record<string, string | undefined>): CodeSettings {
  const collectionId = env.COOCLUB_COLLECTION_ID;
  if (!collectionId) throw new Error("COOCLUB_COLLECTION_ID must be set");
  return {
    percentage: Number(env.COOCLUB_PERCENT ?? "0.15"),
    expiryDays: Number(env.COOCLUB_EXPIRY_DAYS ?? "90"),
    collectionId,
    // Stacks AFTER Build Your Own Kit. If BYO is an automatic product discount,
    // keep productDiscounts true. shippingDiscounts lets the code combine with
    // the automatic free-shipping discount for CooClub members.
    combinesWith: {
      orderDiscounts: (env.COOCLUB_COMBINE_ORDER ?? "false") === "true",
      productDiscounts: (env.COOCLUB_COMBINE_PRODUCT ?? "true") === "true",
      shippingDiscounts: (env.COOCLUB_COMBINE_SHIPPING ?? "true") === "true",
    },
  };
}

export function codeWindow(expiryDays: number, now = new Date()): { startsAt: string; endsAt: string; expiresDate: string } {
  const end = new Date(now.getTime() + expiryDays * 24 * 60 * 60 * 1000);
  return { startsAt: now.toISOString(), endsAt: end.toISOString(), expiresDate: end.toISOString().slice(0, 10) };
}
