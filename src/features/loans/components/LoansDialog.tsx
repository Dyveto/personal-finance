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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CopCurrencyInput } from "@/components/shared/CopCurrencyInput";
import type { AccountRow } from "@/features/accounts/actions/account-actions";
import type { LoanInterestMode } from "@/types/database.types";
import {
  createLoan,
  recordLoanRepayment,
  revertLoanRepayment,
  deleteLoan,
  type LoanWithSummary,
} from "@/features/loans/actions/loan-actions";
import { formatMoneyCOP } from "@/lib/finance/money";
import { calculateLoanInterestEstimate } from "@/lib/finance/loans-and-metrics";
import { HandCoins, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";

interface LoansDialogProps {
  open: boolean;
  onClose: () => void;
  accounts: AccountRow[];
  initialLoans: LoanWithSummary[];
  onLoansChanged?: (loans: LoanWithSummary[]) => void;
}

export function LoansDialog({
  open,
  onClose,
  accounts,
  initialLoans,
  onLoansChanged,
}: LoansDialogProps) {
  const cashAndBankAccounts = accounts.filter(
    (a) => a.account_type !== "credit_card" && a.is_active !== false
  );

  const todayStr = new Date().toISOString().slice(0, 10);

  const [loans, setLoans] = useState<LoanWithSummary[]>(initialLoans);
  const [borrowerName, setBorrowerName] = useState("");
  const [accountId, setAccountId] = useState(cashAndBankAccounts[0]?.id || "");
  const [principalAmount, setPrincipalAmount] = useState("");
  const [interestMode, setInterestMode] = useState<LoanInterestMode>("none");
  const [interestRate, setInterestRate] = useState("0");
  const totalInstallments = 1;
  const [repayingLoanId, setRepayingLoanId] = useState<string | null>(null);
  const [repayAccountId, setRepayAccountId] = useState(cashAndBankAccounts[0]?.id || "");
  const [repayPrincipal, setRepayPrincipal] = useState("");
  const [repayInterest, setRepayInterest] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const estimate = calculateLoanInterestEstimate({
    principalAmount: parseFloat(principalAmount || "0") || 0,
    interestRate: parseFloat(interestRate || "0") || 0,
    interestMode,
    totalInstallments,
  });

  const handleCreateLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!borrowerName.trim() || !accountId || !principalAmount) {
      setErrorMsg("Completa titular, cuenta origen y monto.");
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await createLoan({
        account_id: accountId,
        borrower_name: borrowerName.trim(),
        principal_amount: parseFloat(principalAmount),
        interest_rate: parseFloat(interestRate || "0") || 0,
        interest_mode: interestMode,
        total_installments: totalInstallments,
        disbursement_date: todayStr,
      });
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo registrar el préstamo.");
        return;
      }
      const created: LoanWithSummary = {
        ...res.data,
        totalPrincipalPaid: "0.00",
        totalInterestPaid: "0.00",
        remainingPrincipal: String(res.data.principal_amount),
        estimatedInterest: estimate.estimatedInterest,
        totalReceivable: estimate.totalReceivable,
        repayments: [],
      };
      const next = [created, ...loans];
      setLoans(next);
      onLoansChanged?.(next);
      setBorrowerName("");
      setPrincipalAmount("");
      setInterestRate("0");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecordRepayment = async (loan: LoanWithSummary) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const pPaid = parseFloat(repayPrincipal || "0") || 0;
      const iPaid = parseFloat(repayInterest || "0") || 0;
      const res = await recordLoanRepayment({
        loan_id: loan.id,
        account_id: repayAccountId,
        principal_paid: pPaid,
        interest_paid: iPaid,
        payment_date: todayStr,
      });
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo registrar el abono.");
        return;
      }
      const next = loans.map((l) =>
        l.id === loan.id
          ? {
              ...l,
              status: res.data.updatedStatus,
              remainingPrincipal: String(
                Math.max(0, Number(l.remainingPrincipal) - pPaid)
              ),
              repayments: [res.data.repayment, ...l.repayments],
            }
          : l
      );
      setLoans(next);
      onLoansChanged?.(next);
      setRepayingLoanId(null);
      setRepayPrincipal("");
      setRepayInterest("");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRevertRepayment = async (loanId: string, repaymentId: string, principalPaid: number) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await revertLoanRepayment(repaymentId);
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo revertir el abono.");
        return;
      }
      const next = loans.map((l) =>
        l.id === loanId
          ? {
              ...l,
              status: res.data.updatedStatus,
              remainingPrincipal: String(Number(l.remainingPrincipal) + Number(principalPaid)),
              repayments: l.repayments.filter((r) => r.id !== repaymentId),
            }
          : l
      );
      setLoans(next);
      onLoansChanged?.(next);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteLoan = async (loanId: string) => {
    setErrorMsg(null);
    setIsSubmitting(true);
    try {
      const res = await deleteLoan(loanId);
      if (!res.success) {
        setErrorMsg(res.error || "No se pudo eliminar el préstamo.");
        return;
      }
      const next = loans.filter((l) => l.id !== loanId);
      setLoans(next);
      onLoansChanged?.(next);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] sm:max-w-2xl max-h-[88dvh] overflow-y-auto overflow-x-hidden box-border bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] rounded-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading font-bold flex items-center gap-2">
            <HandCoins className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <span>Préstamos por cobrar</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-500 dark:text-[#94A3B8]">
            Registra desembolsos sin inflar gastos reales y separa devoluciones de capital vs. intereses ganados.
          </DialogDescription>
        </DialogHeader>

        {errorMsg && (
          <p className="text-xs text-rose-500 bg-rose-500/10 border border-rose-500/25 rounded-xl p-2.5">
            {errorMsg}
          </p>
        )}

        <div className="space-y-2.5">
          {loans.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-[#94A3B8] italic">
              No tienes préstamos registrados.
            </p>
          ) : (
            loans.map((loan) => (
              <div
                key={loan.id}
                className="p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-[#0B0F19]/50 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-heading font-bold">{loan.borrower_name}</p>
                    <p className="text-xs text-slate-500 dark:text-[#94A3B8]">
                      Pendiente: <span className="font-bold text-slate-900 dark:text-[#F8FAFC]">{formatMoneyCOP(loan.remainingPrincipal)}</span> · Capital inicial: {formatMoneyCOP(loan.principal_amount)}
                      {loan.interest_mode !== "none" ? ` · Interés: ${loan.interest_rate}% (${loan.interest_mode})` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {loan.status !== "paid" && loan.status !== "cancelled" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setRepayingLoanId(loan.id)}
                        className="h-7 px-2.5 text-xs rounded-lg"
                      >
                        Registrar abono
                      </Button>
                    )}
                    {loan.repayments.length === 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isSubmitting}
                        onClick={() => handleDeleteLoan(loan.id)}
                        title="Eliminar y revertir préstamo"
                        className="h-7 w-7 p-0 text-rose-500 hover:bg-rose-500/10 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                {loan.repayments.length > 0 && (
                  <div className="pt-1.5 border-t border-slate-200/70 dark:border-white/[0.06] space-y-1">
                    {loan.repayments.map((rep) => (
                      <div
                        key={rep.id}
                        className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-[#94A3B8]"
                      >
                        <span>
                          {rep.payment_date}: Capital {formatMoneyCOP(rep.principal_paid)}
                          {Number(rep.interest_paid) > 0
                            ? ` + Interés ${formatMoneyCOP(rep.interest_paid)}`
                            : ""}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={isSubmitting}
                          onClick={() => handleRevertRepayment(loan.id, rep.id, rep.principal_paid)}
                          className="h-6 px-2 text-[11px] text-rose-500 hover:bg-rose-500/10 rounded-md flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Revertir</span>
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {repayingLoanId === loan.id && (
                  <div className="p-3 rounded-xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] space-y-2.5">
                    <div className="space-y-1">
                      <Label className="text-xs">Cuenta destino del cobro</Label>
                      <Select value={repayAccountId} onValueChange={setRepayAccountId}>
                        <SelectTrigger className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {cashAndBankAccounts.map((acc) => (
                            <SelectItem key={acc.id} value={acc.id} className="text-xs">
                              {acc.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <Label className="text-xs">Capital (no-ingreso COP)</Label>
                        <CopCurrencyInput
                          name={`repay-cap-${loan.id}`}
                          value={repayPrincipal}
                          onValueChange={setRepayPrincipal}
                          min={0}
                          placeholder="50.000"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Interés (ingreso real COP)</Label>
                        <CopCurrencyInput
                          name={`repay-int-${loan.id}`}
                          value={repayInterest}
                          onValueChange={setRepayInterest}
                          min={0}
                          placeholder="0"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setRepayingLoanId(null)}
                        className="text-xs"
                      >
                        Cancelar
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={isSubmitting}
                        onClick={() => handleRecordRepayment(loan)}
                        className="text-xs bg-[#10B981] hover:bg-emerald-600 text-white rounded-xl"
                      >
                        Guardar abono
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleCreateLoan} className="space-y-3 pt-2 border-t border-slate-200 dark:border-white/[0.08]">
          <p className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC] flex items-center gap-1.5">
            <Plus className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
            <span>Nuevo préstamo por cobrar</span>
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <Label htmlFor="loan-borrower" className="text-xs">Titular / Deudor</Label>
              <Input
                id="loan-borrower"
                value={borrowerName}
                onChange={(e) => setBorrowerName(e.target.value)}
                placeholder="Ej. Carlos Pérez"
                className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Cuenta origen del desembolso</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {cashAndBankAccounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id} className="text-xs">
                      {acc.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="space-y-1">
              <Label htmlFor="loan-principal" className="text-xs">Capital (COP)</Label>
              <CopCurrencyInput
                id="loan-principal"
                name="principal_amount"
                value={principalAmount}
                onValueChange={setPrincipalAmount}
                min={0}
                placeholder="200.000"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Modalidad interés</Label>
              <Select value={interestMode} onValueChange={(v) => setInterestMode(v as LoanInterestMode)}>
                <SelectTrigger className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-xs">Sin interés (0%)</SelectItem>
                  <SelectItem value="fixed" className="text-xs">Fijo total (%)</SelectItem>
                  <SelectItem value="simple" className="text-xs">Simple por cuota (%)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="loan-rate" className="text-xs">Tasa (%)</Label>
              <Input
                id="loan-rate"
                type="number"
                step="0.1"
                min="0"
                max="200"
                disabled={interestMode === "none"}
                value={interestRate}
                onChange={(e) => setInterestRate(e.target.value)}
                className="text-base md:text-xs bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>
          </div>

          {interestMode !== "none" && Number(principalAmount || 0) > 0 && (
            <p className="text-[11px] text-slate-600 dark:text-[#94A3B8]">
              Interés estimado: <strong>{formatMoneyCOP(estimate.estimatedInterest)}</strong> · Total por cobrar: <strong>{formatMoneyCOP(estimate.totalReceivable)}</strong>
            </p>
          )}

          <Button
            type="submit"
            disabled={isSubmitting}
            className="w-full rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white"
          >
            {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : "Registrar Préstamo"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
