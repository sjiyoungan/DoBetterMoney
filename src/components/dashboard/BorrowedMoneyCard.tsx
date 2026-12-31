import { useState } from "react"
import { CircleCheck, History, MessageSquareText, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { formatMoney, formatPayDate } from "@/lib/format"
import { cn } from "@/lib/utils"
import { isOpenBorrow } from "@/lib/borrow-status"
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
  /** Delete an open borrow (Ji Borrowed section). `refund` puts cash back. */
  onDelete?: (withdrawalIds: string[], refund: boolean) => void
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

  const open = withdrawals.filter((w) => isOpenBorrow(w))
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
  onDelete,
  onOpenHistory,
  variant = "card",
  className,
}: Props) {
  const total = rows.reduce((sum, row) => sum + row.total, 0)
  const [pendingDelete, setPendingDelete] = useState<BorrowedRow | null>(null)

  const deleteDialog = onDelete ? (
    <DeleteBorrowDialog
      row={pendingDelete}
      onOpenChange={(open) => {
        if (!open) setPendingDelete(null)
      }}
      onConfirm={(refund) => {
        if (!pendingDelete) return
        onDelete(pendingDelete.withdrawalIds, refund)
        setPendingDelete(null)
      }}
    />
  ) : null

  if (variant === "section") {
    return (
      <>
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
                  onDelete={onDelete ? () => setPendingDelete(row) : undefined}
                  dense
                />
              ))}
            </ul>
          )}
        </section>
        {deleteDialog}
      </>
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

export function DeleteBorrowDialog({
  row,
  onOpenChange,
  onConfirm,
}: {
  row: Pick<BorrowedRow, "total" | "date" | "parts"> | null
  onOpenChange: (open: boolean) => void
  onConfirm: (refund: boolean) => void
}) {
  const split = (row?.parts.length ?? 0) > 1
  const categoryLabel = split
    ? "these categories"
    : (row?.parts[0]?.categoryName ?? "the category")
  const amount = row ? formatMoney(row.total) : "this amount"
  const dateLabel = row ? formatPayDate(row.date) : ""

  return (
    <Dialog open={row !== null} onOpenChange={onOpenChange}>
      <DialogContent className="p-6 sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Delete this borrow?</DialogTitle>
          <DialogDescription>
            {row
              ? `Choose what happens to the ${amount} from ${dateLabel}. The record stays in history either way.`
              : "Choose whether the money goes back. The record stays in history either way."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <button
            type="button"
            className="rounded-lg border border-input bg-white px-3 py-2.5 text-left text-sm text-foreground transition-colors hover:border-neutral-300"
            onClick={() => onConfirm(true)}
          >
            <span className="block font-medium">Delete and put money back</span>
            <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
              {amount} goes back to {categoryLabel}.
            </span>
          </button>
          <button
            type="button"
            className="rounded-lg border border-input bg-white px-3 py-2.5 text-left text-sm text-foreground transition-colors hover:border-neutral-300"
            onClick={() => onConfirm(false)}
          >
            <span className="block font-medium">Delete with no refund</span>
            <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
              {amount} stays off {categoryLabel}.
            </span>
          </button>
        </div>
        <DialogFooter className="-mx-6 -mb-6 px-6 py-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Keep borrow
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BorrowedRowItem({
  row,
  onRepay,
  onDelete,
  dense = false,
}: {
  row: BorrowedRow
  onRepay: (withdrawalIds: string[]) => void
  onDelete?: () => void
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
      {onDelete ? (
        <button
          type="button"
          title="Delete this borrow"
          aria-label={`Delete ${formatMoney(row.total)} borrow from ${categoryLabel}`}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={onDelete}
        >
          <Trash2 className="size-4" strokeWidth={1.75} />
        </button>
      ) : null}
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
