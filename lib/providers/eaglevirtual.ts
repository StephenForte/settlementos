// Eagle Virtual sanctions check — HTTP replacement for the retired Chainalysis
// on-chain Sanctions Oracle (0x40C5…C8fb, stopped updating March 2026).
// OpenAPI 2.0.0: https://eaglevirtual.com/api#chainalysis-migration
//   GET {EAGLE_VIRTUAL_API_URL}/v1/check/{address}?only=sanctions
// Works keyless or with an optional server-side EAGLE_VIRTUAL_API_KEY
// (Authorization: Bearer <key>). Covers 10 official government sanctions lists.

import { isAddress } from "viem";
import { providerResult, type ProviderResult } from "./types";
import { fetchJson, failSafe } from "./http";

export const PROVIDER_NAME = "eagle_virtual";
export const DEFAULT_API_URL = "https://eaglevirtual.com";

function buildCheckUrl(address: string): string {
  // `||` not `??`: an empty-string env var means "unset", not "empty URL".
  let base: URL;
  try {
    base = new URL((process.env.EAGLE_VIRTUAL_API_URL || DEFAULT_API_URL).trim());
  } catch {
    throw new Error("EAGLE_VIRTUAL_API_URL must be a valid https:// URL");
  }
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("EAGLE_VIRTUAL_API_URL must use an https:// origin without credentials");
  }
  const basePath = base.pathname.replace(/\/+$/, "");
  const endpoint = new URL(base.origin);
  endpoint.pathname = `${basePath}/v1/check/${encodeURIComponent(address)}`;
  endpoint.searchParams.set("only", "sanctions");
  return endpoint.toString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function eagleVirtualScreen(walletAddress: string): Promise<ProviderResult> {
  // Lowercase before validating: EVM addresses are case-insensitive, and a
  // stored address with broken EIP-55 casing must still be screenable.
  const address = walletAddress.toLowerCase();
  if (!isAddress(address)) {
    return failSafe(PROVIDER_NAME, `not a valid EVM address: ${walletAddress}`);
  }

  const apiKey = process.env.EAGLE_VIRTUAL_API_KEY?.trim();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  try {
    const { status, body } = await fetchJson(
      buildCheckUrl(address),
      { method: "GET", headers }
    );
    if (status !== 200) return failSafe(PROVIDER_NAME, `unexpected status ${status}`, status, body);
    if (!isPlainObject(body)) {
      return failSafe(PROVIDER_NAME, "unexpected sanctions response", undefined, body);
    }
    const sanctions = body.sanctions;
    if (!isPlainObject(sanctions)) {
      return failSafe(PROVIDER_NAME, "missing sanctions payload", undefined, body);
    }
    const { complete, status: verdict, listed_by } = sanctions;
    if (complete !== true) {
      return failSafe(PROVIDER_NAME, "sanctions status unavailable", undefined, body);
    }
    if (verdict !== "SANCTIONED" && verdict !== "NONE" && verdict !== "UNSANCTIONED") {
      return failSafe(PROVIDER_NAME, "unexpected sanctions status", undefined, body);
    }

    const listedBy = Array.isArray(listed_by)
      ? listed_by.filter((item): item is string => typeof item === "string")
      : [];
    const raw = {
      source: "eaglevirtual.com",
      checked_address: address,
      checked_at: typeof body.checked_at === "number" ? body.checked_at : null,
      is_sanctioned: verdict === "SANCTIONED",
      status: verdict,
      listed_by: listedBy,
    };
    if (verdict === "SANCTIONED") {
      return providerResult(PROVIDER_NAME, "FAIL", 100, ["wallet_sanctioned"], raw);
    }
    return providerResult(PROVIDER_NAME, "PASS", 0, [], raw);
  } catch (err) {
    return failSafe(PROVIDER_NAME, err);
  }
}
