"use client";

import React from "react";
import Link from "next/link";
import {
  Briefcase,
  HandCoins,
  PiggyBank,
  Trophy,
  Wallet,
} from "lucide-react";
import { formatMoneyCOP } from "@/lib/finance/money";
import type { DashboardFinancialMetrics } from "@/lib/finance/loans-and-metrics";
import { Button } from "@/components/ui/button";

interface DashboardMetricsSummaryProps {
  metrics: DashboardFinancialMetrics;
  pocketsSummary?: {
    totalAllocated: string;
    freeAvailable: string;
    activePocketsCount: number;
  };
  onOpenLoans?: () => void;
  section?: "all" | "metrics" | "records" | "pockets";
}

/**
 * Tarjetas sobrias de métricas del período (sin emojis ni consejos genéricos).
 * Soporta renderizado por sección individual para personalización modular del Dashboard.
 */
export function DashboardMetricsSummary({
  metrics,
  pocketsSummary,
  onOpenLoans,
  section = "all",
}: DashboardMetricsSummaryProps) {
  const leftoverNum = parseFloat(metrics.leftoverAmount);
  const isPositiveLeftover = leftoverNum >= 0;

  const showMetrics = section === "all" || section === "metrics";
  const showRecords = section === "all" || section === "records";
  const showPockets = section === "all" || section === "pockets";

  const content = (
    <>
      {showMetrics && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {/* 1. Te quedó */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-[#94A3B8]">
              <span className="truncate">Te quedó</span>
              <PiggyBank
                className={`w-4 h-4 flex-shrink-0 ${
                  isPositiveLeftover ? "text-[#10B981]" : "text-[#F43F5E]"
                }`}
              />
            </div>
            <div className="flex items-baseline gap-2 flex-wrap">
              <p
                className={`text-xl font-heading font-extrabold break-words ${
                  isPositiveLeftover
                    ? "text-[#10B981]"
                    : "text-[#F43F5E]"
                }`}
              >
                {formatMoneyCOP(metrics.leftoverAmount)}
              </p>
              <span
                className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                  isPositiveLeftover
                    ? "bg-[#10B981]/15 text-[#10B981]"
                    : "bg-[#F43F5E]/15 text-[#F43F5E]"
                }`}
              >
                {metrics.leftoverPercent}%
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
              Balance neto real del período
            </p>
          </div>

          {/* 3. Te deben (Préstamos) */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-[#94A3B8]">
              <span className="truncate">Te deben</span>
              <HandCoins className="w-4 h-4 text-sky-600 dark:text-sky-400 flex-shrink-0" />
            </div>
            <p className="text-xl font-heading font-extrabold text-slate-900 dark:text-[#F8FAFC] break-words">
              {formatMoneyCOP(metrics.loansSummary.totalReceivablePrincipal)}
            </p>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                {metrics.loansSummary.activeLoansCount} préstamo(s) activo(s)
              </span>
              {onOpenLoans && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onOpenLoans}
                  className="h-6 px-2 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 rounded-lg"
                >
                  Gestionar
                </Button>
              )}
            </div>
          </div>

          {/* 3. Gastos reembolsables */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-500 dark:text-[#94A3B8]">
              <span className="truncate">Gastos reembolsables</span>
              <Briefcase className="w-4 h-4 text-amber-600 dark:text-[#D4AF37] flex-shrink-0" />
            </div>
            <p className="text-xl font-heading font-extrabold text-slate-900 dark:text-[#F8FAFC] break-words">
              {formatMoneyCOP(metrics.reimbursementsSummary.pendingReimbursement)}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
              Por reembolsar (recuperado: {formatMoneyCOP(metrics.reimbursementsSummary.reimbursementsRecoveredTotal)})
            </p>
          </div>
        </div>
      )}

      {/* Récords del período */}
      {showRecords && (
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] min-w-0">
          <div className="flex items-center gap-2 mb-3">
            <Trophy className="w-4 h-4 text-amber-600 dark:text-[#D4AF37] flex-shrink-0" />
            <h3 className="text-xs font-heading font-bold uppercase tracking-wider text-slate-700 dark:text-[#E2E8F0]">
              Récords del período
            </h3>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200/70 dark:border-white/[0.06] min-w-0">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                Gasto más grande
              </span>
              <span className="font-heading font-bold text-slate-900 dark:text-[#F8FAFC] break-words">
                {metrics.records.largestExpense
                  ? formatMoneyCOP(metrics.records.largestExpense.amount)
                  : "$0"}
              </span>
              {metrics.records.largestExpense && (
                <span className="text-[10px] text-slate-500 dark:text-[#94A3B8] block truncate">
                  {metrics.records.largestExpense.description}
                </span>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200/70 dark:border-white/[0.06] min-w-0">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                Día más caro
              </span>
              <span className="font-heading font-bold text-slate-900 dark:text-[#F8FAFC] break-words">
                {metrics.records.mostExpensiveDay
                  ? formatMoneyCOP(metrics.records.mostExpensiveDay.totalAmount)
                  : "$0"}
              </span>
              {metrics.records.mostExpensiveDay && (
                <span className="text-[10px] text-slate-500 dark:text-[#94A3B8] block">
                  {metrics.records.mostExpensiveDay.date}
                </span>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200/70 dark:border-white/[0.06] min-w-0">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                Días sin gastar
              </span>
              <span className="font-heading font-bold text-[#10B981]">
                {metrics.records.zeroSpendDaysCount} días
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200/70 dark:border-white/[0.06] min-w-0">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                Gasto promedio
              </span>
              <span className="font-heading font-bold text-slate-900 dark:text-[#F8FAFC] break-words">
                {formatMoneyCOP(metrics.records.averageExpensePerTx)}
              </span>
              <span className="text-[10px] text-slate-500 dark:text-[#94A3B8] block">
                Por movimiento real
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Resumen compacto de Bolsillos (sin inflar patrimonio) */}
      {showPockets && pocketsSummary && (
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 min-w-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center flex-shrink-0">
              <Wallet className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">
                Bolsillos en Cuentas ({pocketsSummary.activePocketsCount} activos)
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] break-words">
                Apartado: <span className="font-semibold text-amber-600 dark:text-[#D4AF37]">{formatMoneyCOP(pocketsSummary.totalAllocated)}</span> · Disponible libre: <span className="font-semibold text-[#10B981]">{formatMoneyCOP(pocketsSummary.freeAvailable)}</span>
              </p>
            </div>
          </div>
          <Link href="/accounts" className="shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="text-xs rounded-xl border-slate-200 dark:border-white/[0.1]"
            >
              Gestionar bolsillos
            </Button>
          </Link>
        </div>
      )}
    </>
  );

  if (section === "all") {
    return (
      <section aria-label="Métricas financieras del período" className="space-y-3">
        {content}
      </section>
    );
  }

  return content;
}
