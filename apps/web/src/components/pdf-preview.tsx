"use client";

import { useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/**
 * US-OPS-64 (D-289) — a PDF's first page as a picture (`GET
 * /files/:id/preview`), and `fallback` when it can't be drawn (damaged or
 * password-protected) or isn't a PDF. The API never lets its files be
 * framed, so an iframe would stay blank.
 */
export function PdfPreview({ fileId, alt, className, fallback }: { fileId: string; alt: string; className?: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return <img src={`${API_URL}/files/${fileId}/preview`} alt={alt} loading="lazy" className={className} onError={() => setFailed(true)} />;
}
