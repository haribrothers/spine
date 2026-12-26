import type { Metadata } from "next";
import { t } from "../../lib/i18n";
import { BusinessDeletedNotice } from "./business-deleted-notice";

export const metadata: Metadata = { title: t("auth.businessDeleted.titlePlain") };

/** US-SET-35 (D-290) — where the Primary Owner lands after deleting the business. No session is needed: none is left. */
export default function BusinessDeletedPage() {
  return <BusinessDeletedNotice />;
}
