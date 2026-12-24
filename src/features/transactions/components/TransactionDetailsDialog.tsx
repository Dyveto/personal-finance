"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type {
  TransactionRow,
  TransactionCategorySummary,
} from "@/features/transactions/actions/transaction-actions";
import type { AccountRow } from "@/features/accounts/actions/account-actions";
import type { CategoryRow } from "@/features/categories/actions/category-actions";
import { formatMoneyCOP, roundMoney, subtractMoney } from "@/lib/finance/money";
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Calendar,
  CreditCard,
  FileText,
  Layers,
  Tag,
  Wallet,
  CheckCircle2,
  Clock,
} from "lucide-react";

interface TransactionDetailsDialogProps {
  transaction: TransactionRow | null;
  account?: AccountRow;
  destinationAccount?: AccountRow;
  category?: CategoryRow;
  categories?: Array<CategoryRow | TransactionCategorySummary>;
  onClose: () => void;
}

function formatBogotaDateTime(isoString: string | null | undefined): string {
  if (!isoString) return "No registrada";
  try {
    return new Intl.DateTimeFormat("es-CO", {
      timeZone: "America/Bogota",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(isoString));
  } catch {
    return isoString;
  }
}

/**
 * Modal flotante de detalles de transacción en modo estrictamente solo lectura.
 * En móviles utiliza animación rápida de caída vertical (tx-details-dialog-mobile).
 */
export function TransactionDetailsDialog({
  transaction,
  account,
  destinationAccount,
  category,
  categories,
  onClose,
}: TransactionDetailsDialogProps) {
  if (!transaction) return null;

  const assignedCategories: Array<{ id: string; name: string }> =
    categories && categories.length > 0
      ? categories
      : transaction.categories && transaction.categories.length > 0
        ? transaction.categories
        : category
          ? [category]
          : [];

  const isIncome = transaction.transaction_type === "income";
  const isTransfer = transaction.transaction_type === "transfer";
  const isCredit = account?.account_type === "credit_card";
  const hasGmf =
    Boolean(transaction.is_four_per_thousand_applied) &&
    Boolean(transaction.four_per_thousand_amount && transaction.four_per_thousand_amount > 0);
  const gmfAmountStr = hasGmf ? roundMoney(transaction.four_per_thousand_amount ?? 0) : "0.00";
  const totalAmountStr = roundMoney(transaction.amount);
  const baseAmountStr = hasGmf ? subtractMoney(totalAmountStr, gmfAmountStr) : totalAmountStr;

  return (
    <Dialog open={Boolean(transaction)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="tx-details-dialog-mobile w-[calc(100vw-1.5rem)] sm:max-w-lg max-h-[88dvh] overflow-y-auto overflow-x-hidden box-border bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] rounded-2xl shadow-[0_20px_60px_rgba(0,0,0,0.2)] dark:shadow-[0_20px_60px_rgba(0,0,0,0.65)] p-5 sm:p-6">
        <DialogHeader className="text-left space-y-2 pr-6">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${
                isIncome
                  ? "bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/25"
                  : isTransfer
                    ? "bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/25"
                    : "bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/25"
              }`}
            >
              {isIncome ? (
                <ArrowDownRight className="w-4 h-4" />
              ) : isTransfer ? (
                <ArrowLeftRight className="w-4 h-4" />
              ) : (
                <ArrowUpRight className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base sm:text-lg font-heading font-bold text-slate-900 dark:text-[#F8FAFC] leading-snug break-words">
                Detalle de Transacción
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500 dark:text-[#94A3B8]">
                Información completa en modo solo lectura
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          {/* Monto principal y descripción completa */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200 dark:border-white/[0.08] space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-[#94A3B8]">
              {isIncome
                ? "Ingreso registrado"
                : isTransfer
                  ? "Transferencia entre cuentas"
                  : "Gasto / Egreso registrado"}
            </p>
            <p
              className={`text-2xl sm:text-3xl font-heading font-extrabold tracking-tight ${
                isIncome
                  ? "text-[#10B981]"
                  : isTransfer
                    ? "text-sky-600 dark:text-sky-400"
                    : "text-slate-900 dark:text-[#F8FAFC]"
              }`}
            >
              {isIncome ? "+" : isTransfer ? "" : "-"}
              {formatMoneyCOP(totalAmountStr)}
            </p>
            <p className="text-sm font-heading font-semibold text-slate-800 dark:text-[#E2E8F0] break-words pt-1">
              {transaction.description}
            </p>
          </div>

          {/* Desglose de 4x1000 si aplica */}
          {hasGmf && (
            <div className="p-3.5 rounded-xl bg-amber-500/[0.07] border border-amber-500/25 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-600 dark:text-[#94A3B8]">Valor base:</span>
                <span className="font-heading font-semibold text-slate-900 dark:text-[#F8FAFC]">
                  {formatMoneyCOP(baseAmountStr)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-amber-700 dark:text-amber-300 font-medium">
                  Impuesto 4×1000 (0.4%):
                </span>
                <span className="font-heading font-bold text-amber-700 dark:text-[#D4AF37]">
                  +{formatMoneyCOP(gmfAmountStr)}
                </span>
              </div>
              <div className="pt-1.5 border-t border-amber-500/20 flex items-center justify-between font-bold">
                <span className="text-slate-900 dark:text-[#F8FAFC]">Total debitado:</span>
                <span className="font-heading text-slate-900 dark:text-[#F8FAFC]">
                  {formatMoneyCOP(totalAmountStr)}
                </span>
              </div>
            </div>
          )}

          {/* Metadatos clave */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0F19]/40 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] uppercase tracking-wider">
                <Calendar className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
                Fecha y hora (Bogotá)
              </span>
              <p className="font-semibold text-slate-900 dark:text-[#F8FAFC]">
                {transaction.transaction_date}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                Registrado: {formatBogotaDateTime(transaction.created_at)}
              </p>
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0F19]/40 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] uppercase tracking-wider">
                {isTransfer ? (
                  <ArrowLeftRight className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                ) : isCredit ? (
                  <CreditCard className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
                ) : (
                  <Wallet className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
                )}
                {isTransfer ? "Cuentas (Origen → Destino)" : "Cuenta"}
              </span>
              {isTransfer ? (
                <>
                  <p className="font-semibold text-slate-900 dark:text-[#F8FAFC] break-words">
                    {account?.name || "Cuenta origen"} → {destinationAccount?.name || "Cuenta destino"}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                    Origen: {account?.name || "N/D"} · Destino: {destinationAccount?.name || "N/D"}
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold text-slate-900 dark:text-[#F8FAFC] break-words">
                    {account?.name || "Cuenta desconocida"}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                    {isCredit
                      ? "Tarjeta de Crédito"
                      : account?.account_type === "cash"
                        ? "Efectivo"
                        : "Cuenta Bancaria"}
                  </p>
                </>
              )}
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0F19]/40 space-y-1.5">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] uppercase tracking-wider">
                <Tag className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
                {assignedCategories.length > 1 ? `Categorías (${assignedCategories.length})` : "Categoría"}
              </span>
              {assignedCategories.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {assignedCategories.map((cat, idx) => (
                    <span
                      key={cat.id}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold break-words ${
                        idx === 0 && assignedCategories.length > 1
                          ? "bg-amber-500/15 text-amber-700 dark:text-[#D4AF37] border border-amber-500/30"
                          : "bg-slate-100 dark:bg-white/[0.08] text-slate-800 dark:text-[#F8FAFC] border border-slate-200/80 dark:border-white/[0.08]"
                      }`}
                    >
                      <span>{cat.name}</span>
                      {idx === 0 && assignedCategories.length > 1 && (
                        <span className="text-[9px] uppercase tracking-wider opacity-80">
                          · Principal
                        </span>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="font-semibold text-slate-900 dark:text-[#F8FAFC]">Sin categoría</p>
              )}
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#0B0F19]/40 space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] uppercase tracking-wider">
                <Layers className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
                Tipo y estado
              </span>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    isIncome
                      ? "bg-[#10B981]/15 text-[#10B981]"
                      : isTransfer
                        ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                        : "bg-[#F43F5E]/15 text-[#F43F5E]"
                  }`}
                >
                  {isIncome ? "Ingreso" : isTransfer ? "Transferencia" : "Gasto"}
                </span>
                {transaction.is_reimbursement && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold uppercase">
                    Reembolsable / Trabajo
                  </span>
                )}
                {isCredit &&
                  (transaction.is_installment && transaction.installment_count > 1 ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-[#D4AF37] text-[10px] font-bold uppercase">
                      {transaction.installment_count} cuotas
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-white/[0.08] text-slate-700 dark:text-[#CBD5E1] text-[10px] font-semibold">
                      1 cuota
                    </span>
                  ))}
                {isCredit && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      transaction.is_paid
                        ? "bg-[#10B981]/15 text-emerald-700 dark:text-[#10B981]"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    {transaction.is_paid ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" /> Pagada
                      </>
                    ) : (
                      <>
                        <Clock className="w-3 h-3" /> Pendiente
                      </>
                    )}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Sección completa de Notas u observaciones */}
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-[#0B0F19]/40 space-y-1.5">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] uppercase tracking-wider">
              <FileText className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
              Notas u observaciones
            </span>
            {transaction.notes && transaction.notes.trim().length > 0 ? (
              <p className="text-xs sm:text-sm text-slate-800 dark:text-[#E2E8F0] whitespace-pre-wrap break-words leading-relaxed">
                {transaction.notes}
              </p>
            ) : (
              <p className="text-xs text-slate-400 dark:text-[#64748B] italic">
                Sin notas ni observaciones registradas para este movimiento.
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
