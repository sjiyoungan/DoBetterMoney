import { CircleCheck, History, MessageSquareText } from "lucide-react"
import { formatMoney, formatPayDate } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Bucket, Withdrawal } from "@/types/budget"

export type BorrowedPart = {
  withdrawalId: string
  categoryId: string
  categoryName: string
  amount: number
}

/** One borrow transaction (may span multiple categories). */
export type BorrowedRow = {
  key: string
  date: string
  note?: string
  parts: BorrowedPart[]
  total: number
  withdrawalIds: string[]
}

type Props = {
  rows: BorrowedRow[]
  onRepay: (withdrawalIds: string[]) => void
  /** Opens transfer history (Ji section header). */
  onOpenHistory?: () => void
  /** `card` matches Liz summary cards; `section` matches Ji panel blocks. */
  variant?: "card" | "section"
  className?: string
}

export function openBorrowedRows(
  withdrawals: readonly Withdrawal[],
  buckets: readonly Bucket[],
): BorrowedRow[] {
  const nameById = new Map<string, string>()
  for (const bucket of buckets) {
    for (const category of bucket.categories) {
      nameById.set(category.id, category.name)
    }
  }

  const open = withdrawals.filter(
    (w) => w.kind === "borrow" && !w.repaidAt && !w.undoneAt,
  )
  const groups = new Map<string, BorrowedRow>()

  for (const withdrawal of open) {
    const key = withdrawal.batchId
      ? `batch:${withdrawal.batchId}`
      : `id:${withdrawal.id}`
    const part: BorrowedPart = {
      withdrawalId: withdrawal.id,
      categoryId: withdrawal.categoryId,
      categoryName: nameById.get(withdrawal.categoryId) ?? "Savings",
      amount: withdrawal.amount,
    }
    const existing = groups.get(key)
    if (existing) {
      existing.parts.push(part)
      existing.total += withdrawal.amount
      existing.withdrawalIds.push(withdrawal.id)
      if (!existing.note && withdrawal.note) existing.note = withdrawal.note
      continue
    }
    groups.set(key, {
      key,
      date: withdrawal.date,
      note: withdrawal.note,
      parts: [part],
      total: withdrawal.amount,
      withdrawalIds: [withdrawal.id],
    })
  }

  return [...groups.values()].sort((a, b) => b.date.localeCompare(a.date))
}

export function BorrowedMoneyCard({
  rows,
  onRepay,
  onOpenHistory,
  variant = "card",
  className,
}: Props) {
  const total = rows.reduce((sum, row) => sum + row.total, 0)

  if (variant === "section") {
    return (
      <section
        className={cn(
          "flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white",
          className,
        )}
      >
        <div className="border-b border-neutral-200 py-3 pl-6 pr-4">
          <div className="flex h-8 items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-foreground">
              Borrowed
            </h2>
            <div className="flex items-center gap-2">
              {rows.length > 0 ? (
                <p className="text-sm tabular-nums text-muted-foreground">
                  {formatMoney(total)}
                </p>
              ) : null}
              {onOpenHistory ? (
                <button
                  type="button"
                  title="Deposit & withdraw history"
                  className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  onClick={onOpenHistory}
                >
                  <History className="size-4" />
                </button>
              ) : null}
            </div>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="py-4 pl-6 pr-4 text-sm text-muted-foreground">
            No open borrows.
          </p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {rows.map((row) => (
              <BorrowedRowItem
                key={row.key}
                row={row}
                onRepay={onRepay}
                dense
              />
            ))}
          </ul>
        )}
      </section>
    )
  }

  return (
    <div
      className={cn(
        "flex h-auto min-h-full w-[min(100%,22rem)] min-w-[16rem] shrink-0 flex-col rounded-[8px] border border-neutral-500 bg-white p-4",
        className,
      )}
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <p className="text-sm text-neutral-600">Borrowed</p>
        {rows.length > 0 ? (
          <p className="text-sm tabular-nums text-foreground">
            {formatMoney(total)}
          </p>
        ) : null}
      </div>
      {rows.length === 0 ? (
        <p className="mt-auto text-sm text-muted-foreground">No open borrows.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <BorrowedRowItem key={row.key} row={row} onRepay={onRepay} />
          ))}
        </ul>
      )}
    </div>
  )
}

function BorrowedRowItem({
  row,
  onRepay,
  dense = false,
}: {
  row: BorrowedRow
  onRepay: (withdrawalIds: string[]) => void
  dense?: boolean
}) {
  const note = row.note?.trim()
  const split = row.parts.length > 1
  const categoryLabel = split
    ? "Split"
    : (row.parts[0]?.categoryName ?? "Savings")

  return (
    <li
      className={cn(
        "flex items-center gap-3 text-sm",
        dense ? "py-3 pl-6 pr-4" : null,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <time
            dateTime={row.date}
            className="shrink-0 tabular-nums text-muted-foreground"
          >
            {formatPayDate(row.date)}
          </time>
          <span className="min-w-0 truncate text-foreground">
            {formatMoney(row.total)}
            <span className="text-muted-foreground"> from </span>
            {categoryLabel}
          </span>
          {note ? (
            <span
              title={note}
              className="inline-flex shrink-0 text-muted-foreground"
            >
              <MessageSquareText className="size-3.5" aria-label={note} />
            </span>
          ) : null}
        </div>
        {split ? (
          <ul className="mt-1.5 space-y-0.5 pl-[4.5rem] text-xs text-muted-foreground">
            {row.parts.map((part) => (
              <li
                key={part.withdrawalId}
                className="flex items-center justify-between gap-3"
              >
                <span className="min-w-0 truncate">{part.categoryName}</span>
                <span className="shrink-0 tabular-nums">
                  {formatMoney(part.amount)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <button
        type="button"
        title="Mark paid back"
        aria-label={`Mark ${formatMoney(row.total)} from ${categoryLabel} as paid back`}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        onClick={() => onRepay(row.withdrawalIds)}
      >
        <CircleCheck className="size-[18px]" strokeWidth={1.75} />
      </button>
    </li>
  )
}
