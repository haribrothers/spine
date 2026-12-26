"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@spine/ui";
import { PHOTO_CAPTION_MAX } from "@spine/shared";
import { ImageIcon, X } from "lucide-react";
import { apiClient } from "../../../../lib/api-client";
import { useT } from "../../../../lib/i18n";
import { useToast } from "../../../../components/toast-host";
import type { JobPhoto, Milestone } from "../types";
import { photoUrl } from "./photo-viewer";

/** The Select's value for "no milestone" (a Select can't hold an empty one). */
const SITE = "site";

/** Which milestone the photos show: the job's, in their order, or none. Not there when the job has none. */
function MilestoneField({ milestones, value, onChange }: { milestones: Milestone[]; value: string; onChange: (id: string) => void }) {
  const t = useT();
  if (!milestones.length) return null;
  const chosen = milestones.find((m) => m.id === value);
  return (
    <FormField label={t("jobs.photoAdd.milestone")} helperText={chosen?.status === "invoiced" ? t("jobs.photoAdd.invoicedNote") : undefined}>
      {(field) => (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger {...field}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SITE}>{t("jobs.photoAdd.noMilestone")}</SelectItem>
            {milestones.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.status === "invoiced" ? t("jobs.photoAdd.milestoneInvoiced", { name: m.name }) : m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FormField>
  );
}

/** A photo before it's uploaded; an icon when the browser can't show it (HEIC in most). */
function LocalPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <span className="flex h-14 w-18 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken text-on-surface-muted">
      {url && !broken ? <img src={url} alt="" className="h-full w-full object-cover" onError={() => setBroken(true)} /> : <ImageIcon size={18} aria-hidden />}
    </span>
  );
}

export interface PhotoToAdd {
  file: File;
  caption: string | null;
  milestoneId: string | null;
}

/**
 * US-JOB-40 (D-288) — after photos are chosen or dropped: one milestone for
 * them all, a caption for each, and ✕ to leave one out. Nothing uploads
 * until "Add photos".
 */
export function AddPhotosDialog({ files, milestones, onCancel, onAdd }: { files: File[] | null; milestones: Milestone[]; onCancel: () => void; onAdd: (photos: PhotoToAdd[]) => void }) {
  const t = useT();
  const [rows, setRows] = useState<{ key: string; file: File; caption: string }[]>([]);
  const [milestoneId, setMilestoneId] = useState(SITE);
  const ordered = useMemo(() => milestones.slice().sort((a, b) => a.sequence - b.sequence), [milestones]);

  useEffect(() => {
    if (!files) return;
    setRows(files.map((file, i) => ({ key: `${i}-${file.name}`, file, caption: "" })));
    setMilestoneId(SITE);
  }, [files]);

  function leaveOut(key: string) {
    const left = rows.filter((r) => r.key !== key);
    if (left.length) setRows(left);
    else onCancel();
  }

  return (
    <Dialog open={files !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent data-testid="photo-add-dialog">
        <DialogHeader>
          <DialogTitle>{t("jobs.photoAdd.title", { count: rows.length })}</DialogTitle>
          <DialogDescription>{t("jobs.photoAdd.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <MilestoneField milestones={ordered} value={milestoneId} onChange={setMilestoneId} />
          <ul className="flex flex-col gap-3">
            {rows.map((row) => (
              <li key={row.key} className="flex items-center gap-3" data-testid="photo-add-row">
                <LocalPreview file={row.file} />
                <div className="min-w-0 flex-1">
                  <Input
                    value={row.caption}
                    onChange={(e) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, caption: e.target.value } : r)))}
                    maxLength={PHOTO_CAPTION_MAX}
                    placeholder={t("jobs.photoAdd.captionPlaceholder")}
                    aria-label={t("jobs.photoAdd.captionNamed", { name: row.file.name })}
                  />
                  <p className="mt-1 truncate text-[12px] text-on-surface-muted">{row.file.name}</p>
                </div>
                <Button type="button" variant="ghost" size="icon" className="shrink-0" onClick={() => leaveOut(row.key)} aria-label={t("jobs.photoAdd.remove", { name: row.file.name })}>
                  <X size={16} aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t("jobs.photoAdd.cancel")}
          </Button>
          <Button type="button" onClick={() => onAdd(rows.map((r) => ({ file: r.file, caption: r.caption.trim() || null, milestoneId: milestoneId === SITE ? null : milestoneId })))}>
            {t("jobs.photoAdd.add", { count: rows.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * US-JOB-40 (D-288) — a saved photo's caption and milestone. Offered to
 * whoever may delete the photo (`canEdit` from the API, which checks again);
 * only an Owner is offered an invoiced milestone to move it to.
 *
 *   const editor = usePhotoEdit({ jobId, milestones, isOwner, onSaved });
 *   editor.canEdit(photo) && <button onClick={() => editor.request(photo)}>…
 *   {editor.dialog}
 */
export function usePhotoEdit({ jobId, milestones, isOwner, onSaved }: { jobId: string; milestones: Milestone[]; isOwner: boolean; onSaved: (saved: Pick<JobPhoto, "id" | "caption" | "milestoneId">) => void }) {
  const t = useT();
  const showToast = useToast();
  const [photo, setPhoto] = useState<JobPhoto | null>(null);
  const [caption, setCaption] = useState("");
  const [milestoneId, setMilestoneId] = useState(SITE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const offered = useMemo(
    () => milestones.filter((m) => isOwner || m.status !== "invoiced" || m.id === photo?.milestoneId).sort((a, b) => a.sequence - b.sequence),
    [milestones, isOwner, photo],
  );

  function request(p: JobPhoto) {
    setPhoto(p);
    setCaption(p.caption ?? "");
    setMilestoneId(p.milestoneId && milestones.some((m) => m.id === p.milestoneId) ? p.milestoneId : SITE);
    setError(null);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!photo) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await apiClient.put<Pick<JobPhoto, "id" | "caption" | "milestoneId">>(`/jobs/${jobId}/photos/${photo.id}`, { caption: caption.trim() || null, milestoneId: milestoneId === SITE ? null : milestoneId });
      showToast(t("jobs.photoEdit.saved"));
      setPhoto(null);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("jobs.photoEdit.failed"));
    } finally {
      setBusy(false);
    }
  }

  const dialog = (
    <Dialog open={photo !== null} onOpenChange={(open) => !open && !busy && setPhoto(null)}>
      <DialogContent data-testid="photo-edit-dialog">
        <form onSubmit={(e) => void save(e)} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>{t("jobs.photoEdit.title")}</DialogTitle>
            <DialogDescription>{t("jobs.photoEdit.description")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            {error && (
              <Alert variant="critical">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {photo && <img src={photoUrl(photo.fileId)} alt="" className="max-h-56 w-full rounded-md border border-border bg-surface-sunken object-contain" />}
            <MilestoneField milestones={offered} value={milestoneId} onChange={setMilestoneId} />
            <FormField label={t("jobs.photoAdd.caption")}>
              {(field) => <Input {...field} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={PHOTO_CAPTION_MAX} placeholder={t("jobs.photoAdd.captionPlaceholder")} />}
            </FormField>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setPhoto(null)} disabled={busy}>
              {t("jobs.photoAdd.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Spinner size="sm" /> : t("jobs.photoEdit.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );

  return { canEdit: (p: JobPhoto) => p.canEdit === true, request, dialog };
}
