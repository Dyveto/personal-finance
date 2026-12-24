-- ==============================================================================
-- MIGRATION: 20260407000000_statement_management_fee_component.sql
-- DESCRIPTION: Agrega columnas explícitas installments_amount y
--              management_fee_amount (NUMERIC(12,2)) en credit_card_statements
--              para desglose auditable sin duplicación al corte y actualiza la
--              RPC pay_credit_card_statement_atomic.
-- ==============================================================================

-- 1. Columnas explícitas de desglose en credit_card_statements
ALTER TABLE public.credit_card_statements
  ADD COLUMN IF NOT EXISTS installments_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS management_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.credit_card_statements
  DROP CONSTRAINT IF EXISTS statements_fee_breakdown_non_negative;

ALTER TABLE public.credit_card_statements
  ADD CONSTRAINT statements_fee_breakdown_non_negative CHECK (
    installments_amount >= 0 AND management_fee_amount >= 0
  );

-- Backfill seguro para registros existentes
UPDATE public.credit_card_statements
SET installments_amount = total_amount
WHERE installments_amount = 0 AND total_amount > 0;

-- 2. Actualizar RPC pay_credit_card_statement_atomic para persistir desglose sin duplicar
CREATE OR REPLACE FUNCTION public.pay_credit_card_statement_atomic(
  p_credit_card_id UUID,
  p_statement_month TEXT,
  p_closing_date DATE,
  p_due_date DATE,
  p_total_amount NUMERIC(12,2),
  p_paid_amount NUMERIC(12,2),
  p_minimum_payment NUMERIC(12,2),
  p_payment_type TEXT,
  p_payment_account_id UUID,
  p_category_id UUID,
  p_payment_date DATE,
  p_gmf_amount NUMERIC(12,2),
  p_tx_ids_to_mark_paid UUID[],
  p_tx_description TEXT,
  p_tx_notes TEXT,
  p_stmt_notes TEXT,
  p_installments_amount NUMERIC(12,2) DEFAULT 0,
  p_management_fee_amount NUMERIC(12,2) DEFAULT 0
)
RETURNS public.credit_card_statements
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_card public.accounts%ROWTYPE;
  v_pay_acc public.accounts%ROWTYPE;
  v_total_debit NUMERIC(12,2);
  v_gmf NUMERIC(12,2) := COALESCE(p_gmf_amount, 0);
  v_tx_id UUID := NULL;
  v_statement public.credit_card_statements%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  IF p_paid_amount IS NULL OR p_paid_amount <= 0 THEN
    RAISE EXCEPTION 'El monto a pagar debe ser mayor a 0 COP';
  END IF;

  IF v_gmf < 0 THEN
    RAISE EXCEPTION 'El valor de 4x1000 no puede ser negativo';
  END IF;

  IF p_payment_type NOT IN ('minimum', 'statement_total', 'full_debt', 'custom_payment', 'full', 'custom') THEN
    RAISE EXCEPTION 'Modalidad de pago inválida: %', p_payment_type;
  END IF;

  SELECT *
  INTO v_card
  FROM public.accounts
  WHERE id = p_credit_card_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit card account not found or access denied';
  END IF;

  IF v_card.account_type <> 'credit_card' THEN
    RAISE EXCEPTION 'The selected account is not a credit card';
  END IF;

  IF NOT v_card.is_active THEN
    RAISE EXCEPTION 'Credit card account is inactive';
  END IF;

  IF p_paid_amount > v_card.current_balance THEN
    RAISE EXCEPTION 'El monto a pagar no puede superar la deuda total de la tarjeta';
  END IF;

  IF p_payment_account_id IS NOT NULL THEN
    SELECT *
    INTO v_pay_acc
    FROM public.accounts
    WHERE id = p_payment_account_id
      AND user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Payment account not found or access denied';
    END IF;

    IF v_pay_acc.account_type = 'credit_card' THEN
      RAISE EXCEPTION 'Payment account cannot be a credit card';
    END IF;

    IF NOT v_pay_acc.is_active THEN
      RAISE EXCEPTION 'Payment account is inactive';
    END IF;

    v_total_debit := ROUND(p_paid_amount + v_gmf, 2);
    IF v_pay_acc.current_balance < v_total_debit THEN
      RAISE EXCEPTION 'Saldo insuficiente en la cuenta de origen';
    END IF;

    IF p_category_id IS NOT NULL THEN
      INSERT INTO public.transactions (
        user_id,
        account_id,
        category_id,
        description,
        amount,
        four_per_thousand_amount,
        is_four_per_thousand_applied,
        transaction_type,
        transaction_date,
        is_installment,
        installment_count,
        is_paid,
        paid_at,
        notes
      ) VALUES (
        v_user_id,
        p_payment_account_id,
        p_category_id,
        COALESCE(p_tx_description, 'Pago tarjeta de crédito'),
        v_total_debit,
        v_gmf,
        (v_gmf > 0),
        'expense',
        p_payment_date,
        FALSE,
        1,
        TRUE,
        NOW(),
        p_tx_notes
      )
      RETURNING id INTO v_tx_id;
    END IF;
  END IF;

  IF p_tx_ids_to_mark_paid IS NOT NULL AND array_length(p_tx_ids_to_mark_paid, 1) > 0 THEN
    UPDATE public.transactions
    SET
      is_paid = TRUE,
      paid_at = NOW(),
      updated_at = NOW()
    WHERE id = ANY(p_tx_ids_to_mark_paid)
      AND user_id = v_user_id
      AND account_id = p_credit_card_id;
  END IF;

  INSERT INTO public.credit_card_statements (
    user_id,
    account_id,
    statement_month,
    closing_date,
    due_date,
    total_amount,
    installments_amount,
    management_fee_amount,
    paid_amount,
    payment_type,
    minimum_payment,
    payment_account_id,
    payment_transaction_id,
    payment_four_per_thousand_amount,
    is_paid,
    paid_at,
    notes
  ) VALUES (
    v_user_id,
    p_credit_card_id,
    p_statement_month,
    p_closing_date,
    p_due_date,
    p_total_amount,
    GREATEST(0, COALESCE(p_installments_amount, 0)),
    GREATEST(0, COALESCE(p_management_fee_amount, 0)),
    p_paid_amount,
    p_payment_type,
    p_minimum_payment,
    p_payment_account_id,
    v_tx_id,
    CASE WHEN v_gmf > 0 THEN v_gmf ELSE NULL END,
    TRUE,
    NOW(),
    p_stmt_notes
  )
  ON CONFLICT (user_id, account_id, statement_month)
  DO UPDATE SET
    closing_date = EXCLUDED.closing_date,
    due_date = EXCLUDED.due_date,
    total_amount = EXCLUDED.total_amount,
    installments_amount = EXCLUDED.installments_amount,
    management_fee_amount = EXCLUDED.management_fee_amount,
    paid_amount = EXCLUDED.paid_amount,
    payment_type = EXCLUDED.payment_type,
    minimum_payment = EXCLUDED.minimum_payment,
    payment_account_id = EXCLUDED.payment_account_id,
    payment_transaction_id = EXCLUDED.payment_transaction_id,
    payment_four_per_thousand_amount = EXCLUDED.payment_four_per_thousand_amount,
    is_paid = TRUE,
    paid_at = NOW(),
    notes = EXCLUDED.notes,
    updated_at = NOW()
  RETURNING * INTO v_statement;

  RETURN v_statement;
END;
$$;

GRANT EXECUTE ON FUNCTION public.pay_credit_card_statement_atomic(
  UUID,
  TEXT,
  DATE,
  DATE,
  NUMERIC,
  NUMERIC,
  NUMERIC,
  TEXT,
  UUID,
  UUID,
  DATE,
  NUMERIC,
  UUID[],
  TEXT,
  TEXT,
  TEXT,
  NUMERIC,
  NUMERIC
) TO authenticated;

NOTIFY pgrst, 'reload schema';
