"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { apiClient } from "./api-client";
import { setMoneyLocale } from "./money";

/** Settings › Currency & locale. `currency` is empty when it couldn't be read: never a guess. */
export interface OrgMoney {
  currency: string;
  locale: string;
}

const OrgMoneyContext = createContext<{ currency: string; setOrgMoney: (money: OrgMoney) => void }>({ currency: "", setOrgMoney: () => {} });

/**
 * The business's currency and locale, read by the server layout, so every
 * page has them from its first frame. If the server couldn't read them, the
 * browser asks once more. The locale is set for `formatMoney` during render,
 * before the children format anything.
 */
export function OrgMoneyProvider({ currency, locale, children }: OrgMoney & { children: React.ReactNode }) {
  // Saved in Settings, or read here because the server couldn't; the layout stays mounted, so its props are the older ones.
  const [newer, setNewer] = useState<OrgMoney | null>(null);
  const money = newer ?? { currency, locale };
  setMoneyLocale(money.locale);

  useEffect(() => {
    if (currency) return;
    apiClient
      .get<{ value: { code?: string; locale?: string } | null }>("/org/settings/currency")
      .then((res) => setNewer((saved) => saved ?? { currency: res.value?.code || "USD", locale: res.value?.locale || "en-US" }))
      .catch(() => {});
  }, [currency]);

  const value = useMemo(() => ({ currency: money.currency, setOrgMoney: setNewer }), [money.currency]);
  return <OrgMoneyContext.Provider value={value}>{children}</OrgMoneyContext.Provider>;
}

/**
 * The business's currency: what a new record starts in, and what totals are
 * shown in. Empty when it couldn't be read; a form then asks for it. Never
 * fall back to a fixed currency or to the first row's.
 */
export function useOrgCurrency(): string {
  return useContext(OrgMoneyContext).currency;
}

/** For Settings: pages already open follow the currency and locale just saved. */
export function useSetOrgMoney(): (money: OrgMoney) => void {
  return useContext(OrgMoneyContext).setOrgMoney;
}
