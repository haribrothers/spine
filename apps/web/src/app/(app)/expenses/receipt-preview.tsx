"use client";

import { useState } from "react";
import { FileText, Maximize2 } from "lucide-react";
import { cn } from "@spine/ui";
import { PdfPreview } from "../../../components/pdf-preview";
import { useT } from "../../../lib/i18n";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/** The address a stored file is served from, through its owning record's checks (`GET /files/:id`). */
export const fileUrl = (fileId: string) => `${API_URL}/files/${fileId}`;

/**
 * US-PUR-43/44 (D-227) — a receipt shown where it's checked: the photo, or
 * the first page of a PDF (US-OPS-64), with a button that opens it full size
 * in a new tab. `mimeType` when known (just uploaded); otherwise it tries the
 * image, then the PDF's first page. One that can't be shown says so.
 */
export function ReceiptPreview({ fileId, mimeType, label: labelProp, className }: { fileId: string; mimeType?: string | null; label?: string; className?: string }) {
  const t = useT();
  const label = labelProp ?? t("expenses.receipt.label");
  const [asPdf, setAsPdf] = useState(mimeType === "application/pdf");
  const src = fileUrl(fileId);
  return (
    <div className={cn("relative overflow-hidden rounded-md border border-border bg-surface-sunken", className)} data-testid="receipt-preview">
      {asPdf ? (
        <PdfPreview
          fileId={fileId}
          alt={label}
          className="h-full w-full object-contain"
          fallback={
            <span className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center text-[12.5px] text-on-surface-muted" data-testid="receipt-no-preview">
              <FileText size={22} aria-hidden />
              {t("expenses.receipt.noPreview")}
            </span>
          }
        />
      ) : (
        <img src={src} alt={label} className="h-full w-full object-contain" onError={() => setAsPdf(true)} />
      )}
      <a
        href={src}
        target="_blank"
        rel="noreferrer"
        aria-label={t("expenses.receipt.openFull", { label: label.toLowerCase() })}
        className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface text-on-surface-muted hover:text-on-surface"
      >
        <Maximize2 size={14} aria-hidden />
      </a>
    </div>
  );
}
