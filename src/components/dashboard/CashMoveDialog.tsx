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
import { Label } from "@/components/ui/label"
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
  kind?: WithdrawalKind
  note?: string
  /** One ledger entry per allocation when splitting a total. */
  allocations?: CashMoveAllocation[]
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
  /** When true (withdraw), each allocation is capped to that category's balance. */
  capToBalance?: boolean
  onSubmit: (input: CashMoveSubmit) => void
}

function newDraft(categoryId = ""): AllocationDraft {
  return {
    key: crypto.randomUUID(),
    categoryId,
    amount: "",
  }
}

export function CashMoveDialog({
  open,
  onOpenChange,
  mode,
  options,
  capToBalance = mode === "withdraw",
  onSubmit,
}: Props) {
  const [kind, setKind] = useState<WithdrawalKind>("transfer")
  const [note, setNote] = useState("")
  const [totalAmount, setTotalAmount] = useState("")
  const [allocations, setAllocations] = useState<AllocationDraft[]>([newDraft()])

  useEffect(() => {
    if (!open) return
    setKind("transfer")
    setNote("")
    setTotalAmount("")
    setAllocations([newDraft(options[0]?.id ?? "")])
  }, [open, options])

  const total = Number(totalAmount)
  const balanceById = useMemo(() => {
    const map = new Map<string, number>()
    for (const opt of options) map.set(opt.id, opt.amount)
    return map
  }, [options])

  const parsedAllocations = useMemo(() => {
    return allocations
      .map((row) => {
        let amount = Number(row.amount)
        if (!row.categoryId || !Number.isFinite(amount) || amount <= 0) {
          return null
        }
        if (capToBalance) {
          const max = balanceById.get(row.categoryId) ?? 0
          amount = Math.min(amount, max)
        }
        if (amount <= 0) return null
        return { categoryId: row.categoryId, amount }
      })
      .filter((row): row is CashMoveAllocation => row !== null)
  }, [allocations, balanceById, capToBalance])

  const overBalance = useMemo(() => {
    if (!capToBalance) return false
    return allocations.some((row) => {
      const n = Number(row.amount)
      if (!row.categoryId || !Number.isFinite(n) || n <= 0) return false
      const max = balanceById.get(row.categoryId) ?? 0
      return n > max + 0.001
    })
  }, [allocations, balanceById, capToBalance])

  const allocated = parsedAllocations.reduce((sum, row) => sum + row.amount, 0)
  const remaining =
    Number.isFinite(total) && total > 0
      ? Math.round((total - allocated) * 100) / 100
      : 0

  const usedCategoryIds = new Set(
    allocations.map((row) => row.categoryId).filter(Boolean),
  )

  const ready =
    Number.isFinite(total) &&
    total > 0 &&
    parsedAllocations.length > 0 &&
    Math.abs(remaining) <= 0.001 &&
    !overBalance &&
    options.length > 0

  function updateAllocation(
    key: string,
    patch: Partial<Pick<AllocationDraft, "categoryId" | "amount">>,
  ) {
    setAllocations((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    )
  }

  function removeAllocation(key: string) {
    setAllocations((prev) =>
      prev.length <= 1 ? prev : prev.filter((row) => row.key !== key),
    )
  }

  function addAllocation() {
    const nextId =
      options.find((o) => !usedCategoryIds.has(o.id))?.id ?? ""
    const draft = newDraft(nextId)
    if (remaining > 0) draft.amount = String(remaining)
    setAllocations((prev) => [...prev, draft])
  }

  function submit() {
    if (!ready) return
    const trimmed = note.trim()
    const first = parsedAllocations[0]!
    onSubmit({
      categoryId: first.categoryId,
      amount: first.amount,
      allocations: parsedAllocations,
      ...(mode === "withdraw" ? { kind } : {}),
      ...(trimmed ? { note: trimmed } : {}),
    })
    onOpenChange(false)
    setTotalAmount("")
    setNote("")
    setAllocations([newDraft(options[0]?.id ?? "")])
  }

  const title = mode === "withdraw" ? "Withdraw" : "Deposit"
  const showBalance = mode === "withdraw" || options.some((o) => o.amount !== 0)
  const allocateLabel = mode === "withdraw" ? "Take from" : "Allocate to"

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor={`${mode}-total`}>Amount</Label>
            <Input
              id={`${mode}-total`}
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder="0"
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label>{allocateLabel}</Label>
              {Number.isFinite(total) && total > 0 ? (
                <p
                  className={cn(
                    "text-xs tabular-nums",
                    overBalance || remaining < 0
                      ? "text-red-600"
                      : "text-muted-foreground",
                  )}
                >
                  {overBalance
                    ? "Over category balance"
                    : Math.abs(remaining) <= 0.001
                      ? "Fully allocated"
                      : remaining > 0
                        ? `${formatMoney(remaining)} left`
                        : `${formatMoney(Math.abs(remaining))} over`}
                </p>
              ) : null}
            </div>

            <div className="grid gap-2">
              {allocations.map((row) => {
                const available = options.filter(
                  (o) =>
                    o.id === row.categoryId || !usedCategoryIds.has(o.id),
                )
                return (
                  <div
                    key={row.key}
                    className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-center gap-2"
                  >
                    <Select
                      value={row.categoryId}
                      onValueChange={(value) =>
                        updateAllocation(row.key, { categoryId: value })
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Category" />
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
                      placeholder="0"
                      value={row.amount}
                      onChange={(e) =>
                        updateAllocation(row.key, {
                          amount: e.target.value,
                        })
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
                )
              })}
            </div>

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
            ) : null}
          </div>

          {mode === "withdraw" ? (
            <div className="grid gap-2">
              <Label>Type</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={cn(
                    "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                    kind === "transfer"
                      ? "border-foreground bg-muted/60 text-foreground"
                      : "border-neutral-200 text-muted-foreground hover:border-neutral-300 hover:text-foreground",
                  )}
                  onClick={() => setKind("transfer")}
                >
                  <span className="block font-medium">Transfer</span>
                  <span className="mt-0.5 block text-xs leading-snug opacity-80">
                    Use savings for where it belongs
                  </span>
                </button>
                <button
                  type="button"
                  className={cn(
                    "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                    kind === "borrow"
                      ? "border-foreground bg-muted/60 text-foreground"
                      : "border-neutral-200 text-muted-foreground hover:border-neutral-300 hover:text-foreground",
                  )}
                  onClick={() => setKind("borrow")}
                >
                  <span className="block font-medium">Borrow</span>
                  <span className="mt-0.5 block text-xs leading-snug opacity-80">
                    Pull now, put back later
                  </span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="grid gap-2">
            <Label htmlFor={`${mode}-note`}>Comment</Label>
            <Input
              id={`${mode}-note`}
              type="text"
              placeholder="Optional"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground hover:bg-transparent hover:text-foreground"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="button" disabled={!ready} onClick={submit}>
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
