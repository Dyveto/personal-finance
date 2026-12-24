import Decimal from "decimal.js";

/**
 * Utilidades puras para entradas monetarias en Pesos Colombianos (COP).
 * - Por defecto: sin centavos, formateo en vivo con separadores de miles `es-CO`.
 * - Modo opcional `allowDecimals`: permite una sola coma `,` como separador decimal (hasta 2 decimales).
 * - Incrementos/decrementos deterministas de 1.000 en 1.000 COP.
 */

export const COP_DEFAULT_STEP = 1000;

/**
 * Limpia una entrada permitiendo opcionalmente una única coma `,` como separador decimal
 * y un máximo de 2 decimales. Los puntos `.` se ignoran como separadores de miles.
 * Ej: `"1.500.000,90"` -> `"1500000,90"`, `"1500,5"` -> `"1500,5"`, `"1500,"` -> `"1500,"`.
 */
export function sanitizeCopDecimalInput(raw: string): string {
  if (!raw) return "";

  const cleaned = raw.replace(/[^\d,]/g, "");
  if (!cleaned) return "";

  const firstCommaIdx = cleaned.indexOf(",");
  if (firstCommaIdx === -1) {
    return cleaned.replace(/^0+(?=\d)/, "");
  }

  const rawInt = cleaned.slice(0, firstCommaIdx);
  const rawFrac = cleaned.slice(firstCommaIdx + 1).replace(/,/g, "").slice(0, 2);

  const intPart = rawInt ? rawInt.replace(/^0+(?=\d)/, "") : "0";
  return `${intPart},${rawFrac}`;
}

/**
 * Normaliza un valor inicial numérico o string (por ejemplo desde BD `1500000.52` o `1500000`)
 * a una cadena sin formato. Con `allowDecimals: true`, conserva hasta 2 decimales usando coma `,`.
 */
export function normalizeCopInitialValue(
  value: number | string | null | undefined,
  options?: { allowDecimals?: boolean }
): string {
  if (value === null || value === undefined || value === "") {
    return "";
  }

  const allowDecimals = options?.allowDecimals ?? false;

  if (allowDecimals) {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 0) return "";
      const dec = new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const fixed = dec.toFixed(2);
      const [intPart, fracPart] = fixed.split(".");
      if (fracPart === "00") return intPart;
      return `${intPart},${fracPart}`;
    }

    const trimmed = value.trim();
    if (!trimmed) return "";

    if (/^\d+\.\d{1,2}$/.test(trimmed)) {
      const dec = new Decimal(trimmed).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const fixed = dec.toFixed(2);
      const [intPart, fracPart] = fixed.split(".");
      if (fracPart === "00") return intPart;
      return `${intPart},${fracPart}`;
    }

    return sanitizeCopDecimalInput(trimmed);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return "";
    return String(Math.round(value));
  }

  const trimmed = value.trim();
  if (!trimmed) return "";

  // Si viene en formato canónico de BD con decimal (.00 o .xx), tomar parte entera redondeada
  if (/^\d+\.\d{1,2}$/.test(trimmed)) {
    return String(Math.round(Number(trimmed)));
  }

  return sanitizeCopIntegerInput(trimmed);
}

/**
 * Limpia cualquier carácter no numérico de la entrada del usuario,
 * rechazando/ignorando separadores de centavos (`.` o `,`).
 */
export function sanitizeCopIntegerInput(raw: string): string {
  if (!raw) return "";
  const digitsOnly = raw.replace(/\D/g, "");
  if (!digitsOnly) return "";

  // Evitar múltiples ceros iniciales ("000" -> "0", "0500" -> "500")
  const stripped = digitsOnly.replace(/^0+(?=\d)/, "");
  return stripped;
}

/**
 * Formatea una cadena de dígitos enteros con puntos de miles estilo colombiano (`es-CO`).
 * Ej: `"1500000"` -> `"1.500.000"`, `""` -> `""`.
 */
export function formatCopThousands(digits: string): string {
  if (!digits) return "";
  const clean = sanitizeCopIntegerInput(digits);
  if (!clean) return "";
  return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Formatea una cadena con posible coma decimal usando puntos de miles en la parte entera
 * y preservando la parte decimal (incluida una coma final mientras el usuario escribe).
 * Ej: `"1500000,9"` -> `"1.500.000,9"`, `"1500000,"` -> `"1.500.000,"`.
 */
export function formatCopThousandsDecimal(raw: string): string {
  if (!raw) return "";
  const clean = sanitizeCopDecimalInput(raw);
  if (!clean) return "";

  const commaIdx = clean.indexOf(",");
  if (commaIdx === -1) {
    return formatCopThousands(clean);
  }

  const intPart = clean.slice(0, commaIdx);
  const fracPart = clean.slice(commaIdx + 1);
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${formattedInt},${fracPart}`;
}

/**
 * Convierte una cadena COP con coma decimal opcional (`"1500000,90"` o `"1500000"`)
 * al formato decimal canónico de punto (`"1500000.90"`) usando Decimal.js.
 */
export function copDecimalStringToCanonical(raw: string): string {
  const clean = sanitizeCopDecimalInput(raw);
  if (!clean) return "";

  const normalized = clean.endsWith(",")
    ? clean.slice(0, -1)
    : clean.replace(",", ".");

  if (!normalized) return "";
  return new Decimal(normalized).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/**
 * Calcula el nuevo valor tras incrementar o decrementar en pasos de `1.000` (o `step`),
 * respetando los límites `min` y `max`. Si `allowDecimals` es `true`, conserva centavos exactos.
 */
export function stepCopAmount(
  currentDigits: string,
  direction: "up" | "down",
  options?: {
    step?: number;
    min?: number;
    max?: number;
    allowDecimals?: boolean;
  }
): string {
  const step = options?.step ?? COP_DEFAULT_STEP;
  const min = options?.min ?? 0;
  const max = options?.max;
  const allowDecimals = options?.allowDecimals ?? false;

  if (allowDecimals) {
    const clean = sanitizeCopDecimalInput(currentDigits);
    const currentStr = clean
      ? clean.endsWith(",")
        ? clean.slice(0, -1)
        : clean.replace(",", ".")
      : "0";
    const currentDec = new Decimal(currentStr || "0");
    let nextDec =
      direction === "up" ? currentDec.plus(step) : currentDec.minus(step);

    const minDec = new Decimal(min);
    if (nextDec.lt(minDec)) {
      nextDec = minDec;
    }
    if (max !== undefined && Number.isFinite(max)) {
      const maxDec = new Decimal(max).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      if (nextDec.gt(maxDec)) {
        nextDec = maxDec;
      }
    }
    if (nextDec.lt(0)) {
      nextDec = new Decimal(0);
    }

    const fixed = nextDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    const [intPart, fracPart] = fixed.split(".");
    if (fracPart === "00") return intPart;
    return `${intPart},${fracPart}`;
  }

  const clean = sanitizeCopIntegerInput(currentDigits);
  const current = clean ? parseInt(clean, 10) : 0;

  let next = direction === "up" ? current + step : current - step;
  if (next < min) {
    next = min;
  }
  if (max !== undefined && Number.isFinite(max) && next > max) {
    next = Math.floor(max);
  }

  return String(Math.max(0, next));
}
