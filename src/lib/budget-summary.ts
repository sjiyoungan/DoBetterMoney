import type {
  Bucket,
  Category,
  Deposit,
  JiTransferLog,
  Paycheck,
  Withdrawal,
} from "@/types/budget"
import { allocationKey } from "@/lib/format"

export type CompositionPeriod = "month" | "year"

export type CompositionSegmentKey = "fixed" | "variable" | "savings"

export type CompositionSegment = {
  key: CompositionSegmentKey
  label: string
  amount: number
  color: string
}

export type CompositionResult = {
  /** Sum of fixed + variable + savings (donut denominator). */
  total: number
  segments: CompositionSegment[]
}

/**
 * Segment colors — Fixed / Variable / Savings as share of expenses+savings.
 * Savings is the brightest maroon so the smallest slice stays visible.
 */
export const COMPOSITION_COLORS: Record<CompositionSegmentKey, string> = {
  fixed: "#70B8AC",
  variable: "#50468B",
  savings: "#C43B6E",
}

function allocationAt(cat: Category, date: string): number {
  const raw = cat.allocations[date]
  if (raw === "" || raw === undefined) return 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : 0
}

function carryOverAt(cat: Category): number {
  const n = cat.balance
  return typeof n === "number" && Number.isFinite(n) ? n : 0
}

/** Sum category allocations whose keys are in `dates` (paycheck ISO dates). */
export function sumAllocationsForDates(
  categories: Category[],
  dates: ReadonlySet<string>,
): number {
  let total = 0
  for (const cat of categories) {
    if (cat.hidden) continue
    for (const date of dates) {
      total += allocationAt(cat, date)
    }
  }
  return total
}

/** Checked-off payback payments toward the total owed. */
export function paybackPaidForCategory(
  cat: Category,
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
): number {
  let paid = 0
  for (const p of paychecks) {
    if (!doneKeys.has(allocationKey(cat.id, p.id))) continue
    paid += allocationAt(cat, p.date)
  }
  return paid
}

/** Remaining balance on a payback (goal − paid so far). */
export function paybackRemaining(
  cat: Category,
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
): number {
  const goal =
    typeof cat.goal === "number" && Number.isFinite(cat.goal) ? cat.goal : 0
  return Math.max(0, goal - paybackPaidForCategory(cat, paychecks, doneKeys))
}

/**
 * Money actually in this savings category — same basis as Ji Account balance:
 * carry-over + Ji Done confirmations (or Liz checks if no log passed) − withdrawals + deposits.
 */
export function savingsActualForCategory(
  cat: Category,
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
  withdrawals: readonly Withdrawal[] = [],
  deposits: readonly Deposit[] = [],
  /** When provided (including `[]`), inflow comes from Ji Done confirmations. */
  transferLog?: JiTransferLog[] | null,
): number {
  let inflow = 0
  if (transferLog !== undefined && transferLog !== null) {
    for (const entry of transferLog) {
      if (entry.undoneAt) continue
      if (!entry.categoryIds.includes(cat.id)) continue
      inflow += allocationAt(cat, entry.paycheckDate)
    }
  } else {
    for (const p of paychecks) {
      if (!doneKeys.has(allocationKey(cat.id, p.id))) continue
      inflow += allocationAt(cat, p.date)
    }
  }
  const withdrawn = withdrawals
    .filter(
      (w) =>
        w.categoryId === cat.id &&
        !w.undoneAt &&
        // Paid-back borrows are status-only — they no longer reduce cash.
        !(w.kind === "borrow" && w.repaidAt),
    )
    .reduce((sum, w) => sum + w.amount, 0)
  const deposited = deposits
    .filter(
      (d) =>
        d.categoryId === cat.id &&
        !d.undoneAt &&
        // Legacy auto-payback deposits are ignored (status lives on the borrow).
        !d.repayWithdrawalId,
    )
    .reduce((sum, d) => sum + d.amount, 0)
  return carryOverAt(cat) + inflow - withdrawn + deposited
}

/**
 * Remaining planned deposits: unchecked current paycheck (date ≥ today)
 * plus all future unchecked paychecks. Past columns never count.
 */
export function savingsPlannedForCategory(
  cat: Category,
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
  today: string,
): number {
  let total = 0
  for (const p of paychecks) {
    if (p.date < today) continue
    if (doneKeys.has(allocationKey(cat.id, p.id))) continue
    total += allocationAt(cat, p.date)
  }
  return total
}

/**
 * Balance left toward the goal:
 * goal − what we have today (carry + checked − withdrawals + deposits) − remaining planned.
 */
export function savingsRemainingToGoal(
  cat: Category,
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
  withdrawals: readonly Withdrawal[] = [],
  today: string,
  deposits: readonly Deposit[] = [],
  transferLog?: JiTransferLog[] | null,
): number | undefined {
  if (cat.goal === undefined) return undefined
  const actual = savingsActualForCategory(
    cat,
    paychecks,
    doneKeys,
    withdrawals,
    deposits,
    transferLog,
  )
  const planned = savingsPlannedForCategory(cat, paychecks, doneKeys, today)
  return cat.goal - actual - planned
}

export type SavingsCategoryTotal = {
  categoryId: string
  categoryName: string
  amount: number
  goal: number | undefined
}

export type SavingsBucketTotal = {
  bucketId: string
  bucketName: string
  amount: number
  categories: SavingsCategoryTotal[]
}

/**
 * Per-bucket savings actuals (same basis as Ji Account balance when transferLog is passed).
 * Only `kind === "savings"` buckets; hidden categories excluded.
 */
export function savingsAllocatedByBucket(
  buckets: Bucket[],
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
  withdrawals: readonly Withdrawal[] = [],
  deposits: readonly Deposit[] = [],
  transferLog?: JiTransferLog[] | null,
): SavingsBucketTotal[] {
  return buckets
    .filter((bucket) => bucket.kind === "savings")
    .map((bucket) => {
      const categories = bucket.categories
        .filter((cat) => !cat.hidden)
        .map((cat) => ({
          categoryId: cat.id,
          categoryName: cat.name,
          amount: savingsActualForCategory(
            cat,
            paychecks,
            doneKeys,
            withdrawals,
            deposits,
            transferLog,
          ),
          goal: cat.goal,
        }))
      const amount = categories.reduce((sum, cat) => sum + cat.amount, 0)
      return {
        bucketId: bucket.id,
        bucketName: bucket.name,
        amount,
        categories,
      }
    })
}

/**
 * Total money in savings — matches Ji Account balance when `transferLog` is passed.
 */
export function totalSavingsAllocated(
  buckets: Bucket[],
  paychecks: Paycheck[],
  doneKeys: ReadonlySet<string>,
  withdrawals: readonly Withdrawal[] = [],
  deposits: readonly Deposit[] = [],
  transferLog?: JiTransferLog[] | null,
): number {
  return savingsAllocatedByBucket(
    buckets,
    paychecks,
    doneKeys,
    withdrawals,
    deposits,
    transferLog,
  ).reduce((sum, row) => sum + row.amount, 0)
}

/**
 * Month filter for "This month":
 * - If viewing the current calendar year → today's month
 * - Else → latest month in that year that has paycheck data
 */
export function resolveCompositionMonth(
  paychecks: Paycheck[],
  activeYear: number,
  now: Date = new Date(),
): { year: number; month: number } {
  if (activeYear === now.getFullYear()) {
    return { year: activeYear, month: now.getMonth() + 1 }
  }
  let latest = 0
  for (const p of paychecks) {
    const y = Number(p.date.slice(0, 4))
    const m = Number(p.date.slice(5, 7))
    if (y === activeYear && m > latest) latest = m
  }
  return { year: activeYear, month: latest || 12 }
}

export function paycheckDatesForPeriod(
  paychecks: Paycheck[],
  period: CompositionPeriod,
  activeYear: number,
  now: Date = new Date(),
): Set<string> {
  if (period === "year") {
    return new Set(paychecks.map((p) => p.date))
  }
  const { year, month } = resolveCompositionMonth(paychecks, activeYear, now)
  const prefix = `${year}-${String(month).padStart(2, "0")}`
  return new Set(
    paychecks.filter((p) => p.date.startsWith(prefix)).map((p) => p.date),
  )
}

/**
 * Sum of allocations marked moved whose paycheck date is in `dates`.
 */
export function sumCheckedAllocationsForDates(
  categories: Category[],
  paychecks: Paycheck[],
  dates: ReadonlySet<string>,
  doneKeys: ReadonlySet<string>,
): number {
  let total = 0
  for (const cat of categories) {
    if (cat.hidden) continue
    for (const p of paychecks) {
      if (!dates.has(p.date)) continue
      if (!doneKeys.has(allocationKey(cat.id, p.id))) continue
      total += allocationAt(cat, p.date)
    }
  }
  return total
}

/**
 * Budget composition for Fixed / Variable / Savings (no income).
 * Uses actuals: checked-off allocations in the period, plus savings carry-over.
 * Spending with missing variability is treated as fixed.
 */
export function computeComposition(
  buckets: Bucket[],
  paychecks: Paycheck[],
  period: CompositionPeriod,
  activeYear: number,
  doneKeys: ReadonlySet<string>,
  now: Date = new Date(),
): CompositionResult {
  const dates = paycheckDatesForPeriod(paychecks, period, activeYear, now)
  let fixed = 0
  let variable = 0
  let savings = 0

  for (const bucket of buckets) {
    if (bucket.kind === "savings") {
      for (const cat of bucket.categories) {
        if (cat.hidden) continue
        savings += carryOverAt(cat)
        savings += sumCheckedAllocationsForDates(
          [cat],
          paychecks,
          dates,
          doneKeys,
        )
      }
    } else if (bucket.kind === "spending" || bucket.kind === "payback") {
      for (const cat of bucket.categories) {
        if (cat.hidden) continue
        const amount = sumCheckedAllocationsForDates(
          [cat],
          paychecks,
          dates,
          doneKeys,
        )
        if (cat.variability === "variable") variable += amount
        else fixed += amount
      }
    }
  }

  const total = fixed + variable + savings

  return {
    total,
    segments: [
      {
        key: "fixed",
        label: "Fixed expenses",
        amount: fixed,
        color: COMPOSITION_COLORS.fixed,
      },
      {
        key: "variable",
        label: "Variable spending",
        amount: variable,
        color: COMPOSITION_COLORS.variable,
      },
      {
        key: "savings",
        label: "Savings",
        amount: savings,
        color: COMPOSITION_COLORS.savings,
      },
    ],
  }
}
