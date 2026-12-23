import { describe, it, expect } from "vitest";
import {
  parseSmsTransaction,
  parseReceiptInput,
} from "@/lib/sms-transaction-parser";

describe("Fase 2: Parser extensible de comprobantes y bancos (Nequi, BBVA, Davivienda)", () => {
  const sampleAccounts = [
    { id: "acc-nequi", name: "Nequi Principal", lastFour: null },
    { id: "acc-bbva", name: "BBVA Ahorros *1234", lastFour: "1234" },
    { id: "acc-davi", name: "Davivienda *5678", lastFour: "5678" },
  ];

  it("parsea comprobante copiado de Nequi sin SMS (Envío realizado)", () => {
    const receipt = [
      "Comprobante Nequi",
      "¡Envío realizado!",
      "¿Cuánto?",
      "$ 85.000",
      "Para: Comercio Anónimo",
      "Fecha: 23 de diciembre de 2026",
      "Referencia: M998877",
    ].join("\n");

    const res = parseSmsTransaction(receipt, sampleAccounts);

    expect(res.detectedBank).toBe("Nequi");
    expect(res.detectedFormat).toBe("receipt");
    expect(res.type).toBe("expense");
    expect(res.amount).toBe("85000.00");
    expect(res.date).toBe("2026-12-23");
    expect(res.matchedAccountId).toBe("acc-nequi");
    expect(res.accountMatched).toBe(true);
    expect(res.confidence).toBe("high");
  });

  it("parsea notificaciones y transferencias de BBVA (egreso e ingreso)", () => {
    const outRes = parseSmsTransaction(
      "BBVA Colombia: Transferencia exitosa por $150.000 desde tu cuenta *1234 el 23/12/2026.",
      sampleAccounts
    );
    expect(outRes.detectedBank).toBe("BBVA");
    expect(outRes.type).toBe("expense");
    expect(outRes.amount).toBe("150000.00");
    expect(outRes.detectedAccountRef).toBe("*1234");
    expect(outRes.matchedAccountId).toBe("acc-bbva");
    expect(outRes.date).toBe("2026-12-23");

    const inRes = parseSmsTransaction(
      "BBVA: Abono recibido por $320.000 en tu cuenta el 23/12/2026.",
      sampleAccounts
    );
    expect(inRes.detectedBank).toBe("BBVA");
    expect(inRes.type).toBe("income");
    expect(inRes.amount).toBe("320000.00");
  });

  it("parsea comprobante Davivienda y notificación DaviPlata", () => {
    const daviRes = parseSmsTransaction(
      "Comprobante Davivienda\nCompra por $95.000 con tarjeta *5678\nFecha: 23/12/2026",
      sampleAccounts
    );
    expect(daviRes.detectedBank).toBe("Davivienda");
    expect(daviRes.detectedFormat).toBe("receipt");
    expect(daviRes.type).toBe("expense");
    expect(daviRes.amount).toBe("95000.00");
    expect(daviRes.matchedAccountId).toBe("acc-davi");

    const daviPlataIn = parseSmsTransaction(
      "DaviPlata: Recibiste $80.000 en tu DaviPlata el 23/12/2026.",
      sampleAccounts
    );
    expect(daviPlataIn.detectedBank).toBe("Davivienda");
    expect(daviPlataIn.type).toBe("income");
    expect(daviPlataIn.amount).toBe("80000.00");
  });

  it("maneja texto ambiguo o no soportado con fallback seguro sin lanzar errores", () => {
    const unknown = parseSmsTransaction("Hola, nos vemos mañana a las 3pm en la oficina.", sampleAccounts);

    expect(unknown.detectedBank).toBeNull();
    expect(unknown.amount).toBeNull();
    expect(unknown.type).toBeNull();
    expect(unknown.accountMatched).toBe(false);
    expect(unknown.confidence).toBe("none");
    expect(unknown.warnings.length).toBeGreaterThan(0);
  });

  it("parseReceiptInput soporta modo 'image_pending' con fallback seguro sin OCR externo", () => {
    const pending = parseReceiptInput({ mode: "image_pending" }, sampleAccounts);
    expect(pending.confidence).toBe("none");
    expect(pending.amount).toBeNull();
    expect(pending.warnings[0]).toContain("OCR");

    const textMode = parseReceiptInput(
      {
        mode: "text",
        rawText: "BBVA: Compra aprobada por $64.900 en Supermercado el 23/12/2026 *1234",
      },
      sampleAccounts
    );
    expect(textMode.detectedBank).toBe("BBVA");
    expect(textMode.type).toBe("expense");
    expect(textMode.amount).toBe("64900.00");
  });
});
