export type UserRole = "liz" | "ji"

export type BucketKind =
  | "spending"
  | "savings"
  | "payback"
  | "holder"
  | "income"
  | "totals"
  | "budget_calc"

export type PayFrequency = "weekly" | "biweekly" | "monthly"
export type CategoryVariability = "fixed" | "variable"

export type RecurrenceUnit = "day" | "week" | "month" | "year"

export type RecurrenceEnds =
  | { kind: "never" }
  | { kind: "on"; date: string }
  | { kind: "after"; count: number }

/** Google-style custom recurrence for income pay schedules. */
export type IncomeRecurrence = {
  interval: number
  unit: RecurrenceUnit
  /** Sunday=0 … Saturday=6; used when unit is week */
  weekdays: number[]
  /** 1–31, or -1 for last day of month; used when unit is month */
  monthDays: number[]
  /** ISO date — series starts on/after this day */
  startDate: string
  ends: RecurrenceEnds
}

/**
 * One group included in a Totals row.
 * `categoryIds: "all"` sums every visible category in the group;
 * otherwise only the listed category IDs.
 */
export type TotalSource = {
  bucketId: string
  categoryIds: "all" | string[]
}

export type Category = {
  id: string
  name: string
  /** Day of month (1–31) for expense due dates */
  dueDay?: number
  /** @deprecated prefer dueDay */
  dueDate?: string
  /**
   * Savings carry-over already in the bank (opening balance for this year).
   * Counts toward Total savings with checked-off allocations.
   */
  balance?: number
  minPayment?: number
  /** Payment (expenses) or income amount */
  amount?: number
  /** For savings / payback goals */
  goal?: number
  totalSaved?: number
  /** Recurring default amount per paycheck (auto-fills, editable per week) */
  recurringAmount?: number
  isRecurring?: boolean
  frequency?: PayFrequency
  /** Income pay schedule (drives calendar columns) */
  recurrence?: IncomeRecurrence
  variability?: CategoryVariability
  /** When true, category stays in data but is hidden from the main grid */
  hidden?: boolean
  /** amount planned per paycheck date (ISO date -> amount) */
  allocations: Record<string, number | "">
  /** Optional note per paycheck date (ISO date -> comment); same keys as allocations */
  comments?: Record<string, string>
  /** Freeform category comments (detail drawer) */
  note?: string
  /** Totals rows: which groups/categories to include in the per-paycheck sum */
  totalSources?: TotalSource[]
}

export type Bucket = {
  id: string
  name: string
  note?: string
  kind: BucketKind
  /** When true, group is omitted from the main grid */
  hidden?: boolean
  categories: Category[]
}

export type Paycheck = {
  id: string
  date: string
  income: number
  /** past paychecks that were completed / "greened" */
  completed: boolean
}

export type HolderSplit = {
  paycheckId: string
  totalToJi: number
  keepInBoa: number
  transferToSofi: number
  boaMoved: boolean
  sofiMoved: boolean
  received: boolean
}

/** How cash left a savings category. */
export type WithdrawalKind = "transfer" | "borrow"

export type Withdrawal = {
  id: string
  date: string
  amount: number
  categoryId: string
  /**
   * `transfer` — money used for its purpose (default for legacy rows).
   * `borrow` — temporary pull to be deposited back later.
   */
  kind?: WithdrawalKind
  note?: string
  /** Shared across rows from one multi-category Withdraw submit. */
  batchId?: string
  /** When the move was recorded (ISO datetime); used to sort history. */
  createdAt?: string
  /** When this move was undone (ISO datetime); stays in history, ignored in balances. */
  undoneAt?: string
  /** When a borrow was marked paid back (ISO date). */
  repaidAt?: string
  /** Deposit created when this borrow was repaid. */
  repaidDepositId?: string
  /** When this borrow was deleted (ISO datetime); stays in history. */
  deletedAt?: string
  /**
   * Set with `deletedAt`. `true` = money put back on the category;
   * `false` = completely deleted, cash stays off the category.
   */
  deleteRefunded?: boolean
  /**
   * Runtime-only: this row is a copy of a prior-year withdrawal.
   * Later-year cash already includes that move in the opening carry.
   */
  carriedForward?: boolean
}

/** Cash put back into a savings category (e.g. Liz pays back a borrow). */
export type Deposit = {
  id: string
  date: string
  amount: number
  categoryId: string
  note?: string
  /** Shared across rows from one multi-category Deposit submit. */
  batchId?: string
  /** When the move was recorded (ISO datetime); used to sort history. */
  createdAt?: string
  /** When this move was undone (ISO datetime); stays in history, ignored in balances. */
  undoneAt?: string
  /** Withdrawal this deposit closed, when created via Borrowed → check. */
  repayWithdrawalId?: string
}

/** Ji “To put away” — which groups/categories appear in the transfer list. */
export type JiTransferSource = TotalSource

/** One Done confirmation (or later undo) on Ji’s transfer card. */
export type JiTransferLog = {
  id: string
  paycheckId: string
  /** Paycheck ISO date (for display). */
  paycheckDate: string
  total: number
  categoryIds: string[]
  /** When Ji clicked Done (ISO datetime). */
  confirmedAt: string
  /** When an undo was saved (ISO datetime); entry stays in history. */
  undoneAt?: string
}

/**
 * Ji dismissed a checked allocation without receiving it (Liz kept the money).
 * Keyed like allocations: `${categoryId}::${paycheckId}`.
 */
export type JiTransferSkip = {
  id: string
  paycheckId: string
  categoryId: string
  /** Paycheck ISO date (for display). */
  paycheckDate: string
  amount: number
  skippedAt: string
}

/** One calendar year's budget grid data */
export type YearBudget = {
  paychecks: Paycheck[]
  buckets: Bucket[]
  holderSplits: HolderSplit[]
  withdrawals: Withdrawal[]
  /** Cash deposited back into savings (paybacks). */
  deposits: Deposit[]
  /** categoryId -> cash still held for Liz */
  holderBalances: Record<string, number>
  doneKeys: string[]
  /** Groups/categories Ji tracks for put-away (Totals-style sources). */
  jiTransferSources?: JiTransferSource[]
  /** Groups/categories shown in Ji Account balance. */
  jiAccountSources?: JiTransferSource[]
  /** Ji Done / undo history for put-away confirmations. */
  jiTransferLog?: JiTransferLog[]
  /** Rows Ji removed from Transfer without putting money away. */
  jiTransferSkips?: JiTransferSkip[]
}

/**
 * Multi-year workspace. Each year is its own page/slice.
 * Legacy flat workspaces are normalized on load.
 */
export type BudgetWorkspace = {
  /** Year the account/workspace started */
  startYear: number
  /** Year currently shown */
  activeYear: number
  years: Record<string, YearBudget>
}
