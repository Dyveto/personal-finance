-- ==============================================================================
-- MIGRATION: 20260415000000_drop_legacy_rpc_overloads.sql
-- DESCRIPTION: Elimina únicamente las sobrecargas legadas sin uso de
--              update_transaction_atomic (13 params) y
--              pay_credit_card_statement_atomic (16 params), preservando las
--              firmas vigentes de 14 y 18 parámetros.
-- ==============================================================================

DROP FUNCTION IF EXISTS public.update_transaction_atomic(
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
);

DROP FUNCTION IF EXISTS public.pay_credit_card_statement_atomic(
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
  TEXT
);

NOTIFY pgrst, 'reload schema';
