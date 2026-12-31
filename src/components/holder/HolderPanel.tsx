import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, History, Pencil, Settings, Trash2, Undo2 } from "lucide-react"
import {
  BorrowedMoneyCard,
  DeleteBorrowDialog,
  openBorrowedRows,
} from "@/components/dashboard/BorrowedMoneyCard"
import {
  CashMoveDialog,
  type CashMoveInitialValues,
  type CashMoveOption,
} from "@/components/dashboard/CashMoveDialog"
import { CategoryDrawer } from "@/components/dashboard/CategoryDrawer"
import { TotalsSourcesEditor } from "@/components/dashboard/TotalsSourcesEditor"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  accountCategoryBalances,
  accountTotalBalance,
  pendingTransferPaychecks,
  sourceBucketsForAccount,
  sourceBucketsForJi,
  transferRowsForPaycheck,
} from "@/lib/ji-transfer"
import { deletedBorrowHistoryLabel } from "@/lib/borrow-status"
import { formatMoney, formatPayDate } from "@/lib/format"
import { blushHoverClass, cn } from "@/lib/utils"
import type {
  Bucket,
  Category,
  Deposit,
  JiTransferLog,
  JiTransferSource,
  Withdrawal,
  WithdrawalKind,
  YearBudget,
} from "@/types/budget"

type CashMovePart = {
  id: string
  categoryId: string
  categoryName: string
  amount: number
}

type CashMoveHistoryGroup = {
  key: string
  kind: "deposit" | "withdrawal"
  date: string
  createdAt?: string
  sortKey: string
  total: number
  note?: string
  withdrawalKind?: WithdrawalKind
  /** Borrow withdraw that was checked off as paid back. */
  paidBack?: boolean
  /** Borrow was deleted; stays in history. */
  deletedAt?: string
  /** With deletedAt: true = money put back. */
  deleteRefunded?: boolean
  /** Deposit created by Borrowed → check. */
  isRepay?: boolean
  undoneAt?: string
  parts: CashMovePart[]
  depositIds: string[]
  withdrawalIds: string[]
}

type Props = {
  workspace: YearBudget
  doneKeys: Set<string>
  selectedPaycheckId: string
  onSelectedPaycheckChange: (id: string) => void
  onConfirmTransfer: (input: {
    paycheckId: string
    paycheckDate: string
    total: number
    categoryIds: string[]
  }) => void
  onSaveTransferSources: (sources: JiTransferSource[]) => void
  onSaveAccountSources: (sources: JiTransferSource[]) => void
  onSaveTransferLog: (log: JiTransferLog[]) => void
  onSkipTransferRow: (input: {
    paycheckId: string
    paycheckDate: string
    categoryId: string
    amount: number
  }) => void
  onWithdraw: (input: {
    categoryId: string
    amount: number
    date?: string
    kind?: "transfer" | "borrow"
    note?: string
    allocations?: { categoryId: string; amount: number }[]
  }) => void
  onDeposit: (input: {
    categoryId: string
    amount: number
    date?: string
    note?: string
    allocations?: { categoryId: string; amount: number }[]
  }) => void
  onUndoCashMoves: (input: {
    depositIds: string[]
    withdrawalIds: string[]
  }) => void
  onDeleteCashMoves: (input: {
    depositIds: string[]
    withdrawalIds: string[]
  }) => void
  onDeleteBorrow: (input: {
    withdrawalIds: string[]
    refund: boolean
  }) => void
  onUpdateBorrowDelete: (input: {
    withdrawalIds: string[]
    deleted: boolean
    refund?: boolean
  }) => void
  onReplaceCashMove: (input: {
    mode: "deposit" | "withdrawal"
    replaceDepositIds: string[]
    replaceWithdrawalIds: string[]
    date: string
    createdAt?: string
    allocations: { categoryId: string; amount: number }[]
    kind?: "transfer" | "borrow"
    note?: string
    paidBack?: boolean
    deleted?: boolean
    deleteRefunded?: boolean
  }) => void
  onRepayBorrow: (withdrawalIds: string[] | string) => void
  onCategoryNoteChange: (categoryId: string, note: string) => void
}

function categoryNameById(buckets: Bucket[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const bucket of buckets) {
    for (const category of bucket.categories) {
      map.set(category.id, category.name)
    }
  }
  return map
}

function buildCashMoveHistory(
  deposits: Deposit[],
  withdrawals: Withdrawal[],
  buckets: Bucket[],
): CashMoveHistoryGroup[] {
  const names = categoryNameById(buckets)
  const groups = new Map<string, CashMoveHistoryGroup>()

  function upsert(
    kind: "deposit" | "withdrawal",
    row: Deposit | Withdrawal,
    ids: { depositIds: string[]; withdrawalIds: string[] },
  ) {
    const key = row.batchId
      ? `${kind}:${row.batchId}`
      : `${kind}:${row.id}`
    const existing = groups.get(key)
    const part: CashMovePart = {
      id: row.id,
      categoryId: row.categoryId,
      categoryName: names.get(row.categoryId) ?? "Savings",
      amount: row.amount,
    }
    if (existing) {
      existing.parts.push(part)
      existing.total += row.amount
      existing.depositIds.push(...ids.depositIds)
      existing.withdrawalIds.push(...ids.withdrawalIds)
      // Prefer the latest business date in the batch (edits rewrite all parts).
      if (row.date && row.date > existing.date) existing.date = row.date
      if (row.undoneAt && !existing.undoneAt) existing.undoneAt = row.undoneAt
      if (!existing.note && row.note) existing.note = row.note
      if (
        kind === "withdrawal" &&
        "repaidAt" in row &&
        row.repaidAt &&
        existing.paidBack !== false
      ) {
        existing.paidBack = true
      }
      if (
        kind === "withdrawal" &&
        "repaidAt" in row &&
        !row.repaidAt
      ) {
        existing.paidBack = false
      }
      if (kind === "withdrawal" && "deletedAt" in row && row.deletedAt) {
        existing.deletedAt = existing.deletedAt ?? row.deletedAt
        existing.deleteRefunded = row.deleteRefunded === true
      }
      return
    }
    const withdrawalKind =
      kind === "withdrawal" && "kind" in row ? row.kind : undefined
    const isRepay =
      kind === "deposit" && "repayWithdrawalId" in row
        ? Boolean(row.repayWithdrawalId)
        : false
    const paidBack =
      kind === "withdrawal" && "repaidAt" in row
        ? Boolean(row.repaidAt)
        : undefined
    const deletedAt =
      kind === "withdrawal" && "deletedAt" in row ? row.deletedAt : undefined
    const deleteRefunded =
      kind === "withdrawal" && "deleteRefunded" in row
        ? row.deleteRefunded
        : undefined
    groups.set(key, {
      key,
      kind,
      date: row.date,
      createdAt: row.createdAt,
      // Sort by the money date first; createdAt only breaks ties.
      sortKey: `${row.date}\0${row.createdAt ?? row.undoneAt ?? deletedAt ?? ""}`,
      total: row.amount,
      note: row.note,
      withdrawalKind,
      paidBack,
      deletedAt,
      deleteRefunded,
      isRepay,
      undoneAt: row.undoneAt,
      parts: [part],
      depositIds: [...ids.depositIds],
      withdrawalIds: [...ids.withdrawalIds],
    })
  }

  for (const d of deposits) {
    // Legacy auto-payback deposits are not separate history rows anymore.
    if (d.repayWithdrawalId) continue
    upsert("deposit", d, { depositIds: [d.id], withdrawalIds: [] })
  }
  for (const w of withdrawals) {
    upsert("withdrawal", w, { depositIds: [], withdrawalIds: [w.id] })
  }

  return [...groups.values()].sort((a, b) => {
    const byDate = b.date.localeCompare(a.date)
    if (byDate !== 0) return byDate
    const aTie = a.createdAt ?? a.undoneAt ?? a.sortKey
    const bTie = b.createdAt ?? b.undoneAt ?? b.sortKey
    return bTie.localeCompare(aTie)
  })
}

function findCategory(
  buckets: Bucket[],
  categoryId: string,
): { category: Category; bucket: Bucket } | null {
  for (const bucket of buckets) {
    const category = bucket.categories.find((c) => c.id === categoryId)
    if (category) return { category, bucket }
  }
  return null
}

export function HolderPanel({
  workspace,
  doneKeys,
  selectedPaycheckId,
  onSelectedPaycheckChange,
  onConfirmTransfer,
  onSaveTransferSources,
  onSaveAccountSources,
  onSaveTransferLog,
  onSkipTransferRow,
  onWithdraw,
  onDeposit,
  onUndoCashMoves,
  onDeleteCashMoves,
  onDeleteBorrow,
  onUpdateBorrowDelete,
  onReplaceCashMove,
  onRepayBorrow,
  onCategoryNoteChange,
}: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [cashMoveHistoryOpen, setCashMoveHistoryOpen] = useState(false)
  const [expandedCashMoveKeys, setExpandedCashMoveKeys] = useState<Set<string>>(
    new Set(),
  )
  const [editingCashMove, setEditingCashMove] =
    useState<CashMoveHistoryGroup | null>(null)
  const [pendingBorrowDelete, setPendingBorrowDelete] =
    useState<CashMoveHistoryGroup | null>(null)
  const [withdrawOpen, setWithdrawOpen] = useState(false)
  const [depositOpen, setDepositOpen] = useState(false)
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(
    null,
  )
  const didInitSelection = useRef(false)

  const sources = workspace.jiTransferSources
  const accountSources = workspace.jiAccountSources
  const log = workspace.jiTransferLog ?? []
  const skips = workspace.jiTransferSkips ?? []
  const withdrawals = workspace.withdrawals ?? []
  const deposits = workspace.deposits ?? []
  const activeWithdrawals = useMemo(
    () => withdrawals.filter((w) => !w.undoneAt),
    [withdrawals],
  )
  const activeDeposits = useMemo(
    () => deposits.filter((d) => !d.undoneAt),
    [deposits],
  )

  const pendingPaychecks = useMemo(
    () =>
      pendingTransferPaychecks(
        workspace.paychecks,
        workspace.buckets,
        doneKeys,
        sources,
        log,
        skips,
      ),
    [workspace.paychecks, workspace.buckets, doneKeys, sources, log, skips],
  )

  useEffect(() => {
    if (pendingPaychecks.length === 0) return
    const earliestId = pendingPaychecks[0]!.id
    if (!didInitSelection.current) {
      didInitSelection.current = true
      if (selectedPaycheckId !== earliestId) {
        onSelectedPaycheckChange(earliestId)
      }
      return
    }
    const stillPending = pendingPaychecks.some(
      (p) => p.id === selectedPaycheckId,
    )
    if (!stillPending) {
      onSelectedPaycheckChange(earliestId)
    }
  }, [pendingPaychecks, selectedPaycheckId, onSelectedPaycheckChange])

  const selectedPaycheck =
    pendingPaychecks.find((p) => p.id === selectedPaycheckId) ??
    pendingPaychecks[0] ??
    null

  const rows = selectedPaycheck
    ? transferRowsForPaycheck(
        workspace.buckets,
        selectedPaycheck,
        doneKeys,
        sources,
        log,
        skips,
      )
    : []

  const transferTotal = rows.reduce((sum, row) => sum + row.amount, 0)

  const historyRows = useMemo(() => {
    return [...log].sort((a, b) => {
      const aKey = a.undoneAt ?? a.confirmedAt
      const bKey = b.undoneAt ?? b.confirmedAt
      return bKey.localeCompare(aKey)
    })
  }, [log])

  const accountRows = useMemo(
    () =>
      accountCategoryBalances(
        workspace.buckets,
        log,
        activeWithdrawals,
        accountSources,
        activeDeposits,
      ),
    [workspace.buckets, log, activeWithdrawals, accountSources, activeDeposits],
  )

  const accountTotal = useMemo(
    () =>
      accountTotalBalance(
        workspace.buckets,
        log,
        activeWithdrawals,
        accountSources,
        activeDeposits,
      ),
    [workspace.buckets, log, activeWithdrawals, accountSources, activeDeposits],
  )

  const jiSourceBuckets = sourceBucketsForJi(workspace.buckets)
  const accountSourceBuckets = sourceBucketsForAccount(workspace.buckets)

  const selectedDetail = selectedCategoryId
    ? findCategory(workspace.buckets, selectedCategoryId)
    : null

  const withdrawOptions = accountRows.filter((row) => row.amount > 0)
  const depositOptions = accountRows

  const borrowedRows = useMemo(
    () => openBorrowedRows(activeWithdrawals, workspace.buckets),
    [activeWithdrawals, workspace.buckets],
  )

  const cashMoveHistory = useMemo(
    () => buildCashMoveHistory(deposits, withdrawals, workspace.buckets),
    [deposits, withdrawals, workspace.buckets],
  )

  useEffect(() => {
    if (!cashMoveHistoryOpen) setExpandedCashMoveKeys(new Set())
  }, [cashMoveHistoryOpen])

  function undoTransferEntry(id: string) {
    const entry = log.find((row) => row.id === id)
    if (!entry || entry.undoneAt) return
    const now = new Date().toISOString()
    onSaveTransferLog(
      log.map((row) => (row.id === id ? { ...row, undoneAt: now } : row)),
    )
  }

  function toggleCashMoveExpand(key: string) {
    setExpandedCashMoveKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function undoCashMoveGroup(group: CashMoveHistoryGroup) {
    if (group.undoneAt) return
    onUndoCashMoves({
      depositIds: group.depositIds,
      withdrawalIds: group.withdrawalIds,
    })
  }

  function deleteCashMoveGroup(group: CashMoveHistoryGroup) {
    if (group.kind === "withdrawal" && group.withdrawalKind === "borrow") {
      setPendingBorrowDelete(group)
      setEditingCashMove(null)
      return
    }
    onDeleteCashMoves({
      depositIds: group.depositIds,
      withdrawalIds: group.withdrawalIds,
    })
  }

  function isOpenBorrow(group: CashMoveHistoryGroup): boolean {
    return (
      group.kind === "withdrawal" &&
      group.withdrawalKind === "borrow" &&
      !group.paidBack &&
      !group.undoneAt &&
      !group.deletedAt
    )
  }

  const editCashMoveOptions = useMemo((): CashMoveOption[] => {
    if (!editingCashMove) return depositOptions
    if (editingCashMove.kind === "deposit") return depositOptions
    // Undone moves and paid-back borrows are already ignored in balances — no credit.
    if (
      editingCashMove.undoneAt ||
      (editingCashMove.withdrawalKind === "borrow" &&
        editingCashMove.deletedAt &&
        editingCashMove.deleteRefunded) ||
      (editingCashMove.withdrawalKind === "borrow" &&
        editingCashMove.paidBack &&
        !editingCashMove.deletedAt)
    ) {
      return accountRows
    }
    // Active withdrawals already reduced balances — credit them back for editing.
    const credit = new Map<string, number>()
    for (const part of editingCashMove.parts) {
      credit.set(
        part.categoryId,
        (credit.get(part.categoryId) ?? 0) + part.amount,
      )
    }
    return accountRows.map((row) => ({
      ...row,
      amount: row.amount + (credit.get(row.id) ?? 0),
    }))
  }, [editingCashMove, depositOptions, accountRows])

  const editCashMoveInitial = useMemo((): CashMoveInitialValues | null => {
    if (!editingCashMove) return null
    return {
      total: editingCashMove.total,
      date: editingCashMove.date,
      allocations: editingCashMove.parts.map((part) => ({
        categoryId: part.categoryId,
        amount: part.amount,
      })),
      kind: editingCashMove.withdrawalKind,
      note: editingCashMove.note,
      paidBack: editingCashMove.paidBack,
      deleted: Boolean(editingCashMove.deletedAt),
      deleteRefunded: editingCashMove.deleteRefunded,
    }
  }, [editingCashMove])

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="flex flex-col gap-4">
        <section className="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
        <div className="border-b border-neutral-200 py-3 pl-6 pr-4">
          <div className="flex h-8 items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-foreground">
              Transfer
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                title="Transfer history"
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setHistoryOpen(true)}
              >
                <History className="size-4" />
              </button>
              <button
                type="button"
                title="Choose groups and categories"
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings className="size-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col pl-6 pr-4">
          {pendingPaychecks.length > 0 ? (
            <div className="flex flex-wrap gap-2 pt-4">
              {pendingPaychecks.map((p) => {
                const selected = p.id === selectedPaycheck?.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onSelectedPaycheckChange(p.id)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-sm tabular-nums transition-colors",
                      selected
                        ? "border-[#E5D4D7] bg-[#F7EBEE] text-[#3A121C]"
                        : "border-neutral-300 bg-white text-foreground hover:border-neutral-400 hover:bg-[#FDF9FA]/60",
                    )}
                  >
                    {formatPayDate(p.date)}
                  </button>
                )
              })}
            </div>
          ) : null}

          {selectedPaycheck && rows.length > 0 ? (
            <>
              <ul className="space-y-0 pt-4">
                {rows.map((row) => (
                  <li
                    key={row.categoryId}
                    className="flex items-center justify-between gap-3 py-2 text-sm"
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {row.categoryName}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="tabular-nums text-foreground">
                        {formatMoney(row.amount)}
                      </span>
                      <button
                        type="button"
                        title="Remove — she kept this money"
                        aria-label={`Remove ${row.categoryName} from transfer`}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        onClick={() => {
                          if (!selectedPaycheck) return
                          onSkipTransferRow({
                            paycheckId: selectedPaycheck.id,
                            paycheckDate: selectedPaycheck.date,
                            categoryId: row.categoryId,
                            amount: row.amount,
                          })
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-neutral-200 py-4 text-sm font-semibold">
                <span>Total</span>
                <span className="tabular-nums">
                  {formatMoney(transferTotal)}
                </span>
              </div>
            </>
          ) : (
            <p className="py-8 text-sm text-muted-foreground">
              There isn’t anything ready to transfer yet. Once Liz checks off
              allocations, they’ll show up here.
            </p>
          )}
        </div>

        <div className="flex justify-end py-3 pl-6 pr-[6px]">
          <Button
            type="button"
            disabled={!selectedPaycheck || rows.length === 0}
            onClick={() => {
              if (!selectedPaycheck) return
              onConfirmTransfer({
                paycheckId: selectedPaycheck.id,
                paycheckDate: selectedPaycheck.date,
                total: transferTotal,
                categoryIds: rows.map((r) => r.categoryId),
              })
            }}
          >
            Done
          </Button>
        </div>
      </section>

      <BorrowedMoneyCard
        variant="section"
        rows={borrowedRows}
        onRepay={onRepayBorrow}
        onDelete={(withdrawalIds, refund) =>
          onDeleteBorrow({ withdrawalIds, refund })
        }
        onOpenHistory={() => setCashMoveHistoryOpen(true)}
      />
      </div>

      <section className="flex flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white">
        <div className="border-b border-neutral-200 py-3 pl-6 pr-4">
          <div className="flex h-8 items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-foreground">
              Account balance
            </h2>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={depositOptions.length === 0}
                className="rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                onClick={() => setDepositOpen(true)}
              >
                Deposit
              </button>
              <button
                type="button"
                disabled={withdrawOptions.length === 0}
                className="rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                onClick={() => setWithdrawOpen(true)}
              >
                Withdraw
              </button>
              <button
                type="button"
                title="Choose groups and categories"
                className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => setAccountSettingsOpen(true)}
              >
                <Settings className="size-4" />
              </button>
            </div>
          </div>
        </div>
        <div className="flex flex-col">
          {accountRows.length === 0 ? (
            <p className="py-4 pl-6 pr-4 text-sm text-muted-foreground">
              No savings categories yet.
            </p>
          ) : (
            <ul className="space-y-0 pt-3">
              {accountRows.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className={cn(
                      "flex w-full items-center justify-between gap-3 py-2.5 pl-6 pr-4 text-left text-sm transition-[background] duration-150",
                      blushHoverClass,
                    )}
                    onClick={() => setSelectedCategoryId(row.id)}
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {row.name}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 tabular-nums",
                        row.amount === 0
                          ? "text-neutral-400"
                          : "text-foreground",
                      )}
                    >
                      {formatMoney(row.amount)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between border-t border-neutral-200 py-4 pl-6 pr-4 text-sm font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatMoney(accountTotal)}</span>
          </div>
        </div>
      </section>

      <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
        <SheetContent className="overflow-y-auto">
          <TotalsSourcesEditor
            value={sources}
            sourceBuckets={jiSourceBuckets}
            onCancel={() => setSettingsOpen(false)}
            onSave={(next) => {
              onSaveTransferSources(next)
              setSettingsOpen(false)
            }}
          />
        </SheetContent>
      </Sheet>

      <Sheet open={accountSettingsOpen} onOpenChange={setAccountSettingsOpen}>
        <SheetContent className="overflow-y-auto">
          <TotalsSourcesEditor
            value={accountSources}
            sourceBuckets={accountSourceBuckets}
            onCancel={() => setAccountSettingsOpen(false)}
            onSave={(next) => {
              onSaveAccountSources(next)
              setAccountSettingsOpen(false)
            }}
          />
        </SheetContent>
      </Sheet>

      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent className="flex flex-col overflow-hidden p-0">
          <div className="flex min-h-0 flex-1 flex-col p-8 pb-0">
            <SheetHeader className="mb-6">
              <SheetTitle>Transfer history</SheetTitle>
            </SheetHeader>

            {historyRows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Confirmed put-aways will show up here.
              </p>
            ) : (
              <ul className="min-h-0 flex-1 space-y-4 overflow-y-auto pb-6">
                {historyRows.map((entry) => {
                  const undone = Boolean(entry.undoneAt)
                  return (
                    <li key={entry.id} className="text-sm">
                      <div className="flex items-center gap-3">
                        <span className="min-w-0 flex-1 tabular-nums text-foreground">
                          {formatPayDate(entry.paycheckDate)}
                        </span>
                        <span
                          className={cn(
                            "w-20 shrink-0 text-right tabular-nums",
                            undone
                              ? "text-muted-foreground line-through"
                              : "text-foreground",
                          )}
                        >
                          {formatMoney(entry.total)}
                        </span>
                        <button
                          type="button"
                          title={
                            undone
                              ? "Already undone"
                              : "Undo this confirmation"
                          }
                          disabled={undone}
                          className={cn(
                            "inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-colors",
                            undone
                              ? "cursor-default text-neutral-300"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground",
                          )}
                          onClick={() => undoTransferEntry(entry.id)}
                        >
                          <Undo2 className="size-4" />
                        </button>
                      </div>
                      {entry.undoneAt ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Undone {formatPayDate(entry.undoneAt.slice(0, 10))}
                        </p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={cashMoveHistoryOpen} onOpenChange={setCashMoveHistoryOpen}>
        <SheetContent className="flex flex-col overflow-hidden p-0">
          <div className="flex min-h-0 flex-1 flex-col p-8 pb-0">
            <SheetHeader className="mb-6">
              <SheetTitle>Deposit & withdraw history</SheetTitle>
            </SheetHeader>

            {cashMoveHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Deposits and withdrawals will show up here.
              </p>
            ) : (
              <ul className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-6">
                {cashMoveHistory.map((group) => {
                  const undone = Boolean(group.undoneAt)
                  const split = group.parts.length > 1
                  const expanded = expandedCashMoveKeys.has(group.key)
                  const categoryLabel = split
                    ? "Split"
                    : group.isRepay
                      ? `Payback · ${group.parts[0]?.categoryName ?? "Savings"}`
                      : (group.parts[0]?.categoryName ?? "Savings")
                  const unpaid = isOpenBorrow(group)
                  const deletedLabel = deletedBorrowHistoryLabel(group)
                  const refundedDelete = Boolean(
                    group.deletedAt && group.deleteRefunded,
                  )
                  const mutedAmount = undone || refundedDelete
                  return (
                    <li key={group.key} className="text-sm">
                      <div className="flex items-center gap-3">
                        <span className="w-[4.5rem] shrink-0 tabular-nums text-foreground">
                          {formatPayDate(group.date)}
                        </span>
                        {split ? (
                          <button
                            type="button"
                            className={cn(
                              "flex min-w-0 flex-1 items-center gap-1 text-left transition-colors",
                              mutedAmount
                                ? "text-muted-foreground"
                                : "text-foreground hover:text-foreground",
                            )}
                            onClick={() => toggleCashMoveExpand(group.key)}
                          >
                            <span className="min-w-0 truncate">
                              {categoryLabel}
                            </span>
                            <ChevronDown
                              className={cn(
                                "size-4 shrink-0 text-muted-foreground transition-transform",
                                expanded ? "rotate-180" : null,
                              )}
                            />
                          </button>
                        ) : (
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate",
                              mutedAmount
                                ? "text-muted-foreground"
                                : "text-foreground",
                            )}
                          >
                            {categoryLabel}
                          </span>
                        )}
                        <span className="w-14 shrink-0 text-center text-xs">
                          {unpaid ? (
                            <span className="rounded-full bg-[#F8E4E7] px-2 py-0.5 font-medium text-[#8A4A55]">
                              Unpaid
                            </span>
                          ) : null}
                        </span>
                        <span
                          className={cn(
                            "w-20 shrink-0 text-right tabular-nums",
                            mutedAmount
                              ? "text-muted-foreground line-through"
                              : "text-foreground",
                          )}
                        >
                          {group.kind === "withdrawal" ? "−" : "+"}
                          {formatMoney(group.total)}
                        </span>
                        <button
                          type="button"
                          title="Edit this move"
                          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          onClick={() => setEditingCashMove(group)}
                        >
                          <Pencil className="size-4" />
                        </button>
                      </div>
                      {split && expanded ? (
                        <ul className="mt-2 space-y-1.5 rounded-md bg-neutral-50 px-3 py-2">
                          {group.parts.map((part) => (
                            <li
                              key={part.id}
                              className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
                            >
                              <span className="min-w-0 truncate">
                                {part.categoryName}
                              </span>
                              <span className="shrink-0 tabular-nums">
                                {formatMoney(part.amount)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {group.undoneAt ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Undone {formatPayDate(group.undoneAt.slice(0, 10))}
                        </p>
                      ) : null}
                      {deletedLabel ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {deletedLabel}
                          {group.deletedAt
                            ? ` ${formatPayDate(group.deletedAt.slice(0, 10))}`
                            : ""}
                        </p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <CashMoveDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        mode="withdraw"
        options={withdrawOptions}
        onSubmit={onWithdraw}
      />

      <CashMoveDialog
        open={depositOpen}
        onOpenChange={setDepositOpen}
        mode="deposit"
        options={depositOptions}
        capToBalance={false}
        onSubmit={onDeposit}
      />

      <CashMoveDialog
        open={editingCashMove !== null}
        onOpenChange={(open) => {
          if (!open) setEditingCashMove(null)
        }}
        mode={editingCashMove?.kind === "withdrawal" ? "withdraw" : "deposit"}
        options={editCashMoveOptions}
        capToBalance={editingCashMove?.kind === "withdrawal"}
        initialValues={editCashMoveInitial}
        onDelete={
          editingCashMove
            ? () => {
                deleteCashMoveGroup(editingCashMove)
                setEditingCashMove(null)
              }
            : undefined
        }
          onUndoPaidBack={
          editingCashMove &&
          editingCashMove.kind === "withdrawal" &&
          editingCashMove.withdrawalKind === "borrow" &&
          editingCashMove.paidBack &&
          !editingCashMove.undoneAt &&
          !editingCashMove.deletedAt
            ? () => {
                undoCashMoveGroup(editingCashMove)
                setEditingCashMove(null)
              }
            : undefined
        }
        onSubmit={(input) => {
          if (!editingCashMove) return
          const allocations = input.allocations ?? [
            { categoryId: input.categoryId, amount: input.amount },
          ]
          const sameAllocations =
            allocations.length === editingCashMove.parts.length &&
            allocations.every((row, index) => {
              const part = editingCashMove.parts[index]
              return (
                part &&
                part.categoryId === row.categoryId &&
                part.amount === row.amount
              )
            })
          const statusOnlyBorrow =
            editingCashMove.kind === "withdrawal" &&
            editingCashMove.withdrawalKind === "borrow" &&
            input.kind === "borrow" &&
            (input.date || editingCashMove.date) === editingCashMove.date &&
            (input.note ?? "") === (editingCashMove.note ?? "") &&
            Boolean(input.paidBack) === Boolean(editingCashMove.paidBack) &&
            sameAllocations
          if (statusOnlyBorrow) {
            onUpdateBorrowDelete({
              withdrawalIds: editingCashMove.withdrawalIds,
              deleted: Boolean(input.deleted),
              refund: input.deleteRefunded,
            })
            setEditingCashMove(null)
            return
          }
          onReplaceCashMove({
            mode: editingCashMove.kind,
            replaceDepositIds: editingCashMove.depositIds,
            replaceWithdrawalIds: editingCashMove.withdrawalIds,
            date: input.date || editingCashMove.date,
            createdAt: editingCashMove.createdAt,
            allocations,
            kind: input.kind,
            note: input.note,
            paidBack: input.paidBack,
            deleted: input.deleted,
            deleteRefunded: input.deleteRefunded,
          })
          setEditingCashMove(null)
        }}
      />

      <DeleteBorrowDialog
        row={
          pendingBorrowDelete
            ? {
                total: pendingBorrowDelete.total,
                date: pendingBorrowDelete.date,
                parts: pendingBorrowDelete.parts.map((part) => ({
                  withdrawalId: part.id,
                  categoryId: part.categoryId,
                  categoryName: part.categoryName,
                  amount: part.amount,
                })),
              }
            : null
        }
        onOpenChange={(open) => {
          if (!open) setPendingBorrowDelete(null)
        }}
        onConfirm={(refund) => {
          if (!pendingBorrowDelete) return
          onDeleteBorrow({
            withdrawalIds: pendingBorrowDelete.withdrawalIds,
            refund,
          })
          setPendingBorrowDelete(null)
        }}
      />

      <CategoryDrawer
        open={!!selectedDetail}
        onOpenChange={(open) => {
          if (!open) setSelectedCategoryId(null)
        }}
        category={selectedDetail?.category ?? null}
        bucket={selectedDetail?.bucket ?? null}
        paychecks={workspace.paychecks}
        doneKeys={doneKeys}
        withdrawals={withdrawals}
        deposits={deposits}
        transferLog={log}
        onCategoryNoteChange={onCategoryNoteChange}
      />
    </div>
  )
}
