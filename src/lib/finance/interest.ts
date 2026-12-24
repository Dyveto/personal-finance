import Decimal from "decimal.js";
import { roundMoney, addMoney, compareMoney } from "./money";
import type { CreditCardInterestMode } from "@/types/database.types";

export interface InterestEstimationInput {
  principalBalance: number | string;
  interestMode?: CreditCardInterestMode | null;
  /** Tasa declarada por el usuario en porcentaje (M.V. para `fixed_rate`, E.A. para `variable_ea`). */
  declaredRate?: number | string | null;
  /** Intereses reales facturados en el extracto al corte (COP). */
  billedInterestAmount?: number | string | null;
  /** Seguros / otros cargos facturados en el extracto al corte (COP). */
  billedInsuranceAmount?: number | string | null;
}

export interface InterestEstimationResult {
  mode: CreditCardInterestMode;
  effectiveMonthlyRatePercent: string;
  estimatedInterest: string;
  billedInterest: string;
  billedInsurance: string;
  totalFinancialCharges: string;
}

/**
 * Convierte una tasa Efectiva Anual (E.A. %) a su equivalente Mensual Vencida (M.V. %)
 * usando aritmética decimal precisa: ((1 + EA/100)^(1/12) - 1) * 100.
 */
export function convertEaToMonthlyRate(eaPercent: number | string): string {
  try {
    const ea = new Decimal(eaPercent);
    if (!ea.isFinite() || ea.lte(0)) return "0.0000";

    const annualFactor = new Decimal(1).plus(ea.div(100));
    const monthlyFactor = Decimal.pow(annualFactor, new Decimal(1).div(12));
    const monthlyPercent = monthlyFactor.minus(1).times(100);
    return monthlyPercent.toFixed(4, Decimal.ROUND_HALF_UP);
  } catch {
    return "0.0000";
  }
}

/**
 * Motor puro de estimación y conciliación de intereses configurables por tarjeta
 * (sin tasas hardcodeadas de bancos; depende exclusivamente de la configuración de la tarjeta
 * y de los valores facturados en el extracto).
 */
export function estimateMonthlyInterest(
  input: InterestEstimationInput
): InterestEstimationResult {
  const mode: CreditCardInterestMode = input.interestMode ?? "none";
  const principalStr = roundMoney(Math.max(0, Number(input.principalBalance ?? 0)));
  const billedInterestStr = roundMoney(Math.max(0, Number(input.billedInterestAmount ?? 0)));
  const billedInsuranceStr = roundMoney(Math.max(0, Number(input.billedInsuranceAmount ?? 0)));

  let effectiveMonthlyRatePercent = "0.0000";
  let estimatedInterest = "0.00";

  if (mode === "fixed_rate" && input.declaredRate !== null && input.declaredRate !== undefined) {
    const mv = new Decimal(Math.max(0, Number(input.declaredRate)));
    effectiveMonthlyRatePercent = mv.toFixed(4, Decimal.ROUND_HALF_UP);
    if (compareMoney(principalStr, "0.00") > 0 && mv.gt(0)) {
      estimatedInterest = new Decimal(principalStr)
        .times(mv.div(100))
        .toFixed(2, Decimal.ROUND_HALF_UP);
    }
  } else if (
    mode === "variable_ea" &&
    input.declaredRate !== null &&
    input.declaredRate !== undefined
  ) {
    effectiveMonthlyRatePercent = convertEaToMonthlyRate(input.declaredRate);
    const mv = new Decimal(effectiveMonthlyRatePercent);
    if (compareMoney(principalStr, "0.00") > 0 && mv.gt(0)) {
      estimatedInterest = new Decimal(principalStr)
        .times(mv.div(100))
        .toFixed(2, Decimal.ROUND_HALF_UP);
    }
  } else if (mode === "manual_per_statement") {
    estimatedInterest = billedInterestStr;
  }

  // Si ya hay intereses facturados al corte, prevalecen para conciliación; de lo contrario se usa la estimación
  const effectiveInterestForCharges =
    compareMoney(billedInterestStr, "0.00") > 0 ? billedInterestStr : estimatedInterest;

  const totalFinancialCharges = addMoney(effectiveInterestForCharges, billedInsuranceStr);

  return {
    mode,
    effectiveMonthlyRatePercent,
    estimatedInterest,
    billedInterest: billedInterestStr,
    billedInsurance: billedInsuranceStr,
    totalFinancialCharges,
  };
}
