import Decimal from "decimal.js";
import {
  roundMoney,
  addMoney,
  subtractMoney,
  compareMoney,
} from "./money";
import {
  evaluateManagementFee,
} from "./management-fee";
import type { ManagementFeeType } from "@/types/database.types";
import type { ProjectedInstallment } from "./projections";

export interface StatementPaymentCalculationInput {
  /**
   * Suma total de las cuotas diferidas y consumos activos del extracto del período en COP.
   */
  periodInstallmentsTotal: number | string;
  /**
   * Saldo total adeudado acumulado en la tarjeta de crédito en COP (card.current_balance).
   */
  totalCardDebt: number | string;
  /**
   * Valor base configurado de cuota de manejo en COP.
   */
  managementFeeAmount?: number | string | null;
  /**
   * Modalidad de cuota de manejo de la tarjeta.
   */
  managementFeeType?: ManagementFeeType | null;
  /**
   * Indica si se registraron compras o saldo en el período para evaluación de cuota de manejo.
   */
  hasUsageInPeriod?: boolean;
}

export interface StatementPaymentCalculationResult {
  /**
   * Monto del pago mínimo sugerido en COP (cuotas del mes + cuota de manejo si aplica, topado a la deuda total).
   */
  minimumPayment: string;
  /**
   * Monto del pago total del extracto del mes en COP (compras a 1 cuota + cuotas del mes + cuota de manejo si aplica, topado a la deuda total).
   */
  statementTotalPayment: string;
  /**
   * Monto de la deuda total acumulada de la tarjeta en COP.
   */
  fullDebtPayment: string;
  /**
   * Alias de compatibilidad para deuda total / pago total en COP.
   */
  fullPayment: string;
  /**
   * Monto máximo permitido para cualquier pago (igual a la deuda total de la tarjeta).
   */
  maxAllowedPayment: string;
  /**
   * Monto de cuota de manejo aplicada e incluida en el cálculo en COP.
   */
  managementFeeApplied: string;
  /**
   * Indica si la cuota de manejo aplicó en este período.
   */
  managementFeeIncluded: boolean;
  /**
   * Razón de la cuota de manejo para visualización o auditoría.
   */
  managementFeeReason: string;
  /**
   * Indica si la tarjeta tiene saldo adeudado (> 0).
   */
  hasDebt: boolean;
}

/**
 * Calcula con precisión decimal estricta en COP las opciones de pago para un extracto de tarjeta:
 * 1. Pago mínimo: cuotas del mes (incluidas compras a 1 cuota) + cuota de manejo aplicable (topado a la deuda total).
 * 2. Total del mes (`statementTotalPayment`): total del extracto del período + cuota de manejo (topado a la deuda total).
 * 3. Deuda total (`fullDebtPayment` / `fullPayment`): deuda total acumulada de la tarjeta.
 * 4. Máximo permitido: nunca puede superar la deuda total acumulada de la tarjeta.
 */
export function calculateStatementPaymentOptions(
  input: StatementPaymentCalculationInput
): StatementPaymentCalculationResult {
  const cardDebt = roundMoney(Math.max(0, Number(input.totalCardDebt ?? 0)));
  const installmentsTotal = roundMoney(Math.max(0, Number(input.periodInstallmentsTotal ?? 0)));
  const hasDebt = compareMoney(cardDebt, "0.00") > 0;

  // 1. Evaluar si aplica cuota de manejo
  let feeApplied = "0.00";
  let feeIncluded = false;
  let feeReason = "Sin cuota de manejo";

  if (input.managementFeeType && input.managementFeeAmount !== undefined && input.managementFeeAmount !== null) {
    const feeEval = evaluateManagementFee({
      feeAmount: input.managementFeeAmount,
      feeType: input.managementFeeType,
      hasUsageInPeriod: input.hasUsageInPeriod ?? true,
    });
    if (feeEval.applies) {
      feeApplied = feeEval.calculatedFee;
      feeIncluded = true;
      feeReason = feeEval.reason;
    } else {
      feeReason = feeEval.reason;
    }
  }

  // 2. Calcular pago mínimo y total del mes: cuotas del mes + cuota de manejo aplicada
  const rawMinimum = addMoney(installmentsTotal, feeApplied);

  // El pago mínimo y el total del mes nunca pueden exceder la deuda total de la tarjeta
  let minimumPayment: string;
  let statementTotalPayment: string;
  if (!hasDebt) {
    minimumPayment = "0.00";
    statementTotalPayment = "0.00";
  } else if (compareMoney(rawMinimum, cardDebt) > 0) {
    minimumPayment = cardDebt;
    statementTotalPayment = cardDebt;
  } else if (compareMoney(rawMinimum, "0.00") <= 0) {
    // Tarjeta sin cuotas en el mes pero con saldo pendiente acumulado
    minimumPayment = cardDebt;
    statementTotalPayment = cardDebt;
  } else {
    minimumPayment = rawMinimum;
    statementTotalPayment = rawMinimum;
  }

  return {
    minimumPayment,
    statementTotalPayment,
    fullDebtPayment: cardDebt,
    fullPayment: cardDebt,
    maxAllowedPayment: cardDebt,
    managementFeeApplied: feeApplied,
    managementFeeIncluded: feeIncluded,
    managementFeeReason: feeReason,
    hasDebt,
  };
}

/**
 * Valida si un monto personalizado es legal:
 * - Debe ser > 0.
 * - Debe ser <= deuda total de la tarjeta.
 */
export function validateCustomPaymentAmount(
  amount: number | string,
  totalCardDebt: number | string
): { isValid: boolean; error?: string; normalizedAmount: string } {
  const amountStr = roundMoney(amount);
  const debtStr = roundMoney(Math.max(0, Number(totalCardDebt ?? 0)));

  if (compareMoney(amountStr, "0.00") <= 0) {
    return {
      isValid: false,
      error: "El monto a pagar debe ser mayor a 0 COP.",
      normalizedAmount: "0.00",
    };
  }

  if (compareMoney(amountStr, debtStr) > 0) {
    return {
      isValid: false,
      error: `El monto no puede superar la deuda total de la tarjeta (${debtStr} COP).`,
      normalizedAmount: amountStr,
    };
  }

  return {
    isValid: true,
    normalizedAmount: amountStr,
  };
}

export interface CustomPaymentAllocationCandidate {
  id: string;
  amount: number | string;
  transaction_date: string;
  is_installment: boolean;
  installment_count: number;
}

/**
 * Asigna un abono personalizado (`custom_payment`) de forma determinista sin marcar
 * como pagadas cuotas o compras cubiertas solo parcialmente:
 * Orden de prelación:
 * 1. Cuota de manejo del período (si aplica).
 * 2. Compras a 1 cuota del período (de más antigua a más reciente).
 * 3. Últimas cuotas de compras diferidas del período (de más antigua a más reciente).
 */
export function allocateCustomPaymentDeterministically(input: {
  customAmount: number | string;
  managementFeeApplied?: number | string;
  candidates: CustomPaymentAllocationCandidate[];
}): { coveredTransactionIds: string[]; remainingBudget: string } {
  let budget = roundMoney(Math.max(0, Number(input.customAmount ?? 0)));
  const fee = roundMoney(Math.max(0, Number(input.managementFeeApplied ?? 0)));

  if (compareMoney(fee, "0.00") > 0) {
    if (compareMoney(budget, fee) >= 0) {
      budget = subtractMoney(budget, fee);
    } else {
      return { coveredTransactionIds: [], remainingBudget: "0.00" };
    }
  }

  const sorted = [...input.candidates].sort((a, b) => {
    const aIsOne = !a.is_installment || a.installment_count <= 1 ? 0 : 1;
    const bIsOne = !b.is_installment || b.installment_count <= 1 ? 0 : 1;
    if (aIsOne !== bIsOne) return aIsOne - bIsOne;
    return a.transaction_date.localeCompare(b.transaction_date);
  });

  const coveredTransactionIds: string[] = [];
  for (const tx of sorted) {
    const txAmount = roundMoney(tx.amount);
    if (compareMoney(txAmount, "0.00") <= 0) continue;
    if (compareMoney(budget, txAmount) >= 0) {
      coveredTransactionIds.push(tx.id);
      budget = subtractMoney(budget, txAmount);
    }
  }

  return {
    coveredTransactionIds,
    remainingBudget: budget,
  };
}

export interface StatementCycleCardInfo {
  id: string;
  name: string;
  management_fee?: number | string | null;
  management_fee_type?: ManagementFeeType | string | null;
  is_active?: boolean;
}

export interface StatementCycleSummary {
  key: string;
  month: string;
  accountId: string;
  accountName: string;
  installmentsSubtotal: string;
  managementFeeAmount: string;
  managementFeeIncluded: boolean;
  managementFeeReason: string;
  totalAmount: string;
  items: ProjectedInstallment[];
}

/**
 * Construye de forma idempotente los resúmenes de extracto por (tarjeta, mes de corte),
 * integrando las compras/cuotas del ciclo más la cuota de manejo correspondiente
 * sin duplicarla al recalcular el corte.
 */
export function buildStatementCycleSummaries(input: {
  projections: ProjectedInstallment[];
  creditCards: StatementCycleCardInfo[];
  currentStatementMonth?: string;
}): StatementCycleSummary[] {
  const map = new Map<
    string,
    {
      key: string;
      month: string;
      accountId: string;
      accountName: string;
      installmentsSubtotal: string;
      items: ProjectedInstallment[];
    }
  >();

  for (const proj of input.projections) {
    const accountId = proj.accountId || "default";
    const key = `${accountId}_${proj.statementMonth}`;
    const amtStr = roundMoney(proj.amount);

    const existing = map.get(key);
    if (existing) {
      existing.installmentsSubtotal = addMoney(existing.installmentsSubtotal, amtStr);
      existing.items.push(proj);
    } else {
      map.set(key, {
        key,
        month: proj.statementMonth,
        accountId,
        accountName: proj.accountName,
        installmentsSubtotal: amtStr,
        items: [proj],
      });
    }
  }

  // Asegurar visibilidad de cuota de manejo en el ciclo actual cuando aplica sin compras
  if (input.currentStatementMonth) {
    for (const card of input.creditCards) {
      if (card.is_active === false) continue;
      const feeNum = Number(card.management_fee ?? 0);
      if (feeNum <= 0) continue;
      if (
        card.management_fee_type === "fixed_monthly" ||
        card.management_fee_type === "exempt_if_used"
      ) {
        const key = `${card.id}_${input.currentStatementMonth}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            month: input.currentStatementMonth,
            accountId: card.id,
            accountName: card.name,
            installmentsSubtotal: "0.00",
            items: [],
          });
        }
      }
    }
  }

  const cardsMap = new Map(input.creditCards.map((c) => [c.id, c]));
  const summaries: StatementCycleSummary[] = [];

  for (const group of Array.from(map.values())) {
    const card = cardsMap.get(group.accountId);
    const hasUsageInPeriod = group.items.length > 0;
    const feeEval =
      card && card.management_fee_type && card.management_fee !== undefined && card.management_fee !== null
        ? evaluateManagementFee({
            feeAmount: card.management_fee,
            feeType: card.management_fee_type as ManagementFeeType,
            hasUsageInPeriod,
          })
        : {
            applies: false,
            calculatedFee: "0.00",
            feeType: "exempt" as ManagementFeeType,
            reason: "Sin cuota de manejo configurada.",
          };

    const managementFeeAmount = feeEval.applies ? feeEval.calculatedFee : "0.00";
    const totalAmount = addMoney(group.installmentsSubtotal, managementFeeAmount);

    summaries.push({
      key: group.key,
      month: group.month,
      accountId: group.accountId,
      accountName: group.accountName,
      installmentsSubtotal: group.installmentsSubtotal,
      managementFeeAmount,
      managementFeeIncluded: feeEval.applies,
      managementFeeReason: feeEval.reason,
      totalAmount,
      items: group.items,
    });
  }

  return summaries.sort((a, b) => a.month.localeCompare(b.month));
}

export interface StatementBalanceStatus {
  totalAmount: string;
  paidAmount: string;
  remainingAmount: string;
  isFullyPaid: boolean;
  isPartiallyPaid: boolean;
  isPending: boolean;
}

/**
 * Calcula con precisión decimal (`Decimal.js`, `NUMERIC(12,2)`) el estado real
 * y el saldo restante de un extracto de tarjeta de crédito.
 * Un extracto con pago parcial (`0 < paid < total` y `isPaid === false`)
 * conserva `isPending = true` e `isPartiallyPaid = true` con su remanente exacto.
 */
export function calculateStatementBalanceStatus(input: {
  totalAmount: number | string | null | undefined;
  paidAmount: number | string | null | undefined;
  isPaid?: boolean | null;
}): StatementBalanceStatus {
  const totalDec = new Decimal(roundMoney(input.totalAmount ?? 0)).toDecimalPlaces(
    2,
    Decimal.ROUND_HALF_UP
  );
  const paidDec = Decimal.max(
    0,
    new Decimal(roundMoney(input.paidAmount ?? 0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
  );
  const effectivePaidDec =
    Boolean(input.isPaid) && paidDec.eq(0) && totalDec.gt(0) ? totalDec : paidDec;
  const remainingDec = Decimal.max(0, totalDec.minus(effectivePaidDec)).toDecimalPlaces(
    2,
    Decimal.ROUND_HALF_UP
  );

  const isFullyPaid =
    Boolean(input.isPaid) || (totalDec.gt(0) && effectivePaidDec.gte(totalDec));
  const isPartiallyPaid = !isFullyPaid && effectivePaidDec.gt(0) && remainingDec.gt(0);

  return {
    totalAmount: totalDec.toFixed(2),
    paidAmount: effectivePaidDec.toFixed(2),
    remainingAmount: isFullyPaid ? "0.00" : remainingDec.toFixed(2),
    isFullyPaid,
    isPartiallyPaid,
    isPending: !isFullyPaid,
  };
}

export interface EffectiveCardDebtStatement {
  closing_date: string;
  total_amount: number | string;
  installments_amount?: number | string | null;
  management_fee_amount?: number | string | null;
  paid_amount?: number | string | null;
  is_paid: boolean;
}

/**
 * Calcula con precisión decimal (`Decimal.js`) el saldo adeudado efectivo de una tarjeta:
 * - Antes del corte (`todayDate < closing_date`): no suma cuota de manejo proyectada no facturada.
 * - Después del corte (`todayDate >= closing_date`) con extracto abierto y `management_fee_amount > 0`:
 *   garantiza reflejar el total real exigible sin duplicar la cuota si ya está en `current_balance`.
 */
export function calculateEffectiveCardDebt(input: {
  cardCurrentBalance: number | string;
  statements: EffectiveCardDebtStatement[];
  todayDate: string; // YYYY-MM-DD en America/Bogota
}): {
  effectiveDebt: string;
  includedUnpostedFee: string;
} {
  const baseDebtDec = Decimal.max(
    0,
    new Decimal(roundMoney(input.cardCurrentBalance ?? 0)).toDecimalPlaces(
      2,
      Decimal.ROUND_HALF_UP
    )
  );

  let unpostedFeeDec = new Decimal(0);

  for (const stmt of input.statements) {
    if (stmt.is_paid) continue;
    // Regla pre-corte: si hoy es anterior al corte, no sumar cuota proyectada no facturada
    if (input.todayDate < stmt.closing_date) continue;

    const feeDec = Decimal.max(
      0,
      new Decimal(roundMoney(stmt.management_fee_amount ?? 0)).toDecimalPlaces(
        2,
        Decimal.ROUND_HALF_UP
      )
    );
    if (feeDec.lte(0)) continue;

    const stmtStatus = calculateStatementBalanceStatus({
      totalAmount: stmt.total_amount,
      paidAmount: stmt.paid_amount,
      isPaid: stmt.is_paid,
    });
    const remainingDec = new Decimal(stmtStatus.remainingAmount);

    // Solo sumar la cuota faltante si el saldo actual de la cuenta es menor al remanente exigible
    // (evita duplicar la cuota cuando ya existe como transacción en `accounts.current_balance`).
    if (baseDebtDec.lt(remainingDec)) {
      const missingDec = remainingDec.minus(baseDebtDec);
      const feeToAdd = Decimal.min(feeDec, missingDec);
      unpostedFeeDec = unpostedFeeDec.plus(feeToAdd);
    }
  }

  return {
    effectiveDebt: baseDebtDec.plus(unpostedFeeDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    includedUnpostedFee: unpostedFeeDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
  };
}
