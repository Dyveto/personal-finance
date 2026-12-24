"use client";

import React, { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CopCurrencyInput } from "@/components/shared/CopCurrencyInput";
import type { AccountRow } from "@/features/accounts/actions/account-actions";
import type { AccountPocketRow } from "@/types/database.types";
import {
  createAccountPocket,
  updateAccountPocket,
  deleteAccountPocket,
} from "@/features/accounts/actions/pocket-actions";
import { addMoney, subtractMoney, roundMoney, formatMoneyCOP } from "@/lib/finance/money";
import { Loader2, PiggyBank, Plus, Trash2 } from "lucide-react";

interface AccountPocketsDialogProps {
  account: AccountRow | null;
  pockets: AccountPocketRow[];
  onClose: () => void;
  onChanged: (updatedPockets: AccountPocketRow[]) => void;
}

export function AccountPocketsDialog({
  account,
  pockets,
  onClose,
  onChanged,
}: AccountPocketsDialogProps) {
  const [name, setName] = useState("");
  const [allocatedAmount, setAllocatedAmount] = useState("");
  const [targetAmount, setTargetAmount] = useState("");
  const [editingPocketId, setEditingPocketId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!account) return null;

  const accountPockets = pockets.filter((p) => p.account_id === account.id && !p.is_archived);
  let totalAllocated = "0.00";
  for (const p of accountPockets) {
    totalAllocated = addMoney(totalAllocated, roundMoney(p.allocated_amount));
  }
  const freeBalance = subtractMoney(roundMoney(account.current_balance), totalAllocated);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!name.trim()) {
      setErrorMsg("Ingresa un nombre para el bolsillo.");
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await createAccountPocket({
        account_id: account.id,
        name: name.trim(),
        allocated_amount: parseFloat(allocatedAmount || "0") || 0,
        target_amount: targetAmount ? parseFloat(targetAmount) : null,
      });
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo crear el bolsillo.");
        return;
      }
      onChanged([...pockets, res.data]);
      setName("");
      setAllocatedAmount("");
      setTargetAmount("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveEdit = async (pocket: AccountPocketRow) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await updateAccountPocket({
        pocket_id: pocket.id,
        allocated_amount: parseFloat(editAmount || "0") || 0,
      });
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo actualizar el bolsillo.");
        return;
      }
      onChanged(pockets.map((p) => (p.id === pocket.id ? res.data : p)));
      setEditingPocketId(null);
      setEditAmount("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRelease = async (pocket: AccountPocketRow) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await updateAccountPocket({
        pocket_id: pocket.id,
        allocated_amount: 0,
      });
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo liberar el bolsillo.");
        return;
      }
      onChanged(pockets.map((p) => (p.id === pocket.id ? res.data : p)));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (pocketId: string) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await deleteAccountPocket(pocketId);
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo eliminar el bolsillo.");
        return;
      }
      onChanged(pockets.filter((p) => p.id !== pocketId));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={Boolean(account)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] sm:max-w-lg max-h-[88dvh] overflow-y-auto overflow-x-hidden box-border bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] rounded-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading font-bold flex items-center gap-2">
            <PiggyBank className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
            <span>Bolsillos de {account.name}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-500 dark:text-[#94A3B8]">
            Aparta dinero dentro de tu cuenta sin duplicar tu patrimonio total.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200 dark:border-white/[0.08] text-xs">
          <div>
            <span className="text-slate-500 dark:text-[#94A3B8] block">Disponible libre</span>
            <span className="text-base font-heading font-extrabold text-[#10B981]">
              {formatMoneyCOP(freeBalance)}
            </span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-[#94A3B8] block">Apartado en bolsillos</span>
            <span className="text-base font-heading font-extrabold text-amber-600 dark:text-[#D4AF37]">
              {formatMoneyCOP(totalAllocated)}
            </span>
          </div>
        </div>

        {errorMsg && (
          <p className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/25 rounded-xl p-2.5">
            {errorMsg}
          </p>
        )}

        <div className="space-y-2.5">
          {accountPockets.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-[#94A3B8] italic py-2">
              Aún no tienes bolsillos en esta cuenta.
            </p>
          ) : (
            accountPockets.map((pocket) => (
              <div
                key={pocket.id}
                className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0F19]/40 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-heading font-bold truncate">{pocket.name}</p>
                    <p className="text-xs text-slate-500 dark:text-[#94A3B8]">
                      Apartado: <span className="font-semibold text-slate-900 dark:text-[#F8FAFC]">{formatMoneyCOP(pocket.allocated_amount)}</span>
                      {pocket.target_amount ? ` / Meta: ${formatMoneyCOP(pocket.target_amount)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {Number(pocket.allocated_amount) > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isSubmitting}
                        onClick={() => handleRelease(pocket)}
                        className="h-7 px-2 text-xs text-emerald-600 dark:text-[#10B981] hover:bg-emerald-500/10 rounded-lg"
                      >
                        Liberar
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => {
                        setEditingPocketId(pocket.id);
                        setEditAmount(String(Math.round(Number(pocket.allocated_amount))));
                      }}
                      className="h-7 px-2 text-xs rounded-lg"
                    >
                      Ajustar
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => handleDelete(pocket.id)}
                      className="h-7 w-7 p-0 text-rose-500 hover:bg-rose-500/10 rounded-lg"
                      title="Liberar saldo y eliminar bolsillo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>

                {editingPocketId === pocket.id && (
                  <div className="flex items-center gap-2 pt-1">
                    <CopCurrencyInput
                      name={`edit-pocket-${pocket.id}`}
                      value={editAmount}
                      onValueChange={setEditAmount}
                      min={0}
                      placeholder="0"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => handleSaveEdit(pocket)}
                      className="rounded-xl text-xs bg-amber-600 text-white dark:bg-[#D4AF37] dark:text-slate-950"
                    >
                      Guardar
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleCreate} className="space-y-3 pt-2 border-t border-slate-200 dark:border-white/[0.08]">
          <p className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC] flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
            <span>Crear nuevo bolsillo</span>
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="pocket-name" className="text-xs">Nombre del bolsillo</Label>
            <Input
              id="pocket-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Impuestos, Viaje, Fondo de emergencia"
              className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1.5">
              <Label htmlFor="pocket-alloc" className="text-xs">Monto a apartar (COP)</Label>
              <CopCurrencyInput
                id="pocket-alloc"
                name="allocated_amount"
                value={allocatedAmount}
                onValueChange={setAllocatedAmount}
                min={0}
                placeholder="100.000"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pocket-target" className="text-xs">Meta opcional (COP)</Label>
              <CopCurrencyInput
                id="pocket-target"
                name="target_amount"
                value={targetAmount}
                onValueChange={setTargetAmount}
                min={0}
                placeholder="500.000"
              />
            </div>
          </div>
          <Button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950"
          >
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Crear Bolsillo"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
