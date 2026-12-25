import { cookies } from "next/headers";
import type { OrgMoney } from "./org-money-context";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

/**
 * US-OPS-24 — the organisation's currency and locale (Settings › Currency &
 * locale), read server-side the same way as get-my-membership.ts. A business
 * that hasn't set them has USD and "en-US", as the API assumes; the currency
 * is empty when it can't be read.
 */
export async function getOrgMoney(): Promise<OrgMoney> {
  const unknown: OrgMoney = { currency: "", locale: "en-US" };
  const cookieHeader = (await cookies()).toString();
  if (!cookieHeader) return unknown;
  try {
    const res = await fetch(`${API_URL}/org/settings/currency`, { headers: { cookie: cookieHeader }, cache: "no-store" });
    if (!res.ok) return unknown;
    const body = (await res.json()) as { value?: { code?: string; locale?: string } | null };
    return { currency: body.value?.code || "USD", locale: body.value?.locale || "en-US" };
  } catch {
    return unknown;
  }
}
