"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { BookOpen, Check, CloudUpload, Download, File, Link2, Trash2, Users, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle, Button, Checkbox, FormField, Input, PasswordInput, Progress, Spinner } from "@spine/ui";
import {
  BACKUP_PASSPHRASE_MIN,
  PRIMARY_OWNER_ONLY_ERROR,
  businessNameMatches,
  formatBytes,
  type BusinessDeleted,
  type BusinessDeletionStatus,
  type DeletionBackupState,
  type StartDeletionBackup,
} from "@spine/shared";
import { CodeField, useCodeField } from "../../../components/two-factor/code-field";
import { apiClient } from "../../../lib/api-client";
import { refusal } from "../../../lib/refusal";
import { BUSINESS_DELETED_PATH, rememberDeletedBusiness } from "../../../lib/deleted-business";
import { t, useT } from "../../../lib/i18n";
import { orgLocaleTag } from "../../../lib/money";

const DOWNLOAD_URL = `${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"}/org/deletion/backup/download`;
const POLL_MS = 2000;

/** "today, 4:12 PM", "on Dec 20, 2026, 2:00 AM" */
export function backupTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(orgLocaleTag(), { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === now.toDateString()
    ? t("settings.deleteBusiness.today", { time })
    : t("settings.deleteBusiness.onDate", { date: at.toLocaleDateString(orgLocaleTag(), { month: "short", day: "numeric", year: "numeric" }), time });
}

/**
 * US-SET-35 (D-290) — Settings › Danger zone › Delete business, for the Primary
 * Owner: what goes, a complete backup, then the business's name and the
 * owner's password (and a code, with two-factor on: US-AUTH-23). Deleting is
 * off, and says why, until all of it is there.
 */
export function DeleteBusinessPane({ onOpenPane }: { onOpenPane: (key: string) => void }) {
  const t = useT();
  const [status, setStatus] = useState<BusinessDeletionStatus | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const [without, setWithout] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ name?: string; password?: string; form?: string }>({});
  const [deleting, setDeleting] = useState(false);
  const code = useCodeField();
  const wasRunning = useRef(false);
  const reasonId = useId();
  const withoutId = useId();

  const receive = useCallback((next: BusinessDeletionStatus) => {
    // A restart forgets the backup it was making.
    if (wasRunning.current && !next.backup) setInterrupted(true);
    if (next.backup) setInterrupted(false);
    if (next.backup?.status !== "failed") setWithout(false);
    wasRunning.current = next.backup?.status === "running";
    setStatus(next);
  }, []);

  const load = useCallback(
    () =>
      apiClient
        .get<BusinessDeletionStatus>("/org/deletion")
        .then(receive)
        .catch((err: unknown) => {
          const why = refusal(err);
          if (why?.error === PRIMARY_OWNER_ONLY_ERROR) setBlocked(why.message ?? null);
          // A missed poll is tried again; only a page with nothing to show says it couldn't load.
          else setBlocked((was) => was ?? t("settings.deleteBusiness.loadError"));
        }),
    [receive, t],
  );
  useEffect(() => void load(), [load]);

  const backup = status?.backup ?? null;
  const waiting = backup?.status === "running" || (backup?.status === "ready" && !backup.saved);
  useEffect(() => {
    if (deleting) return;
    if (waiting) {
      const timer = setInterval(() => void load(), POLL_MS);
      return () => clearInterval(timer);
    }
    if (backup?.status === "ready") {
      const timer = setTimeout(() => void load(), Math.max(1000, Date.parse(backup.validUntil) - Date.now() + 1000));
      return () => clearTimeout(timer);
    }
  }, [waiting, backup, load, deleting]);

  if (!status) {
    if (!blocked) {
      return (
        <div className="flex items-center justify-center py-16">
          <Spinner />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-5" data-testid="delete-business">
        <Heading title={t("settings.deleteBusiness.title")} description={t("settings.deleteBusiness.descriptionPlain")} />
        <Alert>
          <AlertDescription>{blocked}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const { businessName, counts } = status;
  const n = (count: number) => new Intl.NumberFormat(orgLocaleTag()).format(count);
  const backedUp = backup?.status === "ready" && backup.saved;
  const nameRight = businessNameMatches(name, businessName);
  const reason =
    backup?.status === "ready" && !backup.saved
      ? t("settings.deleteBusiness.confirm.needsDownload")
      : !backedUp && !(backup?.status === "failed" && without)
        ? t("settings.deleteBusiness.confirm.needsBackup")
        : !nameRight
          ? t("settings.deleteBusiness.confirm.needsName")
          : !password
            ? t("settings.deleteBusiness.confirm.needsPassword")
            : !code.ready
              ? t("settings.deleteBusiness.confirm.needsCode")
              : null;

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    if (reason || deleting) return;
    setErrors({});
    code.clearError();
    setDeleting(true);
    try {
      rememberDeletedBusiness(await apiClient.delete<BusinessDeleted>("/org", { name, password, ...code.body, ...(without ? { withoutBackup: true } : {}) }));
      // A full load: everything this page holds belongs to a business that's gone.
      window.location.replace(BUSINESS_DELETED_PATH);
    } catch (err) {
      const why = refusal(err);
      const message = why?.message ?? t("settings.deleteBusiness.confirm.error");
      if (!code.refused(err)) setErrors(why?.field === "name" ? { name: message } : why?.field === "password" ? { password: message } : { form: message });
      setDeleting(false);
      void load();
    }
  }

  return (
    <div className="flex flex-col gap-7" data-testid="delete-business">
      <Heading title={t("settings.deleteBusiness.title")} description={t("settings.deleteBusiness.description", { business: businessName })} />

      <Step number={1} title={t("settings.deleteBusiness.goes.title")}>
        <ul className="flex flex-col gap-2.5">
          <Goes icon={BookOpen} label={t("settings.deleteBusiness.goes.recordsLabel")}>
            {t("settings.deleteBusiness.goes.records", {
              contacts: t("settings.deleteBusiness.goes.contacts", { count: counts.contacts, n: n(counts.contacts) }),
              quotes: t("settings.deleteBusiness.goes.quotes", { count: counts.quotes, n: n(counts.quotes) }),
              invoices: t("settings.deleteBusiness.goes.invoices", { count: counts.invoices, n: n(counts.invoices) }),
              jobs: t("settings.deleteBusiness.goes.jobs", { count: counts.jobs, n: n(counts.jobs) }),
            })}
          </Goes>
          <Goes icon={File} label={t("settings.deleteBusiness.goes.filesLabel")}>
            {t("settings.deleteBusiness.goes.files", { count: counts.files, n: n(counts.files), size: formatBytes(counts.fileBytes) })}
          </Goes>
          <Goes icon={Users} label={t("settings.deleteBusiness.goes.accountsLabel")}>
            {t("settings.deleteBusiness.goes.accounts", { count: counts.people, n: n(counts.people) })}
          </Goes>
          <Goes icon={Link2} label={t("settings.deleteBusiness.goes.linksLabel")}>
            {t("settings.deleteBusiness.goes.links", {
              quotes: t("settings.deleteBusiness.goes.sharedQuotes", { count: counts.sharedQuotes, n: n(counts.sharedQuotes) }),
              agents: t("settings.deleteBusiness.goes.agents", { count: counts.connectedAgents, n: n(counts.connectedAgents) }),
            })}
          </Goes>
        </ul>
        <Alert variant="warning" role="note">
          <AlertDescription>
            {t("settings.deleteBusiness.goes.keepBooksBefore")}{" "}
            {/* On a phone its 44px tap area sits over the lines around it instead of pushing them apart. */}
            <button type="button" onClick={() => onOpenPane("data-export")} className="cursor-pointer font-semibold underline underline-offset-2 max-md:-my-3">
              {t("settings.deleteBusiness.goes.keepBooksLink")}
            </button>{" "}
            {t("settings.deleteBusiness.goes.keepBooksAfter")}
          </AlertDescription>
        </Alert>
      </Step>

      <Step number={2} title={t("settings.deleteBusiness.backup.title")}>
        <BackUp status={status} backup={backup} interrupted={interrupted} disabled={deleting} onStarted={receive} />
        {backup?.status === "failed" && (
          <div className="flex items-start gap-2.5">
            <Checkbox id={withoutId} checked={without} disabled={deleting} onCheckedChange={(v) => setWithout(v === true)} className="mt-0.5" />
            <label htmlFor={withoutId} className="text-[13px] text-on-surface-muted">
              <strong className="font-semibold text-on-surface">{t("settings.deleteBusiness.backup.withoutLabel")}</strong> {t("settings.deleteBusiness.backup.withoutHint")}
            </label>
          </div>
        )}
      </Step>

      <Step number={3} title={t("settings.deleteBusiness.confirm.title")}>
        <form onSubmit={remove} className="flex flex-col gap-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t("settings.deleteBusiness.confirm.typeName", { business: businessName })} errorText={errors.name}>
              {(field) => <Input {...field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={deleting} />}
            </FormField>
            <FormField label={t("settings.deleteBusiness.confirm.password")} errorText={errors.password}>
              {(field) => <PasswordInput {...field} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" disabled={deleting} />}
            </FormField>
            <CodeField state={code} disabled={deleting} />
          </div>
          {errors.form && (
            <Alert variant="critical">
              <AlertDescription>{errors.form}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
            <Button type="submit" variant="danger" disabled={reason !== null || deleting} aria-describedby={reasonId}>
              {deleting ? <Spinner size="sm" /> : <Trash2 size={16} aria-hidden />}
              {deleting ? t("settings.deleteBusiness.confirm.deleting") : t("settings.deleteBusiness.confirm.delete")}
            </Button>
            <p id={reasonId} className="text-[13px] text-on-surface-muted" aria-live="polite">
              {reason ?? t("settings.deleteBusiness.confirm.atOnce")}
            </p>
          </div>
        </form>
      </Step>
    </div>
  );
}

function Heading({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col gap-1 pr-8">
      <h2 className="text-[15px] font-semibold text-on-surface">{title}</h2>
      <p className="text-[13px] text-on-surface-muted">{description}</p>
    </div>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex gap-3.5">
      <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-info-bg text-[13px] font-semibold text-primary max-sm:hidden">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h3 id={id} className="text-[14px] font-semibold leading-7 text-on-surface">
          {title}
        </h3>
        {children}
      </div>
    </section>
  );
}

function Goes({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 text-[13px] text-on-surface-muted">
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      <span>
        <strong className="font-semibold text-on-surface">{label}</strong> {children}
      </span>
    </li>
  );
}

/** Step 2: the backup storage or a download, then its progress, then what was made or why it wasn't. */
function BackUp({
  status,
  backup,
  interrupted,
  disabled,
  onStarted,
}: {
  status: BusinessDeletionStatus;
  backup: DeletionBackupState | null;
  interrupted: boolean;
  disabled: boolean;
  onStarted: (next: BusinessDeletionStatus) => void;
}) {
  const t = useT();
  const [starting, setStarting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Returns what the API refused, for the passphrase form to show beside its field. */
  async function start(input: StartDeletionBackup): Promise<{ message: string; field?: string; err: unknown } | null> {
    setError(null);
    setStarting(true);
    try {
      onStarted(await apiClient.post<BusinessDeletionStatus>("/org/deletion/backup", input));
      setAsking(false);
      return null;
    } catch (err) {
      const why = refusal(err);
      return { message: why?.message ?? t("settings.deleteBusiness.backup.startError"), field: why?.field, err };
    } finally {
      setStarting(false);
    }
  }
  const begin = async (input: StartDeletionBackup) => setError((await start(input))?.message ?? null);
  // Without a passphrase on the server, a download needs one first.
  const download = () => (status.hasPassphrase ? void begin({ to: "download" }) : setAsking(true));

  if (backup?.status === "running") {
    const label = backup.totalBytes
      ? t("settings.deleteBusiness.backup.ofBytes", { done: formatBytes(backup.doneBytes ?? 0), total: formatBytes(backup.totalBytes) })
      : null;
    return (
      <div className="flex flex-col gap-2.5 rounded-md border border-border bg-surface-sunken px-4 py-3.5 text-[13px]" data-testid="backup-running">
        <div className="flex flex-wrap justify-between gap-x-3">
          <strong className="font-semibold text-on-surface">{t("settings.deleteBusiness.backup.running")}</strong>
          <span className="text-on-surface-muted">{[t(`settings.deleteBusiness.backup.stages.${backup.stage}`), label].filter(Boolean).join(" · ")}</span>
        </div>
        <Progress value={backup.percent} aria-label={t("settings.deleteBusiness.backup.progressLabel")} className="h-1.5" />
        <p className="text-[12.5px] text-on-surface-muted">{t("settings.deleteBusiness.backup.carriesOn")}</p>
      </div>
    );
  }

  const missing = backup?.status === "ready" && backup.missingFiles > 0 ? t("settings.deleteBusiness.backup.missingFiles", { count: backup.missingFiles, n: new Intl.NumberFormat(orgLocaleTag()).format(backup.missingFiles) }) : null;

  if (backup?.status === "ready" && !backup.saved) {
    return (
      <Alert icon={<Download />} data-testid="backup-to-download">
        <AlertTitle>{t("settings.deleteBusiness.backup.toDownloadTitle", { size: formatBytes(backup.bytes) })}</AlertTitle>
        <AlertDescription className="[overflow-wrap:anywhere]">
          {t("settings.deleteBusiness.backup.toDownload", { name: backup.name })} {missing}
        </AlertDescription>
        <Button asChild className="mt-3">
          <a href={DOWNLOAD_URL} download>
            <Download size={16} aria-hidden />
            {t("settings.deleteBusiness.backup.downloadNow")}
          </a>
        </Button>
      </Alert>
    );
  }

  if (backup?.status === "ready") {
    return (
      <Alert variant="success" icon={<Check className="text-paid" />} data-testid="backup-ready">
        <AlertTitle className="text-paid">{t("settings.deleteBusiness.backup.readyTitle", { when: backupTime(backup.finishedAt), size: formatBytes(backup.bytes) })}</AlertTitle>
        <AlertDescription className="[overflow-wrap:anywhere]">
          {backup.to === "bucket" ? t("settings.deleteBusiness.backup.ready", { name: backup.name }) : t("settings.deleteBusiness.backup.readyDownloaded", { name: backup.name })} {missing}{" "}
          {backup.to === "download" && (
            <a href={DOWNLOAD_URL} download className="font-semibold underline underline-offset-2">
              {t("settings.deleteBusiness.backup.downloadAgain")}
            </a>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  const problem = error && (
    <Alert variant="critical">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );
  const form = asking && <PassphraseForm busy={starting} onCancel={() => setAsking(false)} onSubmit={(input) => start({ to: "download", ...input })} />;

  if (backup?.status === "failed") {
    const again = backup.to === "bucket" && status.bucket !== null;
    return (
      <>
        <Alert variant="critical" data-testid="backup-failed">
          <AlertTitle className="text-overdue">{t("settings.deleteBusiness.backup.failedTitle")}</AlertTitle>
          <AlertDescription>{t(again ? "settings.deleteBusiness.backup.failed" : "settings.deleteBusiness.backup.failedDownload", { reason: backup.reason })}</AlertDescription>
        </Alert>
        {problem}
        {form || (
          <div className="flex flex-wrap gap-2">
            {again && (
              <Button variant="secondary" disabled={starting || disabled} onClick={() => void begin({ to: "bucket" })}>
                <CloudUpload size={16} aria-hidden />
                {t("settings.deleteBusiness.backup.tryAgain")}
              </Button>
            )}
            <Button variant="secondary" disabled={starting || disabled} onClick={download}>
              <Download size={16} aria-hidden />
              {again ? t("settings.deleteBusiness.backup.downloadInstead") : t("settings.deleteBusiness.backup.tryAgain")}
            </Button>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {interrupted && (
        <Alert variant="warning">
          <AlertDescription>{t("settings.deleteBusiness.backup.interrupted")}</AlertDescription>
        </Alert>
      )}
      {status.bucket ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border px-4 py-3" data-testid="backup-storage">
          <div className="min-w-0 flex-1 basis-56 text-[13px]">
            <p className="font-semibold text-on-surface">{t("settings.deleteBusiness.backup.storage")}</p>
            <p className="text-on-surface-muted [overflow-wrap:anywhere]">
              {status.bucket} · {status.lastBackupAt ? t("settings.deleteBusiness.backup.lastBackup", { when: backupTime(status.lastBackupAt) }) : t("settings.deleteBusiness.backup.neverBackedUp")}
            </p>
          </div>
          <Button disabled={starting || disabled} onClick={() => void begin({ to: "bucket" })}>
            <CloudUpload size={16} aria-hidden />
            {t("settings.deleteBusiness.backup.start")}
          </Button>
        </div>
      ) : (
        <p className="text-[13px] text-on-surface-muted">
          {status.bucketProblem ? t("settings.deleteBusiness.backup.storageProblem", { problem: status.bucketProblem }) : t("settings.deleteBusiness.backup.noStorage")}
        </p>
      )}
      {problem}
      {form ||
        (status.bucket ? (
          <p className="text-[13px] text-on-surface-muted">
            {t("settings.deleteBusiness.backup.or")}{" "}
            <button type="button" disabled={starting || disabled} onClick={download} className="cursor-pointer font-semibold text-primary hover:underline max-md:-my-3">
              {t("settings.deleteBusiness.backup.downloadLink")}
            </button>{" "}
            {t("settings.deleteBusiness.backup.toComputer")}
          </p>
        ) : (
          <Button className="self-start" disabled={starting || disabled} onClick={download}>
            <Download size={16} aria-hidden />
            {t("settings.deleteBusiness.backup.download")}
          </Button>
        ))}
    </>
  );
}

/** A download on a server without a backup passphrase: choose one, and confirm it's you, as that file opens with it. */
function PassphraseForm({ busy, onCancel, onSubmit }: { busy: boolean; onCancel: () => void; onSubmit: (input: { passphrase: string; password: string; code?: string }) => Promise<{ message: string; field?: string; err: unknown } | null> }) {
  const t = useT();
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [password, setPassword] = useState("");
  const code = useCodeField();
  const [errors, setErrors] = useState<{ passphrase?: string; again?: string; password?: string; form?: string }>({});

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const short = passphrase.length < BACKUP_PASSPHRASE_MIN ? t("settings.deleteBusiness.backup.passphraseShort", { min: BACKUP_PASSPHRASE_MIN }) : undefined;
    const mismatch = passphrase !== again ? t("settings.deleteBusiness.backup.passphraseMismatch") : undefined;
    setErrors({ passphrase: short, again: mismatch });
    if (short || mismatch) return;
    code.clearError();
    const refused = await onSubmit({ passphrase, password, ...code.body });
    if (refused && !code.refused(refused.err)) setErrors(refused.field === "password" ? { password: refused.message } : refused.field === "passphrase" ? { passphrase: refused.message } : { form: refused.message });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-md border border-border px-4 py-4" data-testid="backup-passphrase">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label={t("settings.deleteBusiness.backup.passphrase")} helperText={t("settings.deleteBusiness.backup.passphraseHint", { min: BACKUP_PASSPHRASE_MIN })} errorText={errors.passphrase}>
          {(field) => <PasswordInput {...field} value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="new-password" required />}
        </FormField>
        <FormField label={t("settings.deleteBusiness.backup.passphraseAgain")} errorText={errors.again}>
          {(field) => <PasswordInput {...field} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />}
        </FormField>
        <FormField label={t("settings.deleteBusiness.backup.password")} errorText={errors.password}>
          {(field) => <PasswordInput {...field} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />}
        </FormField>
        <CodeField state={code} disabled={busy} />
      </div>
      {errors.form && (
        <Alert variant="critical">
          <AlertDescription>{errors.form}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !code.ready}>
          {busy && <Spinner size="sm" />}
          {t("settings.deleteBusiness.backup.make")}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          {t("settings.deleteBusiness.backup.cancel")}
        </Button>
      </div>
    </form>
  );
}
