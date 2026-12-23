export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type ManagementFeeType =
  | 'fixed_monthly'
  | 'only_on_use'
  | 'exempt_if_used'
  | 'exempt'

export type StatementPaymentType =
  | 'minimum'
  | 'statement_total'
  | 'full_debt'
  | 'custom_payment'
  | 'full'
  | 'custom'

export interface Database {
  public: {
    Tables: {
      accounts: {
        Row: {
          id: string
          user_id: string
          name: string
          account_type: 'cash' | 'bank' | 'credit_card'
          institution: string | null
          currency: string
          initial_balance: number
          current_balance: number
          credit_limit: number | null
          closing_day: number | null
          payment_due_day: number | null
          management_fee: number | null
          management_fee_type: ManagementFeeType | null
          has_four_per_thousand: boolean
          color: string | null
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          name: string
          account_type: 'cash' | 'bank' | 'credit_card'
          institution?: string | null
          currency?: string
          initial_balance?: number
          current_balance?: number
          credit_limit?: number | null
          closing_day?: number | null
          payment_due_day?: number | null
          management_fee?: number | null
          management_fee_type?: ManagementFeeType | null
          has_four_per_thousand?: boolean
          color?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          name?: string
          account_type?: 'cash' | 'bank' | 'credit_card'
          institution?: string | null
          currency?: string
          initial_balance?: number
          current_balance?: number
          credit_limit?: number | null
          closing_day?: number | null
          payment_due_day?: number | null
          management_fee?: number | null
          management_fee_type?: ManagementFeeType | null
          has_four_per_thousand?: boolean
          color?: string | null
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounts_user_id_fkey"
            columns: ["user_id"]
            referencedRelation: "users"
            referencedColumns: ["id"]
          }
        ]
      }
      categories: {
        Row: {
          id: string
          user_id: string
          name: string
          category_type: 'income' | 'expense'
          icon: string | null
          color: string | null
          is_default: boolean
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          name: string
          category_type: 'income' | 'expense'
          icon?: string | null
          color?: string | null
          is_default?: boolean
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          name?: string
          category_type?: 'income' | 'expense'
          icon?: string | null
          color?: string | null
          is_default?: boolean
          is_active?: boolean
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "categories_user_id_fkey"
            columns: ["user_id"]
            referencedRelation: "users"
            referencedColumns: ["id"]
          }
        ]
      }
      transactions: {
        Row: {
          id: string
          user_id: string
          account_id: string
          category_id: string
          description: string
          amount: number
          transaction_type: 'income' | 'expense'
          transaction_date: string
          is_installment: boolean
          installment_count: number
          is_paid: boolean
          paid_at: string | null
          four_per_thousand_amount: number | null
          is_four_per_thousand_applied: boolean
          notes: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          account_id: string
          category_id: string
          description: string
          amount: number
          transaction_type: 'income' | 'expense'
          transaction_date: string
          is_installment?: boolean
          installment_count?: number
          is_paid?: boolean
          paid_at?: string | null
          four_per_thousand_amount?: number | null
          is_four_per_thousand_applied?: boolean
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          account_id?: string
          category_id?: string
          description?: string
          amount?: number
          transaction_type?: 'income' | 'expense'
          transaction_date?: string
          is_installment?: boolean
          installment_count?: number
          is_paid?: boolean
          paid_at?: string | null
          four_per_thousand_amount?: number | null
          is_four_per_thousand_applied?: boolean
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_owner"
            columns: ["user_id", "account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["user_id", "id"]
          },
          {
            foreignKeyName: "transactions_category_owner"
            columns: ["user_id", "category_id"]
            isOneToOne: false
            referencedRelation: "categories"
            referencedColumns: ["user_id", "id"]
          }
        ]
      }
      credit_card_statements: {
        Row: {
          id: string
          user_id: string
          account_id: string
          statement_month: string
          closing_date: string
          due_date: string
          total_amount: number
          installments_amount: number
          management_fee_amount: number
          is_paid: boolean
          paid_at: string | null
          paid_amount: number | null
          payment_type: StatementPaymentType | null
          minimum_payment: number | null
          payment_account_id: string | null
          payment_transaction_id: string | null
          payment_four_per_thousand_amount: number | null
          notes: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          account_id: string
          statement_month: string
          closing_date: string
          due_date: string
          total_amount?: number
          installments_amount?: number
          management_fee_amount?: number
          is_paid?: boolean
          paid_at?: string | null
          paid_amount?: number | null
          payment_type?: StatementPaymentType | null
          minimum_payment?: number | null
          payment_account_id?: string | null
          payment_transaction_id?: string | null
          payment_four_per_thousand_amount?: number | null
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          account_id?: string
          statement_month?: string
          closing_date?: string
          due_date?: string
          total_amount?: number
          installments_amount?: number
          management_fee_amount?: number
          is_paid?: boolean
          paid_at?: string | null
          paid_amount?: number | null
          payment_type?: StatementPaymentType | null
          minimum_payment?: number | null
          payment_account_id?: string | null
          payment_transaction_id?: string | null
          payment_four_per_thousand_amount?: number | null
          notes?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "statements_account_owner"
            columns: ["user_id", "account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["user_id", "id"]
          }
        ]
      }
      user_preferences: {
        Row: {
          id: string
          user_id: string
          dashboard_layout: Json
          theme: 'light' | 'dark' | 'system'
          currency: string
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          user_id: string
          dashboard_layout?: Json
          theme?: 'light' | 'dark' | 'system'
          currency?: string
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          user_id?: string
          dashboard_layout?: Json
          theme?: 'light' | 'dark' | 'system'
          currency?: string
          created_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_preferences_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          }
        ]
      }
    }
    Views: {
      credit_card_balance_summary: {
        Row: {
          account_id: string | null
          user_id: string | null
          name: string | null
          credit_limit: number | null
          closing_day: number | null
          payment_due_day: number | null
          current_balance: number | null
          management_fee: number | null
          management_fee_type: ManagementFeeType | null
          unpaid_expenses_total: number | null
          total_expenses: number | null
          total_statements_paid: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      recalculate_account_balance: {
        Args: {
          target_account_id: string
        }
        Returns: number | null
      }
      update_transaction_atomic: {
        Args: {
          p_transaction_id: string
          p_account_id: string
          p_category_id: string | null
          p_description: string
          p_amount: number
          p_transaction_type: 'income' | 'expense'
          p_transaction_date: string
          p_installment_count: number
          p_is_installment: boolean
          p_is_paid: boolean
          p_four_per_thousand_amount: number | null
          p_is_four_per_thousand_applied: boolean
          p_notes: string | null
        }
        Returns: Database["public"]["Tables"]["transactions"]["Row"]
      }
      revert_statement_payment_atomic: {
        Args: {
          p_statement_id: string
        }
        Returns: Database["public"]["Tables"]["credit_card_statements"]["Row"]
      }
      pay_credit_card_statement_atomic: {
        Args: {
          p_credit_card_id: string
          p_statement_month: string
          p_closing_date: string
          p_due_date: string
          p_total_amount: number
          p_paid_amount: number
          p_minimum_payment: number
          p_payment_type: string
          p_payment_account_id: string | null
          p_category_id: string | null
          p_payment_date: string
          p_gmf_amount: number
          p_tx_ids_to_mark_paid: string[]
          p_tx_description: string
          p_tx_notes: string | null
          p_stmt_notes: string | null
          p_installments_amount?: number
          p_management_fee_amount?: number
        }
        Returns: Database["public"]["Tables"]["credit_card_statements"]["Row"]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

export type Tables<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Row"];
export type TablesInsert<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof Database["public"]["Tables"]> =
  Database["public"]["Tables"][T]["Update"];

export type AccountRow = Database["public"]["Tables"]["accounts"]["Row"];
export type AccountInsert = Database["public"]["Tables"]["accounts"]["Insert"];
export type AccountUpdate = Database["public"]["Tables"]["accounts"]["Update"];

export type CategoryRow = Database["public"]["Tables"]["categories"]["Row"];
export type CategoryInsert = Database["public"]["Tables"]["categories"]["Insert"];
export type CategoryUpdate = Database["public"]["Tables"]["categories"]["Update"];

export type TransactionRow = Database["public"]["Tables"]["transactions"]["Row"];
export type TransactionInsert = Database["public"]["Tables"]["transactions"]["Insert"];
export type TransactionUpdate = Database["public"]["Tables"]["transactions"]["Update"];

export type CreditCardStatementRow = Database["public"]["Tables"]["credit_card_statements"]["Row"];
export type CreditCardStatementInsert = Database["public"]["Tables"]["credit_card_statements"]["Insert"];
export type CreditCardStatementUpdate = Database["public"]["Tables"]["credit_card_statements"]["Update"];

export type CreditCardBalanceSummaryRow = Database["public"]["Views"]["credit_card_balance_summary"]["Row"];

export type UserPreferenceRow = Database["public"]["Tables"]["user_preferences"]["Row"];
export type UserPreferenceInsert = Database["public"]["Tables"]["user_preferences"]["Insert"];
export type UserPreferenceUpdate = Database["public"]["Tables"]["user_preferences"]["Update"];

export interface DashboardLayoutPreference {
  widget_order: string[];
  visible_widgets: string[];
  collapsed_widgets?: string[];
}
