"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  MoneyInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@spine/ui";
import { Pencil } from "lucide-react";
import { apiClient } from "../../../lib/api-client";
import { useCanEditOwnership, useCapability } from "../../../lib/capabilities-context";
import { type Lead } from "./types";
import { useLeadStages } from "./use-lead-stages";
import { formatMoney } from "../../../lib/money";
import { useT } from "../../../lib/i18n";
import { useOrgCurrency } from "../../../lib/org-money-context";

/**
 * S-01.4 — "create a lead with an estimated value and stage." This is the
 * per-contact flat list; the org-wide kanban board (S-01.5) lives at
 * /leads (see leads/leads-board.tsx). Stage uses Badge, not StatusChip:
 * StatusChip is reserved for financial *document* status
 * (paid/due-soon/overdue/draft), and a lead stage isn't that. "Add"/"Edit"
 * share the same Dialog (Issue 4 pattern) — `editingId` set means editing
 * via `PUT /leads/:id`, null means creating via `POST /leads`.
 *
 * Gated on `leads.edit_own`/`leads.edit_others` (own/others resolved by
 * `createdByUserId`, matching `LeadsService`'s own server-side check) —
 * this is a separate component from the org-wide kanban board
 * (`leads/leads-board.tsx`), which was already correctly gated; this
 * per-contact list needed the same treatment applied independently
 * (user-reported gap).
 */
export function LeadsSection({
  contactId,
  leads,
  onChanged,
  onCreated,
}: {
  contactId: string;
  leads: Lead[] | null;
  onChanged: () => void;
  onCreated?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [stageId, setStageId] = useState("");
  // US-CRM-19: the organisation's own stages; a new lead starts in the first one.
  const { stages } = useLeadStages();
  const [amount, setAmount] = useState(0n);
  // The business's currency until another is chosen.
  const orgCurrency = useOrgCurrency();
  const [chosenCurrency, setCurrency] = useState<string | null>(null);
  const currency = chosenCurrency ?? orgCurrency;
  const [saving, setSaving] = useState(false);
  const canCreate = useCapability("leads.edit_own");

  function openAddDialog() {
    setEditingId(null);
    setTitle("");
    setStageId(stages?.[0]?.id ?? "");
    setAmount(0n);
    setCurrency(null);
    setOpen(true);
  }

  function openEditDialog(lead: Lead) {
    setEditingId(lead.id);
    setTitle(lead.title ?? "");
    setStageId(lead.stageId);
    setAmount(BigInt(lead.valueAmount));
    setCurrency(lead.valueCurrency);
    setOpen(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      if (editingId) {
        await apiClient.put(`/leads/${editingId}`, {
          title: title || null,
          stageId,
          valueAmount: amount.toString(),
          valueCurrency: currency,
        });
      } else {
        await apiClient.post("/leads", {
          contactId,
          title: title || undefined,
          stageId: stageId || undefined,
          valueAmount: amount.toString(),
          valueCurrency: currency,
        });
      }
      setOpen(false);
      onChanged();
      if (!editingId) onCreated?.();
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[14px] font-semibold text-on-surface">{t("contacts.leads.heading")}</h3>
      {leads === null ? (
        <Spinner size="sm" />
      ) : leads.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {leads.map((lead) => (
            <LeadRow key={lead.id} lead={lead} onEdit={openEditDialog} />
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-on-surface-muted">{t("contacts.leads.empty")}</p>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        {canCreate && (
          <Button size="sm" variant="secondary" className="self-start" onClick={openAddDialog}>
            {t("contacts.leads.add")}
          </Button>
        )}
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? t("contacts.leads.edit") : t("contacts.leads.add")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-3">
            <FormField label={t("contacts.leads.title")}>
              {(field) => <Input {...field} value={title} onChange={(e) => setTitle(e.target.value)} />}
            </FormField>
            <FormField label={t("contacts.leads.stage")}>
              {(field) => (
                <Select value={stageId} onValueChange={setStageId}>
                  <SelectTrigger {...field} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(stages ?? []).map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField label={t("contacts.leads.estimatedValue")}>
              {(field) => <MoneyInput {...field} value={amount} onValueChange={setAmount} currency={currency} />}
            </FormField>
            <FormField label={t("contacts.leads.currency")}>
              {(field) => <Input {...field} value={currency} transform={(text) => text.toUpperCase()} onChange={(e) => setCurrency(e.target.value)} maxLength={3} className="w-24" />}
            </FormField>
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t("contacts.common.cancel")}
            </Button>
            <Button disabled={saving || !currency} onClick={handleSave}>
              {saving ? <Spinner size="sm" /> : editingId ? t("contacts.common.saveChanges") : t("contacts.leads.add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Extracted per-row so useCanEditOwnership can be called normally — calling it once per item inside the parent's .map() would violate the Rules of Hooks the moment the lead count changes between renders. Same pattern as activities-section.tsx's ActivityRow. */
function LeadRow({ lead, onEdit }: { lead: Lead; onEdit: (lead: Lead) => void }) {
  const t = useT();
  const canEdit = useCanEditOwnership(lead.createdByUserId, { own: "leads.edit_own", others: "leads.edit_others" });

  return (
    <li className="flex items-center justify-between rounded-md border border-border-strong bg-surface px-3 py-2 text-[13px]">
      <div>
        <span className="font-medium text-on-surface">{lead.title ?? t("contacts.leads.untitled")}</span>
        <span className="text-on-surface-muted">
          {" "}
          · {formatMoney(lead.valueAmount, lead.valueCurrency)}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <Badge>{lead.stageName}</Badge>
        {canEdit && (
          <button
            type="button"
            aria-label={t("contacts.leads.editAria", { name: lead.title ?? t("contacts.leads.leadFallback") })}
            onClick={() => onEdit(lead)}
            className="text-on-surface-muted transition-colors hover:text-on-surface"
          >
            <Pencil size={14} />
          </button>
        )}
      </div>
    </li>
  );
}
