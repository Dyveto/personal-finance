import { splitInstallments, roundMoney } from "@/lib/finance/money";
import {
  calculateStatementClosingDate,
  calculatePaymentDueDate,
  parseCivilDate,
  formatCivilDate,
  clampDayToMonth,
  addMonths,
} from "@/lib/finance/calendar";

export type InstallmentStatus = "settled_opening" | "pending";

export interface ProjectedInstallment {
  transactionId: string;
  accountId?: string;
  description: string;
  accountName: string;
  installmentNumber: number;
  totalInstallments: number;
  amount: string;
  closingDate: string;
  paymentDueDate: string;
  statementMonth: string; // "YYYY-MM"
  status?: InstallmentStatus;
  isHistoricalOpening?: boolean;
}

export interface MonthlyProjectionSummary {
  monthKey: string; // "YYYY-MM"
  monthLabel: string; // "Mar 2027"
  totalProjectedAmount: string;
  installments: ProjectedInstallment[];
}

export interface InstallmentDateCoherenceInput {
  transactionDate: string; // YYYY-MM-DD
  closingDay: number;
  paymentDueDay?: number;
  totalInstallments: number;
  paidInstallmentsCount: number;
  /** Fecha civil de referencia en America/Bogota (YYYY-MM-DD). */
  referenceDate?: string;
  /** Tolerancia en ciclos de facturación cerca del día de corte (default 1). */
  toleranceMonths?: number;
}

export interface InstallmentDateCoherenceResult {
  isCoherent: boolean;
  isFuturePurchaseWithPaid: boolean;
  warning: string | null;
  monthsSinceFirstClosing: number;
  toleranceMonths: number;
  firstClosingDate: string;
  pendingStatementMonths: string[];
  firstPendingStatementMonth: string | null;
  lastPendingStatementMonth: string | null;
}

function getTodayBogotaCivil(): string {
  try {
    return new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  } catch {
    const now = new Date();
    return formatCivilDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }
}

function diffMonths(fromYear: number, fromMonth: number, toYear: number, toMonth: number): number {
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

/**
 * Evalúa la coherencia entre la fecha de compra, el día de corte de la tarjeta
 * y la cantidad de cuotas ya pagadas (tolerancia razonable cerca del corte).
 * También retorna la lista exacta de meses de extracto afectados por cuotas pendientes.
 */
export function evaluateInstallmentDateCoherence(
  input: InstallmentDateCoherenceInput
): InstallmentDateCoherenceResult {
  const total = Math.max(1, input.totalInstallments || 1);
  const paidCount = Math.max(0, Math.min(total, input.paidInstallmentsCount || 0));
  const toleranceMonths = Math.max(0, input.toleranceMonths ?? 1);
  const referenceDate = input.referenceDate ?? getTodayBogotaCivil();

  const firstClosingDate = calculateStatementClosingDate(input.transactionDate, input.closingDay);
  const refClosingDate = calculateStatementClosingDate(referenceDate, input.closingDay);
  const firstParsed = parseCivilDate(firstClosingDate);
  const refParsed = parseCivilDate(refClosingDate);

  const monthsSinceFirstClosing = diffMonths(
    firstParsed.year,
    firstParsed.month,
    refParsed.year,
    refParsed.month
  );

  const isFuturePurchaseWithPaid = paidCount > 0 && input.transactionDate > referenceDate;
  const isIncoherentRecentDate =
    paidCount > 0 && !isFuturePurchaseWithPaid && monthsSinceFirstClosing + toleranceMonths < paidCount;

  // Meses de extracto que quedarían pendientes:
  // Si la compra ya inició con fecha reciente/incoherente, se anclan al ciclo actual de referencia
  // para evitar que cuotas 6/10..10/10 se proyecten desplazadas a meses lejanos.
  const pendingStatementMonths: string[] = [];
  const remainingCount = total - paidCount;
  const anchor = isIncoherentRecentDate ? refParsed : addMonths(firstParsed.year, firstParsed.month, paidCount);

  for (let i = 0; i < remainingCount; i++) {
    const { year, month } = addMonths(anchor.year, anchor.month, i);
    pendingStatementMonths.push(`${year}-${String(month).padStart(2, "0")}`);
  }

  let warning: string | null = null;
  if (isFuturePurchaseWithPaid) {
    warning = `La fecha de compra (${input.transactionDate}) es futura, por lo que no puede tener ${paidCount} cuota(s) ya pagada(s). Ajusta la fecha real de la compra antes de guardar.`;
  } else if (isIncoherentRecentDate) {
    const firstPending = pendingStatementMonths[0] ?? "";
    const lastPending = pendingStatementMonths[pendingStatementMonths.length - 1] ?? "";
    warning = `Indicaste ${paidCount} cuota(s) ya pagada(s), pero la fecha ${input.transactionDate} solo cubre ${Math.max(0, monthsSinceFirstClosing)} ciclo(s) frente al corte día ${input.closingDay}. Verifica la fecha real de compra: las cuotas ${paidCount + 1}/${total} a ${total}/${total} se proyectan para ${firstPending}${lastPending && lastPending !== firstPending ? ` → ${lastPending}` : ""}.`;
  }

  return {
    isCoherent: !isFuturePurchaseWithPaid && !isIncoherentRecentDate,
    isFuturePurchaseWithPaid,
    warning,
    monthsSinceFirstClosing,
    toleranceMonths,
    firstClosingDate,
    pendingStatementMonths,
    firstPendingStatementMonth: pendingStatementMonths[0] ?? null,
    lastPendingStatementMonth: pendingStatementMonths[pendingStatementMonths.length - 1] ?? null,
  };
}

/**
 * Genera la proyección mensual de cuotas para una compra en tarjeta de crédito.
 *
 * @param transaction Objeto con datos de la transacción diferida.
 * @param card Cuenta de tarjeta de crédito asociada con días de corte y pago.
 * @param options Opciones opcionales (ej. `referenceDate` para evitar desfase de cuotas avanzadas).
 * @returns Array de cuotas proyectadas mes a mes.
 */
export function projectTransactionInstallments(
  transaction: {
    id: string;
    account_id?: string;
    description: string;
    amount: number | string;
    transaction_date: string;
    is_installment: boolean;
    installment_count: number;
    paid_installments_count?: number;
  },
  card: {
    id?: string;
    name: string;
    closing_day: number;
    payment_due_day: number;
  },
  options?: {
    referenceDate?: string;
  }
): ProjectedInstallment[] {
  const count = transaction.installment_count || 1;
  const paidCount = Math.max(0, Math.min(count, transaction.paid_installments_count ?? 0));
  const amountStr = roundMoney(transaction.amount);

  // 1. Dividir las cuotas con exactitud decimal y conservación de centavos
  const installmentAmounts = splitInstallments(amountStr, count);

  // 2. Determinar la fecha de corte inicial a partir de la fecha de compra
  const firstClosingDate = calculateStatementClosingDate(
    transaction.transaction_date,
    card.closing_day
  );
  const { year: baseYear, month: baseMonth } = parseCivilDate(firstClosingDate);

  let anchorYear = baseYear;
  let anchorMonth = baseMonth;

  // Si se pasa referenceDate y existen cuotas ya pagadas con fecha reciente incoherente,
  // evitar proyectar cuotas pendientes (ej. 6/10..10/10) desplazadas a meses lejanos.
  if (paidCount > 0 && options?.referenceDate) {
    const refClosingDate = calculateStatementClosingDate(options.referenceDate, card.closing_day);
    const refParsed = parseCivilDate(refClosingDate);
    const monthsDiff = diffMonths(baseYear, baseMonth, refParsed.year, refParsed.month);
    if (monthsDiff + 1 < paidCount) {
      const shiftedTotalMonths = refParsed.year * 12 + (refParsed.month - 1) - paidCount;
      anchorYear = Math.floor(shiftedTotalMonths / 12);
      anchorMonth = (shiftedTotalMonths % 12) + 1;
    }
  }

  const projections: ProjectedInstallment[] = [];

  for (let i = 0; i < count; i++) {
    const { year: targetYear, month: targetMonth } = addMonths(anchorYear, anchorMonth, i);
    const targetDay = clampDayToMonth(targetYear, targetMonth, card.closing_day);
    const closingDate = formatCivilDate(targetYear, targetMonth, targetDay);
    const paymentDueDate = calculatePaymentDueDate(
      closingDate,
      card.closing_day,
      card.payment_due_day
    );
    const statementMonth = `${targetYear}-${String(targetMonth).padStart(2, "0")}`;
    const installmentNumber = i + 1;
    const isHistoricalOpening = installmentNumber <= paidCount;

    projections.push({
      transactionId: transaction.id,
      accountId: card.id || transaction.account_id,
      description: transaction.description,
      accountName: card.name,
      installmentNumber,
      totalInstallments: count,
      amount: installmentAmounts[i],
      closingDate,
      paymentDueDate,
      statementMonth,
      status: isHistoricalOpening ? "settled_opening" : "pending",
      isHistoricalOpening,
    });
  }

  return projections;
}

/**
 * Retorna únicamente las cuotas pendientes (excluyendo las cuotas históricas `settled_opening`
 * de deudas diferidas ya iniciadas).
 */
export function projectPendingInstallments(
  transaction: Parameters<typeof projectTransactionInstallments>[0],
  card: Parameters<typeof projectTransactionInstallments>[1],
  options?: Parameters<typeof projectTransactionInstallments>[2]
): ProjectedInstallment[] {
  return projectTransactionInstallments(transaction, card, options).filter(
    (p) => p.status !== "settled_opening"
  );
}
