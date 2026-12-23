-- ==============================================================================
-- MIGRATION: 20260404000000_atomic_update_transaction.sql
-- DESCRIPTION: Función RPC transaccional (ACID) para actualizar transacciones
--              y sincronizar de forma atómica los saldos de la cuenta original
--              y la cuenta destino, verificando estrictamente titularidad RLS.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.update_transaction_atomic(
  p_transaction_id UUID,
  p_account_id UUID,
  p_category_id UUID,
  p_description TEXT,
  p_amount NUMERIC(12,2),
  p_transaction_type TEXT,
  p_transaction_date DATE,
  p_installment_count INTEGER,
  p_is_installment BOOLEAN,
  p_is_paid BOOLEAN,
  p_four_per_thousand_amount NUMERIC(12,2),
  p_is_four_per_thousand_applied BOOLEAN,
  p_notes TEXT
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_existing_tx public.transactions%ROWTYPE;
  v_target_account RECORD;
  v_updated_tx public.transactions%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  -- 1. Bloquear y verificar pertenencia de la transacción existente
  SELECT *
  INTO v_existing_tx
  FROM public.transactions
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found or access denied';
  END IF;

  -- 2. Bloquear y verificar pertenencia de la cuenta destino
  SELECT id, account_type, is_active
  INTO v_target_account
  FROM public.accounts
  WHERE id = p_account_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found or access denied';
  END IF;

  IF NOT v_target_account.is_active THEN
    RAISE EXCEPTION 'Target account is inactive';
  END IF;

  IF v_target_account.account_type = 'credit_card' AND p_transaction_type = 'income' THEN
    RAISE EXCEPTION 'Income transactions cannot be assigned to a credit card';
  END IF;

  -- 3. Si cambia de cuenta, bloquear también la cuenta original para evitar condiciones de carrera
  IF v_existing_tx.account_id <> p_account_id THEN
    PERFORM 1
    FROM public.accounts
    WHERE id = v_existing_tx.account_id
      AND user_id = v_user_id
    FOR UPDATE;
  END IF;

  -- 4. Actualizar la transacción (el trigger trg_transactions_sync_balance recalculará ambos saldos en esta misma transacción)
  UPDATE public.transactions
  SET
    account_id = p_account_id,
    category_id = p_category_id,
    description = p_description,
    amount = p_amount,
    transaction_type = p_transaction_type,
    transaction_date = p_transaction_date,
    installment_count = p_installment_count,
    is_installment = p_is_installment,
    is_paid = p_is_paid,
    four_per_thousand_amount = p_four_per_thousand_amount,
    is_four_per_thousand_applied = p_is_four_per_thousand_applied,
    notes = p_notes,
    updated_at = NOW()
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  RETURNING * INTO v_updated_tx;

  RETURN v_updated_tx;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_transaction_atomic(
  UUID,
  UUID,
  UUID,
  TEXT,
  NUMERIC,
  TEXT,
  DATE,
  INTEGER,
  BOOLEAN,
  BOOLEAN,
  NUMERIC,
  BOOLEAN,
  TEXT
) TO authenticated;

-- Recargar la caché de esquemas de PostgREST
NOTIFY pgrst, 'reload schema';
