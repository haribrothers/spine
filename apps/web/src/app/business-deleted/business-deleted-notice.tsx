"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Database } from "lucide-react";
import { Button, SpineLogo } from "@spine/ui";
import type { BusinessDeleted } from "@spine/shared";
import { AuthHeading } from "../../components/auth-frame";
import { deletedBusiness } from "../../lib/deleted-business";
import { RESTORE_GUIDE } from "../../lib/help-links";
import { useT } from "../../lib/i18n";

/** US-SET-35 — what's gone, where the last backup is and how to restore it, and a way to start again. */
export function BusinessDeletedNotice() {
  const t = useT();
  // This tab's storage can only be read in the browser, after the first render.
  const [deleted, setDeleted] = useState<BusinessDeleted | null>(null);
  useEffect(() => setDeleted(deletedBusiness()), []);

  return (
    <main className="h-screen overflow-y-auto bg-background px-5 py-10 sm:py-24" data-testid="business-deleted">
      <div className="mx-auto flex w-full max-w-[480px] flex-col gap-6">
        <SpineLogo variant="horizontal" size={96} />
        <AuthHeading title={deleted ? t("auth.businessDeleted.title", { business: deleted.businessName }) : t("auth.businessDeleted.titlePlain")}>{t("auth.businessDeleted.body")}</AuthHeading>
        {deleted?.backup && (
          <div className="flex items-start gap-3 rounded-md border border-border bg-surface px-4 py-3.5 text-[13px] leading-relaxed text-on-surface-muted">
            <Database size={16} aria-hidden className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="[overflow-wrap:anywhere]">
                <strong className="font-semibold text-on-surface">{t("auth.businessDeleted.lastBackup")}</strong>{" "}
                {deleted.backup.place ? t("auth.businessDeleted.inPlace", { name: deleted.backup.name, place: deleted.backup.place }) : t("auth.businessDeleted.onComputer", { name: deleted.backup.name })}
              </p>
              <a href={RESTORE_GUIDE} className="font-semibold text-primary underline underline-offset-2">
                {t("auth.businessDeleted.howToRestore")}
              </a>
            </div>
          </div>
        )}
        <div className="flex flex-col gap-3">
          <Button asChild size="touch" className="w-full">
            <Link href="/signup">{t("auth.businessDeleted.startAgain")}</Link>
          </Button>
          <p className="text-[13px] leading-relaxed text-on-surface-muted">{t("auth.businessDeleted.note")}</p>
        </div>
      </div>
    </main>
  );
}
