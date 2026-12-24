import Decimal from "decimal.js";
import { roundMoney, addMoney, subtractMoney, compareMoney } from "./money";
import type { LoanInterestMode, LoanRow, LoanRepaymentRow } from "@/types/database.types";
import type { TransactionRow } from "@/features/transactions/actions/transaction-actions";

export interface LoanInterestEstimate {
  principalAmount: string;
  estimatedInterest: string;
  totalReceivable: string;
}

/**
 * Calcula el interés estimado de un préstamo por cobrar según modalidad configurada.
 * - `none`: 0.00
 * - `simple`: principal * (rate/100) * installments
 * - `fixed`: principal * (rate/100)
 */
export function calculateLoanInterestEstimate(input: {
  principalAmount: number | string;
  interestRate: number | string;
  interestMode: LoanInterestMode;
  totalInstallments?: number;
}): LoanInterestEstimate {
  const principalStr = roundMoney(Math.max(0, Number(input.principalAmount || 0)));
  const rate = new Decimal(Math.max(0, Number(input.interestRate || 0)));
  const installments = Math.max(1, input.totalInstallments ?? 1);

  let interestDec = new Decimal(0);
  if (input.interestMode === "simple" && rate.gt(0)) {
    interestDec = new Decimal(principalStr).times(rate.div(100)).times(installments);
  } else if (input.interestMode === "fixed" && rate.gt(0)) {
    interestDec = new Decimal(principalStr).times(rate.div(100));
  }

  const estimatedInterest = interestDec.toFixed(2, Decimal.ROUND_HALF_UP);
  const totalReceivable = addMoney(principalStr, estimatedInterest);

  return {
    principalAmount: principalStr,
    estimatedInterest,
    totalReceivable,
  };
}

/**
 * Distribuye un abono de préstamo entre capital pendiente (no-ingreso) e interés (ingreso real).
 */
export function splitLoanRepayment(input: {
  paymentAmount: number | string;
  remainingPrincipal: number | string;
}): { principalPaid: string; interestPaid: string; totalPaid: string } {
  const totalStr = roundMoney(Math.max(0, Number(input.paymentAmount || 0)));
  const remStr = roundMoney(Math.max(0, Number(input.remainingPrincipal || 0)));

  if (compareMoney(totalStr, "0.00") <= 0) {
    return { principalPaid: "0.00", interestPaid: "0.00", totalPaid: "0.00" };
  }

  if (compareMoney(totalStr, remStr) <= 0) {
    return {
      principalPaid: totalStr,
      interestPaid: "0.00",
      totalPaid: totalStr,
    };
  }

  const interestPaid = subtractMoney(totalStr, remStr);
  return {
    principalPaid: remStr,
    interestPaid,
    totalPaid: totalStr,
  };
}

export interface DashboardPeriodRecords {
  largestExpense: { amount: string; description: string; date: string } | null;
  mostExpensiveDay: { date: string; totalAmount: string } | null;
  zeroSpendDaysCount: number;
  averageExpensePerTx: string;
}

export interface DashboardFinancialMetrics {
  totalRealIncome: string;
  totalRealExpense: string;
  dailyAverageExpense: string;
  leftoverAmount: string;
  leftoverPercent: number;
  records: DashboardPeriodRecords;
  loansSummary: {
    totalReceivablePrincipal: string;
    activeLoansCount: number;
  };
  reimbursementsSummary: {
    reimbursableExpensesTotal: string;
    reimbursementsRecoveredTotal: string;
    pendingReimbursement: string;
    leftoverAfterPendingWork: string;
  };
}

/**
 * Determina si una transacción corresponde a ingreso o gasto real (excluyendo transferencias,
 * devoluciones no-ingreso y capital de préstamos por cobrar).
 */
export function isExcludedFromRealCashflow(
  tx: Pick<TransactionRow, "transaction_type" | "is_reimbursement" | "is_loan_principal">
): boolean {
  return (
    tx.transaction_type === "transfer" ||
    Boolean(tx.is_reimbursement) ||
    Boolean(tx.is_loan_principal)
  );
}

/**
 * Calcula métricas financieras del período para el Dashboard usando aritmética decimal exacta.
 */
export function calculateDashboardFinancialMetrics(input: {
  transactions: TransactionRow[];
  startDate: string;
  endDate: string;
  referenceDate?: string;
  loans?: LoanRow[];
  repayments?: LoanRepaymentRow[];
}): DashboardFinancialMetrics {
  const {
    transactions,
    startDate,
    endDate,
    referenceDate,
    loans = [],
    repayments = [],
  } = input;

  let totalRealIncome = "0.00";
  let totalRealExpense = "0.00";
  let reimbursableExpensesTotal = "0.00";
  let reimbursementsRecoveredTotal = "0.00";

  let largestExpense: { amount: string; description: string; date: string } | null = null;
  const dailyExpenseMap = new Map<string, string>();
  let realExpenseTxCount = 0;

  for (const tx of transactions) {
    if (tx.transaction_date < startDate || tx.transaction_date > endDate) {
      continue;
    }

    // Seguimiento separado de gastos reembolsables / devoluciones de trabajo
    if (tx.is_reimbursement) {
      const amtStr = roundMoney(tx.amount);
      if (tx.transaction_type === "expense") {
        reimbursableExpensesTotal = addMoney(reimbursableExpensesTotal, amtStr);
      } else if (tx.transaction_type === "income") {
        reimbursementsRecoveredTotal = addMoney(reimbursementsRecoveredTotal, amtStr);
      }
      continue;
    }

    // Transferencias y capital de préstamo: excluir principal, contar solo 4x1000 real si aplica
    if (tx.transaction_type === "transfer" || tx.is_loan_principal) {
      const gmf =
        tx.is_four_per_thousand_applied && tx.four_per_thousand_amount
          ? roundMoney(tx.four_per_thousand_amount)
          : "0.00";
      if (compareMoney(gmf, "0.00") > 0) {
        totalRealExpense = addMoney(totalRealExpense, gmf);
      }
      continue;
    }

    const amtStr = roundMoney(tx.amount);

    if (tx.transaction_type === "income") {
      totalRealIncome = addMoney(totalRealIncome, amtStr);
    } else if (tx.transaction_type === "expense") {
      totalRealExpense = addMoney(totalRealExpense, amtStr);
      realExpenseTxCount += 1;

      if (!largestExpense || compareMoney(amtStr, largestExpense.amount) > 0) {
        largestExpense = {
          amount: amtStr,
          description: tx.description,
          date: tx.transaction_date,
        };
      }

      const prevDay = dailyExpenseMap.get(tx.transaction_date) ?? "0.00";
      dailyExpenseMap.set(tx.transaction_date, addMoney(prevDay, amtStr));
    }
  }

  let mostExpensiveDay: { date: string; totalAmount: string } | null = null;
  for (const [date, totalAmount] of Array.from(dailyExpenseMap.entries())) {
    if (
      !mostExpensiveDay ||
      compareMoney(totalAmount, mostExpensiveDay.totalAmount) > 0 ||
      (compareMoney(totalAmount, mostExpensiveDay.totalAmount) === 0 &&
        date > mostExpensiveDay.date)
    ) {
      mostExpensiveDay = { date, totalAmount };
    }
  }

  const bogotaToday =
    referenceDate ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Bogota",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

  const effectiveEndDate = endDate > bogotaToday ? bogotaToday : endDate;
  const startMs = new Date(`${startDate}T00:00:00Z`).getTime();
  const effectiveEndMs = new Date(`${effectiveEndDate}T00:00:00Z`).getTime();
  const totalDays =
    Number.isFinite(startMs) && Number.isFinite(effectiveEndMs) && effectiveEndMs >= startMs
      ? Math.floor((effectiveEndMs - startMs) / 86400000) + 1
      : 0;

  let daysWithSpendInElapsed = 0;
  for (const date of Array.from(dailyExpenseMap.keys())) {
    if (date >= startDate && date <= effectiveEndDate) {
      daysWithSpendInElapsed += 1;
    }
  }
  const zeroSpendDaysCount = Math.max(0, totalDays - daysWithSpendInElapsed);

  const dailyAverageExpense =
    totalDays > 0
      ? new Decimal(totalRealExpense).div(totalDays).toFixed(2, Decimal.ROUND_HALF_UP)
      : "0.00";

  const averageExpensePerTx =
    realExpenseTxCount > 0
      ? new Decimal(totalRealExpense).div(realExpenseTxCount).toFixed(2, Decimal.ROUND_HALF_UP)
      : "0.00";

  const leftoverAmount = subtractMoney(totalRealIncome, totalRealExpense);
  const leftoverPercent =
    compareMoney(totalRealIncome, "0.00") > 0
      ? parseFloat(
          new Decimal(leftoverAmount)
            .div(new Decimal(totalRealIncome))
            .times(100)
            .toFixed(1, Decimal.ROUND_HALF_UP)
        )
      : 0;

  // Resumen "Te deben": capital pendiente de préstamos activos
  const principalPaidByLoan = new Map<string, string>();
  for (const rep of repayments) {
    const prev = principalPaidByLoan.get(rep.loan_id) ?? "0.00";
    principalPaidByLoan.set(rep.loan_id, addMoney(prev, roundMoney(rep.principal_paid)));
  }

  let totalReceivablePrincipal = "0.00";
  let activeLoansCount = 0;
  for (const loan of loans) {
    if (loan.status === "paid" || loan.status === "cancelled") continue;
    const paid = principalPaidByLoan.get(loan.id) ?? "0.00";
    const rem = subtractMoney(roundMoney(loan.principal_amount), paid);
    if (compareMoney(rem, "0.00") > 0) {
      totalReceivablePrincipal = addMoney(totalReceivablePrincipal, rem);
      activeLoansCount += 1;
    }
  }

  const rawPendingReimbursement = subtractMoney(
    reimbursableExpensesTotal,
    reimbursementsRecoveredTotal
  );
  const pendingReimbursement =
    compareMoney(rawPendingReimbursement, "0.00") > 0 ? rawPendingReimbursement : "0.00";
  const leftoverAfterPendingWork = subtractMoney(leftoverAmount, pendingReimbursement);

  return {
    totalRealIncome,
    totalRealExpense,
    dailyAverageExpense,
    leftoverAmount,
    leftoverPercent,
    records: {
      largestExpense,
      mostExpensiveDay,
      zeroSpendDaysCount,
      averageExpensePerTx,
    },
    loansSummary: {
      totalReceivablePrincipal,
      activeLoansCount,
    },
    reimbursementsSummary: {
      reimbursableExpensesTotal,
      reimbursementsRecoveredTotal,
      pendingReimbursement,
      leftoverAfterPendingWork,
    },
  };
}
