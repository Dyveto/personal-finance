-- Migration: Múltiples categorías por transacción (tabla pivote transaction_categories)
-- Mantiene compatibilidad hacia atrás con transactions.category_id mediante backfill y trigger de sincronización.

-- 1. Garantizar restricción única compuesta (user_id, id) en transactions para FKs de propiedad
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'transactions_unique_owner_id'
      AND conrelid = 'public.transactions'::regclass
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_unique_owner_id UNIQUE (user_id, id);
  END IF;
END $$;

-- 2. Crear tabla pivote transaction_categories
CREATE TABLE IF NOT EXISTS public.transaction_categories (
  transaction_id UUID NOT NULL,
  category_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (transaction_id, category_id),

  CONSTRAINT transaction_categories_transaction_fk
    FOREIGN KEY (transaction_id)
    REFERENCES public.transactions(id)
    ON DELETE CASCADE,

  CONSTRAINT transaction_categories_category_fk
    FOREIGN KEY (category_id)
    REFERENCES public.categories(id)
    ON DELETE CASCADE,

  CONSTRAINT transaction_categories_transaction_owner
    FOREIGN KEY (user_id, transaction_id)
    REFERENCES public.transactions(user_id, id)
    ON DELETE CASCADE,

  CONSTRAINT transaction_categories_category_owner
    FOREIGN KEY (user_id, category_id)
    REFERENCES public.categories(user_id, id)
    ON DELETE CASCADE
);

-- 3. Índices requeridos para consultas por categoría, transacción y usuario
CREATE INDEX IF NOT EXISTS transaction_categories_transaction_idx
  ON public.transaction_categories(transaction_id);

CREATE INDEX IF NOT EXISTS transaction_categories_category_idx
  ON public.transaction_categories(category_id);

CREATE INDEX IF NOT EXISTS transaction_categories_user_idx
  ON public.transaction_categories(user_id);

-- 4. Habilitar RLS estricto por usuario autenticado
ALTER TABLE public.transaction_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "transaction_categories_select_own" ON public.transaction_categories;
CREATE POLICY "transaction_categories_select_own"
  ON public.transaction_categories
  FOR SELECT
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "transaction_categories_insert_own" ON public.transaction_categories;
CREATE POLICY "transaction_categories_insert_own"
  ON public.transaction_categories
  FOR INSERT
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "transaction_categories_update_own" ON public.transaction_categories;
CREATE POLICY "transaction_categories_update_own"
  ON public.transaction_categories
  FOR UPDATE
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "transaction_categories_delete_own" ON public.transaction_categories;
CREATE POLICY "transaction_categories_delete_own"
  ON public.transaction_categories
  FOR DELETE
  USING ((SELECT auth.uid()) = user_id);

-- 5. Backfill inicial desde transactions.category_id para compatibilidad hacia atrás
INSERT INTO public.transaction_categories (transaction_id, category_id, user_id)
SELECT id, category_id, user_id
FROM public.transactions
WHERE category_id IS NOT NULL
ON CONFLICT (transaction_id, category_id) DO NOTHING;

-- 6. Trigger de sincronización hacia atrás cuando se inserta o cambia transactions.category_id
CREATE OR REPLACE FUNCTION public.sync_primary_transaction_category()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.category_id IS NOT NULL THEN
    INSERT INTO public.transaction_categories (transaction_id, category_id, user_id)
    VALUES (NEW.id, NEW.category_id, NEW.user_id)
    ON CONFLICT (transaction_id, category_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_sync_primary_category ON public.transactions;
CREATE TRIGGER trg_transactions_sync_primary_category
  AFTER INSERT OR UPDATE OF category_id ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_primary_transaction_category();

NOTIFY pgrst, 'reload schema';
