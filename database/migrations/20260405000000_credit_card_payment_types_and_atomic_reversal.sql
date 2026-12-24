-- ==============================================================================
-- MIGRATION: 20260405000000_credit_card_payment_types_and_atomic_reversal.sql
-- DESCRIPTION: Soporte de tipos de pago ampliados en extractos de tarjetas de
--              crédito (minimum, statement_total, full_debt, custom_payment),
--              trazabilidad de 4x1000 en el pago y función RPC para reversión
--              atómica con restauración de saldos en cuenta origen y tarjeta.
-- ==============================================================================

-- 1. Agregar columna opcional para registrar explícitamente el 4x1000 cobrado en el pago
ALTER TABLE public.credit_card_statements
  ADD COLUMN IF NOT EXISTS payment_four_per_thousand_amount NUMERIC(12,2) DEFAULT NULL;

ALTER TABLE public.credit_card_statements
  DROP CONSTRAINT IF EXISTS statements_payment_gmf_non_negative;

ALTER TABLE public.credit_card_statements
  ADD CONSTRAINT statements_payment_gmf_non_negative CHECK (
    payment_four_per_thousand_amount IS NULL OR payment_four_per_thousand_amount >= 0
  );

-- 2. Actualizar restricción CHECK de payment_type para soportar los nuevos tipos
--    manteniendo compatibilidad retroactiva con registros 'full' y 'custom'
ALTER TABLE public.credit_card_statements
  DROP CONSTRAINT IF EXISTS statements_payment_rules;

ALTER TABLE public.credit_card_statements
  ADD CONSTRAINT statements_payment_rules CHECK (
    (
      is_paid = TRUE
      AND paid_amount IS NOT NULL
      AND paid_amount > 0
      AND payment_type IS NOT NULL
      AND payment_type IN (
        'minimum',
        'statement_total',
        'full_debt',
        'custom_payment',
        'full',
        'custom'
      )
    )
    OR
    (
      is_paid = FALSE
      AND (paid_amount IS NULL OR paid_amount = 0)
      AND payment_type IS NULL
    )
  );

-- 3. Índice parcial para búsqueda rápida por transacción de pago vinculada
CREATE INDEX IF NOT EXISTS statements_payment_tx_idx
  ON public.credit_card_statements(user_id, payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;

-- 4. Función RPC transaccional (ACID) para revertir un pago de extracto de forma atómica
CREATE OR REPLACE FUNCTION public.revert_statement_payment_atomic(
  p_statement_id UUID
)
RETURNS public.credit_card_statements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_statement public.credit_card_statements%ROWTYPE;
  v_updated_statement public.credit_card_statements%ROWTYPE;
  v_payment_tx_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  -- Bloquear y verificar titularidad del extracto
  SELECT *
  INTO v_statement
  FROM public.credit_card_statements
  WHERE id = p_statement_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Statement not found or access denied';
  END IF;

  IF NOT v_statement.is_paid THEN
    RAISE EXCEPTION 'Statement is not marked as paid';
  END IF;

  v_payment_tx_id := v_statement.payment_transaction_id;

  -- Bloquear cuentas involucradas si existen
  PERFORM 1
  FROM public.accounts
  WHERE id = v_statement.account_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF v_statement.payment_account_id IS NOT NULL THEN
    PERFORM 1
    FROM public.accounts
    WHERE id = v_statement.payment_account_id
      AND user_id = v_user_id
    FOR UPDATE;
  END IF;

  -- Restablecer el extracto a pendiente (trg_statements_sync_balance restaura deuda en tarjeta)
  UPDATE public.credit_card_statements
  SET
    is_paid = FALSE,
    paid_at = NULL,
    paid_amount = NULL,
    payment_type = NULL,
    payment_account_id = NULL,
    payment_transaction_id = NULL,
    payment_four_per_thousand_amount = NULL,
    updated_at = NOW()
  WHERE id = p_statement_id
    AND user_id = v_user_id
  RETURNING * INTO v_updated_statement;

  -- Eliminar la transacción de egreso vinculada (trg_transactions_sync_balance devuelve base + 4x1000 a cuenta origen)
  IF v_payment_tx_id IS NOT NULL THEN
    DELETE FROM public.transactions
    WHERE id = v_payment_tx_id
      AND user_id = v_user_id;
  END IF;

  RETURN v_updated_statement;
END;
$$;

GRANT EXECUTE ON FUNCTION public.revert_statement_payment_atomic(UUID) TO authenticated;

-- Recargar la caché de esquemas de PostgREST
NOTIFY pgrst, 'reload schema';
