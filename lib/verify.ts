// Shopify webhook HMAC verification (Web Crypto; available on the Vercel Edge
// runtime). Verify against the RAW request body bytes, never a re-serialized object.

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function verifyShopifyHmac(
  rawBody: Uint8Array,
  hmacHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!hmacHeader || !secret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(new TextEncoder().encode(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  // Copy into a fresh ArrayBuffer-backed view so the type is Uint8Array<ArrayBuffer>,
  // which crypto.subtle.sign accepts as BufferSource across TS versions.
  const data = new Uint8Array(rawBody);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
  let expected: Uint8Array;
  try {
    expected = base64ToBytes(hmacHeader);
  } catch {
    return false;
  }
  return timingSafeEqual(sig, expected);
}
