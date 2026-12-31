import { useEffect, useMemo, useState } from "react"
import { Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatMoney } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { WithdrawalKind } from "@/types/budget"

export type CashMoveOption = {
  id: string
  name: string
  amount: number
}

export type CashMoveAllocation = {
  categoryId: string
  amount: number
}

export type CashMoveSubmit = {
  categoryId: string
  amount: number
  /** ISO date (YYYY-MM-DD) for when the money actually moved. */
  date: string
  kind?: WithdrawalKind
  note?: string
  /** One ledger entry per allocation when splitting a total. */
  allocations?: CashMoveAllocation[]
  /** Edit borrow: mark (or keep) paid back. */
  paidBack?: boolean
  /** Edit borrow: keep or mark deleted. */
  deleted?: boolean
  /** With deleted: true = money put back, false = no refund. */
  deleteRefunded?: boolean
}

export type CashMoveInitialValues = {
  total: number
  allocations: CashMoveAllocation[]
  date?: string
  kind?: WithdrawalKind
  note?: string
  paidBack?: boolean
  deleted?: boolean
  deleteRefunded?: boolean
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10)
}

type AllocationDraft = {
  key: string
  categoryId: string
  amount: string
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "withdraw" | "deposit"
  options: CashMoveOption[]
  /** When true (withdraw), amounts cannot exceed that category's balance. */
  capToBalance?: boolean
  /** Prefill for editing an existing move. */
  initialValues?: CashMoveInitialValues | null
  /** Edit only: permanently remove this move. */
  onDelete?: () => void
  /** Edit borrow that was paid back: undo the check immediately. */
  onUndoPaidBack?: () => void
  onSubmit: (input: CashMoveSubmit) => void
}

const noSpinnerClass =
  "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"

function newDraft(categoryId = "", amount = ""): AllocationDraft {
  return {
    key: crypto.randomUUID(),
    categoryId,
    amount,
  }
}

function formatAmountValue(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return ""
  return String(Math.round(n * 100) / 100)
}

export function CashMoveDialog({
  open,
  onOpenChange,
  mode,
  options,
  capToBalance = mode === "withdraw",
  initialValues = null,
  onDelete,
  onUndoPaidBack,
  onSubmit,
}: Props) {
  const editing = Boolean(initialValues)
  const [kind, setKind] = useState<WithdrawalKind>("transfer")
  const [note, setNote] = useState("")
  const [paidBack, setPaidBack] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [deleteRefunded, setDeleteRefunded] = useState(true)
  const [date, setDate] = useState(todayIsoDate)
  const [totalAmount, setTotalAmount] = useState("")
  const [allocations, setAllocations] = useState<AllocationDraft[]>([newDraft()])
  const [allocationDirty, setAllocationDirty] = useState(false)
  const [amountError, setAmountError] = useState<{
    key: string
    message: string
  } | null>(null)

  useEffect(() => {
    if (!open) return
    setAmountError(null)
    setAllocationDirty(false)
    if (initialValues) {
      setKind(initialValues.kind ?? "transfer")
      setNote(initialValues.note ?? "")
      setPaidBack(Boolean(initialValues.paidBack))
      setDeleted(Boolean(initialValues.deleted))
      setDeleteRefunded(initialValues.deleteRefunded !== false)
      setDate(initialValues.date || todayIsoDate())
      setTotalAmount(formatAmountValue(initialValues.total))
      setAllocations(
        initialValues.allocations.length > 0
          ? initialValues.allocations.map((row) =>
              newDraft(row.categoryId, formatAmountValue(row.amount)),
            )
          : [newDraft()],
      )
      return
    }
    setKind("transfer")
    setNote("")
    setPaidBack(false)
    setDeleted(false)
    setDeleteRefunded(true)
    setDate(todayIsoDate())
    setTotalAmount("")
    setAllocations([newDraft()])
  }, [open, options, initialValues])

  const total = Number(totalAmount)
  const balanceById = useMemo(() => {
    const map = new Map<string, number>()
    for (const opt of options) map.set(opt.id, opt.amount)
    return map
  }, [options])

  const parsedAllocations = useMemo(() => {
    return allocations
      .map((row) => {
        const amount = Number(row.amount)
        if (!row.categoryId || !Number.isFinite(amount) || amount <= 0) {
          return null
        }
        return { categoryId: row.categoryId, amount }
      })
      .filter((row): row is CashMoveAllocation => row !== null)
  }, [allocations])

  const allocated = parsedAllocations.reduce((sum, row) => sum + row.amount, 0)
  const remaining =
    Number.isFinite(total) && total > 0
      ? Math.round((total - allocated) * 100) / 100
      : 0

  const usedCategoryIds = new Set(
    allocations.map((row) => row.categoryId).filter(Boolean),
  )

  const ready =
    Boolean(date) &&
    Number.isFinite(total) &&
    total > 0 &&
    parsedAllocations.length > 0 &&
    Math.abs(remaining) <= 0.001 &&
    options.length > 0

  function balanceFor(categoryId: string): number {
    return balanceById.get(categoryId) ?? 0
  }

  function cappedDesired(categoryId: string, desired: number): number {
    if (!capToBalance || !categoryId) return desired
    return Math.min(desired, balanceFor(categoryId))
  }

  function remainingExcluding(key: string): number {
    if (!Number.isFinite(total) || total <= 0) return 0
    const others = allocations.reduce((sum, row) => {
      if (row.key === key) return sum
      const n = Number(row.amount)
      return sum + (Number.isFinite(n) && n > 0 ? n : 0)
    }, 0)
    return Math.round((total - others) * 100) / 100
  }

  function updateAllocation(
    key: string,
    patch: Partial<Pick<AllocationDraft, "categoryId" | "amount">>,
  ) {
    setAllocationDirty(true)
    setAllocations((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    )
  }

  function onCategoryChange(key: string, categoryId: string) {
    setAmountError((prev) => (prev?.key === key ? null : prev))
    const row = allocations.find((r) => r.key === key)
    const current = Number(row?.amount)
    const left = remainingExcluding(key)
    let nextAmount = row?.amount ?? ""

    if (!Number.isFinite(current) || current <= 0 || nextAmount === "") {
      const fill = cappedDesired(categoryId, left)
      nextAmount = formatAmountValue(fill)
    } else if (capToBalance && current > balanceFor(categoryId) + 0.001) {
      nextAmount = formatAmountValue(balanceFor(categoryId))
    }

    updateAllocation(key, { categoryId, amount: nextAmount })
  }

  function onAmountEdit(key: string, categoryId: string, raw: string) {
    if (raw !== "" && !/^\d*\.?\d*$/.test(raw)) return

    const n = Number(raw)
    if (
      capToBalance &&
      categoryId &&
      raw !== "" &&
      raw !== "." &&
      Number.isFinite(n) &&
      n > 0
    ) {
      const max = balanceFor(categoryId)
      if (n > max + 0.001) {
        setAmountError({
          key,
          message: `Only ${formatMoney(max)} in this category`,
        })
        return
      }
    }

    setAmountError((prev) => (prev?.key === key ? null : prev))
    updateAllocation(key, { amount: raw })
  }

  function removeAllocation(key: string) {
    setAmountError((prev) => (prev?.key === key ? null : prev))
    setAllocationDirty(true)
    setAllocations((prev) =>
      prev.length <= 1 ? prev : prev.filter((row) => row.key !== key),
    )
  }

  function addAllocation() {
    const draft = newDraft()
    if (remaining > 0) {
      draft.amount = formatAmountValue(remaining)
    }
    setAmountError(null)
    setAllocationDirty(true)
    setAllocations((prev) => [...prev, draft])
  }

  function submit() {
    if (!ready) return
    const trimmed = note.trim()
    const first = parsedAllocations[0]!
    onSubmit({
      categoryId: first.categoryId,
      amount: first.amount,
      date,
      allocations: parsedAllocations,
      ...(mode === "withdraw" ? { kind } : {}),
      ...(mode === "withdraw" && kind === "borrow" && editing
        ? { paidBack: deleted ? false : paidBack, deleted, deleteRefunded }
        : {}),
      ...(trimmed ? { note: trimmed } : {}),
    })
    onOpenChange(false)
  }

  const title = editing
    ? mode === "withdraw"
      ? "Edit withdraw"
      : "Edit deposit"
    : mode === "withdraw"
      ? "Withdraw"
      : "Deposit"
  const showBalance = mode === "withdraw" || options.some((o) => o.amount !== 0)
  const primaryLabel = editing ? "Save" : title
  const showBorrowBadge = editing && mode === "withdraw" && kind === "borrow"
  const borrowBadgeLabel = deleted
    ? deleteRefunded
      ? "Deleted · put back"
      : "Deleted · no refund"
    : paidBack
      ? "Paid back"
      : "Unpaid"
  const showKindTabs = mode === "withdraw"
  const showDollar = editing && mode === "withdraw"
  const showAllocationHint =
    allocationDirty && Number.isFinite(total) && total > 0

  const kindTabClass = (active: boolean) =>
    cn(
      "flex-1 rounded-md px-2.5 py-1.5 text-center text-xs font-medium transition-colors sm:text-sm",
      active
        ? "bg-white text-foreground shadow-sm"
        : "bg-transparent text-muted-foreground hover:text-foreground",
    )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <div className="flex items-center justify-between gap-3">
            <DialogTitle>{title}</DialogTitle>
            {showBorrowBadge ? (
              <span
                className={cn(
                  "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium",
                  deleted
                    ? "bg-neutral-100 text-neutral-700"
                    : paidBack
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-[#F8E4E7] text-[#8A4A55]",
                )}
              >
                {borrowBadgeLabel}
              </span>
            ) : null}
          </div>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <Input
            id={`${mode}-date`}
            type="date"
            aria-label="Date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />

          <div
            className={cn(
              "grid items-center gap-2",
              showKindTabs ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-1",
            )}
          >
            {showDollar ? (
              <div className="flex h-10 w-full min-w-0 items-center rounded-lg border border-input bg-transparent px-2.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                <span className="pr-1 text-sm text-neutral-500">$</span>
                <input
                  id={`${mode}-total`}
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  placeholder="Enter amount"
                  aria-label="Enter amount"
                  className={cn(
                    "h-full w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted-foreground/50 md:text-sm",
                    noSpinnerClass,
                  )}
                  value={totalAmount}
                  onChange={(e) => setTotalAmount(e.target.value)}
                />
              </div>
            ) : (
              <Input
                id={`${mode}-total`}
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                placeholder="Enter amount"
                aria-label="Enter amount"
                className={noSpinnerClass}
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
              />
            )}
            {showKindTabs ? (
              <div
                className="inline-flex shrink-0 rounded-lg bg-neutral-100 p-0.5"
                role="tablist"
                aria-label="Withdrawal type"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "transfer"}
                  className={kindTabClass(kind === "transfer")}
                  onClick={() => {
                    setKind("transfer")
                    setPaidBack(false)
                  }}
                >
                  Transfer
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={kind === "borrow"}
                  className={kindTabClass(kind === "borrow")}
                  onClick={() => setKind("borrow")}
                >
                  Borrow
                </button>
              </div>
            ) : null}
          </div>

          <div className="grid gap-2">
            <div className="grid gap-2">
              {allocations.map((row) => {
                const available = options.filter(
                  (o) =>
                    o.id === row.categoryId || !usedCategoryIds.has(o.id),
                )
                const rowError =
                  amountError?.key === row.key ? amountError.message : null
                return (
                  <div key={row.key} className="grid gap-1">
                    <div className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-2">
                      <Select
                        value={row.categoryId || undefined}
                        onValueChange={(value) =>
                          onCategoryChange(row.key, value)
                        }
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select a category" />
                        </SelectTrigger>
                        <SelectContent>
                          {available.map((opt) => (
                            <SelectItem key={opt.id} value={opt.id}>
                              {showBalance
                                ? `${opt.name} (${formatMoney(opt.amount)})`
                                : opt.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        inputMode="decimal"
                        placeholder="Amount"
                        aria-label="Amount"
                        className={noSpinnerClass}
                        value={row.amount}
                        onChange={(e) =>
                          onAmountEdit(
                            row.key,
                            row.categoryId,
                            e.target.value,
                          )
                        }
                      />
                      <button
                        type="button"
                        title="Remove"
                        aria-label="Remove allocation"
                        disabled={allocations.length <= 1}
                        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => removeAllocation(row.key)}
                      >
                        <Trash2 className="size-4" strokeWidth={1.75} />
                      </button>
                    </div>
                    {rowError ? (
                      <p className="text-xs text-red-600">{rowError}</p>
                    ) : null}
                  </div>
                )
              })}
            </div>

            <div className="flex items-center justify-between gap-2">
              {options.length > allocations.length ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 justify-start px-2 text-muted-foreground hover:text-foreground"
                  onClick={addAllocation}
                >
                  <Plus className="size-4" strokeWidth={1.75} />
                  Add category
                </Button>
              ) : (
                <span />
              )}
              {showAllocationHint ? (
                <p
                  className={cn(
                    "text-xs tabular-nums",
                    remaining < 0 ? "text-red-600" : "text-muted-foreground",
                  )}
                >
                  {Math.abs(remaining) <= 0.001
                    ? "Fully allocated"
                    : remaining > 0
                      ? `${formatMoney(remaining)} left`
                      : `${formatMoney(Math.abs(remaining))} over`}
                </p>
              ) : null}
            </div>
          </div>

          {editing && mode === "withdraw" && kind === "borrow" && !deleted ? (
            <button
              type="button"
              className="rounded-lg border border-input bg-white px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-neutral-300"
              onClick={() => {
                if (paidBack) {
                  if (onUndoPaidBack) {
                    onUndoPaidBack()
                    onOpenChange(false)
                    return
                  }
                  setPaidBack(false)
                  return
                }
                setPaidBack(true)
              }}
            >
              <span className="block font-medium">
                {paidBack ? "Undo" : "Mark paid back"}
              </span>
              <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                {paidBack
                  ? "Put this back on Borrowed as unpaid"
                  : "Same as checking it off on Borrowed"}
              </span>
            </button>
          ) : null}

          {editing && mode === "withdraw" && kind === "borrow" ? (
            <div className="grid gap-2">
              <button
                type="button"
                className="rounded-lg border border-input bg-white px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-neutral-300"
                onClick={() => {
                  setDeleted((prev) => !prev)
                  if (!deleted) setPaidBack(false)
                }}
              >
                <span className="block font-medium">
                  {deleted ? "Deleted" : "Mark deleted"}
                </span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                  {deleted
                    ? "Turn off to put this borrow back on Borrowed"
                    : "Remove from Borrowed and keep it in history"}
                </span>
              </button>
              {deleted ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                      deleteRefunded
                        ? "border-neutral-800 bg-white text-foreground"
                        : "border-input bg-white text-muted-foreground hover:border-neutral-300",
                    )}
                    onClick={() => setDeleteRefunded(true)}
                  >
                    <span className="block font-medium text-foreground">
                      Money put back
                    </span>
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                      Cash returns to the category
                    </span>
                  </button>
                  <button
                    type="button"
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                      !deleteRefunded
                        ? "border-neutral-800 bg-white text-foreground"
                        : "border-input bg-white text-muted-foreground hover:border-neutral-300",
                    )}
                    onClick={() => setDeleteRefunded(false)}
                  >
                    <span className="block font-medium text-foreground">
                      No refund
                    </span>
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                      Cash stays off the category
                    </span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <Input
            id={`${mode}-note`}
            type="text"
            placeholder="Comment"
            aria-label="Comment"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        <DialogFooter
          className={cn(onDelete ? "sm:justify-between" : undefined)}
        >
          {onDelete ? (
            <Button
              type="button"
              variant="ghost"
              className="text-red-600 hover:bg-transparent hover:text-red-700 sm:mr-auto"
              onClick={() => {
                onDelete()
                onOpenChange(false)
              }}
            >
              Delete
            </Button>
          ) : null}
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground hover:bg-transparent hover:text-foreground"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="button" disabled={!ready} onClick={submit}>
              {primaryLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
