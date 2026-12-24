-- ==============================================================================
-- MIGRATION: 20260414000000_statement_partial_payment_status.sql
-- DESCRIPTION: Evita que pay_credit_card_statement_atomic marque is_paid = TRUE
--              cuando un pago parcial (custom_payment / custom / minimum) deja
--              saldo restante (paid_amount < total_amount), y actualiza
--              recalculate_account_balance para seguir descontando paid_amount
--              en abonos parciales sin perder precisión NUMERIC(12,2).
-- ==============================================================================

-- 0. Permitir estado intermedio de abono parcial en statements_payment_rules:
--    is_paid = FALSE con paid_amount > 0 y paid_amount < total_amount.
ALTER TABLE public.credit_card_statements
  DROP CONSTRAINT IF EXISTS statements_payment_rules;

ALTER TABLE public.credit_card_statements
  ADD CONSTRAINT statements_payment_rules CHECK (
    (
      is_paid = TRUE
      AND paid_amount IS NOT NULL
      AND paid_amount > 0
      AND payment_type IS NOT NULL
      AND payment_type IN ('minimum', 'statement_total', 'full_debt', 'custom_payment', 'full', 'custom')
    )
    OR
    (
      is_paid = FALSE
      AND paid_amount IS NOT NULL
      AND paid_amount > 0
      AND paid_amount < total_amount
      AND payment_type IS NOT NULL
      AND payment_type IN ('minimum', 'statement_total', 'full_debt', 'custom_payment', 'full', 'custom')
    )
    OR
    (
      is_paid = FALSE
      AND (paid_amount IS NULL OR paid_amount = 0)
    )
  );

-- 1. Actualizar recalculate_account_balance para descontar paid_amount > 0
--    incluso cuando el extracto queda con is_paid = FALSE (abono parcial).
CREATE OR REPLACE FUNCTION public.recalculate_account_balance(target_account_id UUID)
RETURNS NUMERIC(12,2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
  v_initial_balance NUMERIC(12,2);
  v_incoming_transfers NUMERIC(12,2) := 0.00;
  v_new_balance NUMERIC(12,2);
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT account_type, ROUND(COALESCE(initial_balance, 0), 2)
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id AND user_id = auth.uid();
  ELSE
    SELECT account_type, ROUND(COALESCE(initial_balance, 0), 2)
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT ROUND(
    COALESCE(
      SUM(GREATEST(0, ROUND(amount, 2) - ROUND(COALESCE(four_per_thousand_amount, 0), 2))),
      0
    ),
    2
  )
  INTO v_incoming_transfers
  FROM public.transactions
  WHERE destination_account_id = target_account_id
    AND transaction_type = 'transfer';

  IF v_account_type IN ('cash', 'bank') THEN
    SELECT ROUND(
      v_initial_balance
      + COALESCE(
          SUM(
            CASE
              WHEN transaction_type = 'income' THEN ROUND(amount, 2)
              WHEN transaction_type IN ('expense', 'transfer') THEN -ROUND(amount, 2)
              ELSE 0
            END
          ),
          0
        )
      + v_incoming_transfers,
      2
    )
    INTO v_new_balance
    FROM public.transactions
    WHERE account_id = target_account_id;

  ELSIF v_account_type = 'credit_card' THEN
    SELECT ROUND(
      GREATEST(
        0,
        v_initial_balance
        + COALESCE(
            SUM(GREATEST(0, ROUND(amount, 2) - ROUND(COALESCE(historical_paid_amount, 0), 2)))
              FILTER (WHERE transaction_type = 'expense'),
            0
          )
        - COALESCE(
            (
              SELECT SUM(
                ROUND(
                  CASE
                    WHEN is_paid = TRUE THEN COALESCE(paid_amount, total_amount)
                    ELSE COALESCE(paid_amount, 0)
                  END,
                  2
                )
              )
              FROM public.credit_card_statements
              WHERE account_id = target_account_id
                AND (is_paid = TRUE OR COALESCE(paid_amount, 0) > 0)
            ),
            0
          )
        - v_incoming_transfers
      ),
      2
    )
    INTO v_new_balance
    FROM public.transactions
    WHERE account_id = target_account_id;

  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.accounts
  SET current_balance = v_new_balance,
      updated_at = NOW()
  WHERE id = target_account_id;

  RETURN v_new_balance;
END;
$$;

-- 2. Actualizar pay_credit_card_statement_atomic:
--    Solo marca is_paid = TRUE cuando paid_amount >= total_amount (o pago total/deuda total).
--    En pagos parciales con remanente > 0 conserva is_paid = FALSE y paid_at = NULL.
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
  v_gmf NUMERIC(12,2) := ROUND(COALESCE(p_gmf_amount, 0), 2);
  v_effective_paid NUMERIC(12,2) := ROUND(COALESCE(p_paid_amount, 0), 2);
  v_effective_total NUMERIC(12,2) := ROUND(COALESCE(p_total_amount, 0), 2);
  v_is_fully_paid BOOLEAN := FALSE;
  v_tx_id UUID := NULL;
  v_statement public.credit_card_statements%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  IF v_effective_paid IS NULL OR v_effective_paid <= 0 THEN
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

  IF v_effective_paid > ROUND(v_card.current_balance, 2) THEN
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

    v_total_debit := ROUND(v_effective_paid + v_gmf, 2);
    IF ROUND(v_pay_acc.current_balance, 2) < v_total_debit THEN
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

  v_is_fully_paid := (
    p_payment_type IN ('full', 'full_debt', 'statement_total')
    OR (v_effective_total > 0 AND v_effective_paid >= v_effective_total)
  );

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
    v_effective_total,
    GREATEST(0, ROUND(COALESCE(p_installments_amount, 0), 2)),
    GREATEST(0, ROUND(COALESCE(p_management_fee_amount, 0), 2)),
    v_effective_paid,
    p_payment_type,
    ROUND(COALESCE(p_minimum_payment, 0), 2),
    p_payment_account_id,
    v_tx_id,
    CASE WHEN v_gmf > 0 THEN v_gmf ELSE NULL END,
    v_is_fully_paid,
    CASE WHEN v_is_fully_paid THEN NOW() ELSE NULL END,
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
    is_paid = EXCLUDED.is_paid,
    paid_at = EXCLUDED.paid_at,
    notes = EXCLUDED.notes,
    updated_at = NOW()
  RETURNING * INTO v_statement;

  RETURN v_statement;
END;
$$;

-- 3. Asegurar que pagos parciales históricos (custom_payment / custom con paid_amount < total_amount)
--    queden reflejados como is_paid = FALSE sin perder el paid_amount ya descontado en recalculate_account_balance.
UPDATE public.credit_card_statements
SET is_paid = FALSE,
    paid_at = NULL,
    updated_at = NOW()
WHERE payment_type IN ('custom_payment', 'custom')
  AND total_amount > 0
  AND COALESCE(paid_amount, 0) < total_amount
  AND is_paid = TRUE;

GRANT EXECUTE ON FUNCTION public.recalculate_account_balance(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_account_balance(UUID) TO service_role;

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
