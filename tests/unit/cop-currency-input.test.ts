import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  COP_DEFAULT_STEP,
  copDecimalStringToCanonical,
  formatCopThousands,
  formatCopThousandsDecimal,
  normalizeCopInitialValue,
  sanitizeCopDecimalInput,
  sanitizeCopIntegerInput,
  stepCopAmount,
} from "@/lib/finance/cop-input";
import {
  IntegerCopMoneySchema,
  NonNegativeIntegerCopMoneySchema,
  NonNegativeMoneySchema,
  PositiveMoneySchema,
} from "@/lib/validations/finance";

describe("COP Currency Input & Thousands Formatting (No Cents, Step 1.000)", () => {
  describe("Live formatting & decimal/cent blocking", () => {
    it("formats integer digit strings with es-CO dot thousands separators", () => {
      expect(formatCopThousands("0")).toBe("0");
      expect(formatCopThousands("500")).toBe("500");
      expect(formatCopThousands("1500")).toBe("1.500");
      expect(formatCopThousands("1500000")).toBe("1.500.000");
      expect(formatCopThousands("12345678")).toBe("12.345.678");
      expect(formatCopThousands("")).toBe("");
    });

    it("strips non-digit characters and blocks cent separators (. / ,)", () => {
      expect(sanitizeCopIntegerInput("1.500.000")).toBe("1500000");
      expect(sanitizeCopIntegerInput("$ 250.000")).toBe("250000");
      expect(sanitizeCopIntegerInput("000500")).toBe("500");
      expect(sanitizeCopIntegerInput("000")).toBe("0");
      expect(sanitizeCopIntegerInput("abc")).toBe("");
    });

    it("normalizes DB numeric/decimal initial values to integer COP strings without cents", () => {
      expect(normalizeCopInitialValue(1500000)).toBe("1500000");
      expect(normalizeCopInitialValue("1500000.00")).toBe("1500000");
      expect(normalizeCopInitialValue("12000.00")).toBe("12000");
      expect(normalizeCopInitialValue(0)).toBe("0");
      expect(normalizeCopInitialValue(null)).toBe("");
      expect(normalizeCopInitialValue("")).toBe("");
    });
  });

  describe("1.000 COP stepping (ArrowUp / ArrowDown & step buttons)", () => {
    it("uses 1000 as the default step", () => {
      expect(COP_DEFAULT_STEP).toBe(1000);
    });

    it("increments and decrements strictly by 1.000 COP", () => {
      expect(stepCopAmount("", "up")).toBe("1000");
      expect(stepCopAmount("1500", "up")).toBe("2500");
      expect(stepCopAmount("2500", "down")).toBe("1500");
      expect(stepCopAmount("500", "down", { min: 0 })).toBe("0");
    });

    it("respects min and max bounds when stepping", () => {
      expect(stepCopAmount("1000", "down", { min: 1000 })).toBe("1000");
      expect(stepCopAmount("49500", "up", { max: 50000 })).toBe("50000");
      expect(stepCopAmount("50000", "up", { max: 50000 })).toBe("50000");
    });
  });

  describe("Strict Zod integer COP schemas", () => {
    it("accepts integer COP amounts and formatted thousands without cents", () => {
      expect(IntegerCopMoneySchema.safeParse(1500000).success).toBe(true);
      expect(IntegerCopMoneySchema.safeParse("1.500.000").success).toBe(true);
      expect(NonNegativeIntegerCopMoneySchema.safeParse(0).success).toBe(true);
    });

    it("rejects cents/decimal values and invalid amounts", () => {
      expect(IntegerCopMoneySchema.safeParse(1500.5).success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse("1500,50").success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse(0).success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse(-1000).success).toBe(false);
      expect(NonNegativeIntegerCopMoneySchema.safeParse(100.25).success).toBe(false);
    });
  });

  describe("CopCurrencyInput component contract", () => {
    it("supports optional allowDecimals with decimal inputMode, >=16px mobile font-size, comma handling, and step 1.000", () => {
      const compPath = path.resolve(__dirname, "../../src/components/shared/CopCurrencyInput.tsx");
      const content = fs.readFileSync(compPath, "utf-8");

      expect(content).toContain("allowDecimals?: boolean");
      expect(content).toContain('inputMode={allowDecimals ? "decimal" : "numeric"}');
      expect(content).toContain("text-base md:text-xs");
      expect(content).toContain('e.key === "." || e.key === ","');
      expect(content).toContain('e.key === "ArrowUp"');
      expect(content).toContain('e.key === "ArrowDown"');
      expect(content).toContain("COP");
    });
  });

  describe("Optional comma decimal mode (allowDecimals) for account balances", () => {
    it("sanitizes comma decimal input allowing only one comma and up to 2 decimals", () => {
      expect(sanitizeCopDecimalInput("1.500.000,90")).toBe("1500000,90");
      expect(sanitizeCopDecimalInput("1500,52")).toBe("1500,52");
      expect(sanitizeCopDecimalInput("1500,529")).toBe("1500,52");
      expect(sanitizeCopDecimalInput("1500,,52")).toBe("1500,52");
      expect(sanitizeCopDecimalInput("1500,5,2")).toBe("1500,52");
      expect(sanitizeCopDecimalInput("1500,")).toBe("1500,");
      expect(sanitizeCopDecimalInput(",5")).toBe("0,5");
      expect(sanitizeCopDecimalInput("000500,9")).toBe("500,9");
      expect(sanitizeCopDecimalInput("000")).toBe("0");
      expect(sanitizeCopDecimalInput("abc")).toBe("");
    });

    it("formats integer part with thousands dots while preserving comma and cents", () => {
      expect(formatCopThousandsDecimal("1500000,90")).toBe("1.500.000,90");
      expect(formatCopThousandsDecimal("1500000,9")).toBe("1.500.000,9");
      expect(formatCopThousandsDecimal("1500000,")).toBe("1.500.000,");
      expect(formatCopThousandsDecimal("1500000")).toBe("1.500.000");
      expect(formatCopThousandsDecimal("0,52")).toBe("0,52");
    });

    it("normalizes DB numeric/decimal balances preserving .90 and .52 cents when allowDecimals is true", () => {
      expect(normalizeCopInitialValue(1500000.9, { allowDecimals: true })).toBe("1500000,90");
      expect(normalizeCopInitialValue("1500000.52", { allowDecimals: true })).toBe("1500000,52");
      expect(normalizeCopInitialValue("1500000.00", { allowDecimals: true })).toBe("1500000");
      expect(normalizeCopInitialValue("1.500.000,52", { allowDecimals: true })).toBe("1500000,52");
    });

    it("converts comma decimal strings to canonical dot format using Decimal.js", () => {
      expect(copDecimalStringToCanonical("1500000,90")).toBe("1500000.90");
      expect(copDecimalStringToCanonical("1500000,9")).toBe("1500000.90");
      expect(copDecimalStringToCanonical("1500000,52")).toBe("1500000.52");
      expect(copDecimalStringToCanonical("1500000,")).toBe("1500000.00");
      expect(copDecimalStringToCanonical("1500000")).toBe("1500000.00");
      expect(copDecimalStringToCanonical("")).toBe("");
    });

    it("steps by 1.000 in the integer part while preserving exact cents", () => {
      expect(stepCopAmount("1500,52", "up", { allowDecimals: true })).toBe("2500,52");
      expect(stepCopAmount("1500,52", "down", { allowDecimals: true })).toBe("500,52");
      expect(stepCopAmount("500,90", "down", { min: 0, allowDecimals: true })).toBe("0");
      expect(stepCopAmount("49500,52", "up", { max: 50000, allowDecimals: true })).toBe("50000");
    });

    it("preserves up to 2 decimal places and rejects > 2 decimals in NonNegativeMoneySchema", () => {
      const ok1 = NonNegativeMoneySchema.safeParse("1500000,90");
      expect(ok1.success).toBe(true);
      if (ok1.success) expect(ok1.data).toBe(1500000.9);

      const ok2 = NonNegativeMoneySchema.safeParse("1.500.000,52");
      expect(ok2.success).toBe(true);
      if (ok2.success) expect(ok2.data).toBe(1500000.52);

      expect(NonNegativeMoneySchema.safeParse("1500,523").success).toBe(false);
      expect(NonNegativeMoneySchema.safeParse("1500.523").success).toBe(false);
      expect(NonNegativeMoneySchema.safeParse("-100,50").success).toBe(false);
    });

    it("handles formatted COP decimal strings (171.224,17 and 1.792,90) and rejects > 2 decimals in PositiveMoneySchema", () => {
      expect(sanitizeCopDecimalInput("171.224,17")).toBe("171224,17");
      expect(formatCopThousandsDecimal("171224,17")).toBe("171.224,17");
      expect(normalizeCopInitialValue("171.224,17", { allowDecimals: true })).toBe("171224,17");
      expect(copDecimalStringToCanonical("171224,17")).toBe("171224.17");

      expect(sanitizeCopDecimalInput("1.792,90")).toBe("1792,90");
      expect(formatCopThousandsDecimal("1792,90")).toBe("1.792,90");
      expect(copDecimalStringToCanonical("1792,90")).toBe("1792.90");

      const pos1 = PositiveMoneySchema.safeParse("171.224,17");
      expect(pos1.success).toBe(true);
      if (pos1.success) expect(pos1.data).toBe(171224.17);

      const pos2 = PositiveMoneySchema.safeParse("1.792,90");
      expect(pos2.success).toBe(true);
      if (pos2.success) expect(pos2.data).toBe(1792.9);

      expect(PositiveMoneySchema.safeParse("171.224,179").success).toBe(false);
      expect(PositiveMoneySchema.safeParse("1792,901").success).toBe(false);
    });

    it("enables allowDecimals across AccountForm and TransactionForm monetary inputs", () => {
      const accountFormPath = path.resolve(
        __dirname,
        "../../src/features/accounts/components/AccountForm.tsx"
      );
      const txFormPath = path.resolve(
        __dirname,
        "../../src/features/transactions/components/TransactionForm.tsx"
      );
      const accountContent = fs.readFileSync(accountFormPath, "utf-8");
      const txContent = fs.readFileSync(txFormPath, "utf-8");

      const accountAllowMatches = accountContent.match(/\ballowDecimals\b/g) || [];
      expect(accountAllowMatches.length).toBeGreaterThanOrEqual(3);
      expect(accountContent).toContain("copDecimalStringToCanonical");

      expect(txContent).toContain("allowDecimals");
      expect(txContent).toContain("copDecimalStringToCanonical");
    });
  });
});
