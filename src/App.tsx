import { useEffect, useMemo, useRef, useState } from "react"
import { useAuth } from "@/auth/AuthProvider"
import { BudgetGrid } from "@/components/dashboard/BudgetGrid"
import { BudgetSummaryCards } from "@/components/dashboard/BudgetSummaryCards"
import { HolderPanel } from "@/components/holder/HolderPanel"
import { AppHeader } from "@/components/layout/AppHeader"
import { createEmptyWorkspace, emptyWorkspace } from "@/data/empty"
import { applyAmountToFuture } from "@/lib/apply-to-future"
import {
  applyBorrowDelete,
  clearBorrowDelete,
} from "@/lib/borrow-status"
import { renamePaycheckDate } from "@/lib/paycheck-date"
import { reorderById } from "@/lib/reorder"
import {
  applyIncomeAllocations,
  buildIncomeBucket,
  generatePaychecksFromIncome,
  generatePaychecksFromIncomeBucket,
  type IncomeSourceInput,
} from "@/lib/income-schedule"
import {
  cloneUndoSnapshot,
  pushUndoSnapshot,
  type UndoSnapshot,
} from "@/lib/undo-history"
import {
  loadOrCreateWorkspace,
  saveWorkspace,
} from "@/lib/workspace-api"
import {
  applyAmountForwardAcrossYears,
  createNextYear,
  getActiveYearBudget,
  listYears,
  nextYearToCreate,
  propagateStructureForward,
  setActiveYear,
  syncYearPrefills,
  updateActiveYearBudget,
} from "@/lib/year-workspace"
import type {
  Bucket,
  BudgetWorkspace,
  JiTransferLog,
  JiTransferSource,
  UserRole,
  YearBudget,
} from "@/types/budget"

function deleteCashMovesFromYear(
  year: YearBudget,
  depositIds: Set<string>,
  withdrawalIds: Set<string>,
): YearBudget {
  const deposits = year.deposits ?? []
  const linkedRepayIds = new Set(
    deposits
      .filter(
        (d) => d.repayWithdrawalId && withdrawalIds.has(d.repayWithdrawalId),
      )
      .map((d) => d.id),
  )
  const removeDepositIds = new Set([...depositIds, ...linkedRepayIds])
  const reopenBorrowIds = new Set(
    deposits
      .filter((d) => depositIds.has(d.id) && d.repayWithdrawalId)
      .map((d) => d.repayWithdrawalId!),
  )
  return {
    ...year,
    deposits: deposits.filter((d) => !removeDepositIds.has(d.id)),
    withdrawals: year.withdrawals
      .filter((w) => !withdrawalIds.has(w.id))
      .map((w) => {
        if (!reopenBorrowIds.has(w.id)) return w
        const {
          repaidAt: _r,
          repaidDepositId: _d,
          undoneAt: _u,
          deletedAt: _del,
          deleteRefunded: _ref,
          ...rest
        } = w
        return rest
      }),
  }
}

function mapBorrowIdsAcrossYears(
  workspace: BudgetWorkspace,
  ids: Set<string>,
  mapper: (w: YearBudget["withdrawals"][number]) => YearBudget["withdrawals"][number],
): BudgetWorkspace {
  const years: BudgetWorkspace["years"] = { ...workspace.years }
  for (const [key, year] of Object.entries(years)) {
    if (!year) continue
    years[key] = {
      ...year,
      withdrawals: (year.withdrawals ?? []).map((w) =>
        ids.has(w.id) && w.kind === "borrow" ? mapper(w) : w,
      ),
    }
  }
  return propagateStructureForward({ ...workspace, years }, workspace.startYear)
}

export default function App() {
  const { user, profile, setPreferredRole, signOut } = useAuth()
  const freshPreview =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has("fresh")
  const [role, setRole] = useState<UserRole>("liz")
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [workspace, setWorkspace] = useState<BudgetWorkspace>(emptyWorkspace)
  const [selectedPaycheckId, setSelectedPaycheckId] = useState("")
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [loadingWorkspace, setLoadingWorkspace] = useState(!freshPreview)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveReady, setSaveReady] = useState(false)
  const [planningMode, setPlanningMode] = useState(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dirtyRef = useRef(false)
  const saveReadyRef = useRef(false)
  const planningModeRef = useRef(false)
  const planningBaselineRef = useRef<UndoSnapshot | null>(null)
  const saveGenerationRef = useRef(0)
  const savingRef = useRef(false)
  const workspaceRef = useRef(workspace)
  const doneKeysRef = useRef(doneKeys)
  const workspaceIdRef = useRef(workspaceId)
  const userIdRef = useRef(user?.id)
  const undoStackRef = useRef<UndoSnapshot[]>([])
  const redoStackRef = useRef<UndoSnapshot[]>([])
  const coalesceKeyRef = useRef<string | null>(null)

  workspaceRef.current = workspace
  doneKeysRef.current = doneKeys
  workspaceIdRef.current = workspaceId
  userIdRef.current = user?.id
  saveReadyRef.current = saveReady
  planningModeRef.current = planningMode

  const yearBudget = useMemo(() => getActiveYearBudget(workspace), [workspace])
  const years = useMemo(() => listYears(workspace), [workspace])
  const nextYearLabel = nextYearToCreate(workspace)
  const canCreateYear = !workspace.years[String(nextYearLabel)]

  function clearHistory() {
    undoStackRef.current = []
    redoStackRef.current = []
    coalesceKeyRef.current = null
  }

  function recordHistory(coalesceKey?: string) {
    if (
      coalesceKey !== undefined &&
      coalesceKeyRef.current === coalesceKey
    ) {
      return
    }
    coalesceKeyRef.current = coalesceKey ?? null
    undoStackRef.current = pushUndoSnapshot(
      undoStackRef.current,
      cloneUndoSnapshot(workspaceRef.current, doneKeysRef.current),
    )
    redoStackRef.current = []
  }

  function applySnapshot(snapshot: UndoSnapshot) {
    workspaceRef.current = snapshot.workspace
    doneKeysRef.current = new Set(snapshot.doneKeys)
    setWorkspace(snapshot.workspace)
    setDoneKeys(new Set(snapshot.doneKeys))
    const slice = getActiveYearBudget(snapshot.workspace)
    setSelectedPaycheckId((prev) =>
      slice.paychecks.some((p) => p.id === prev)
        ? prev
        : (slice.paychecks.find((p) => !p.completed)?.id ??
          slice.paychecks[0]?.id ??
          ""),
    )
    markDirty()
  }

  function queueSave() {
    if (freshPreview || planningModeRef.current || !saveReadyRef.current) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      void flushSave()
    }, 200)
  }

  function markDirty() {
    if (planningModeRef.current) return
    dirtyRef.current = true
    saveGenerationRef.current += 1
    queueSave()
  }

  async function flushSave() {
    if (freshPreview || planningModeRef.current) return
    const id = workspaceIdRef.current
    const uid = userIdRef.current
    if (!id || !uid || !saveReadyRef.current) return
    if (!dirtyRef.current) return
    if (savingRef.current) return
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }

    const generation = saveGenerationRef.current
    const ws = workspaceRef.current
    const keys = [...doneKeysRef.current]
    dirtyRef.current = false
    savingRef.current = true

    try {
      await saveWorkspace(id, ws, keys, uid)
      savingRef.current = false
      if (saveGenerationRef.current !== generation || dirtyRef.current) {
        dirtyRef.current = true
        queueSave()
        return
      }
      setSaveError(null)
    } catch (err) {
      savingRef.current = false
      dirtyRef.current = true
      const msg = err instanceof Error ? err.message : String(err)
      setSaveError(msg)
    }
  }

  /** Force an immediate save after a cell commit (blur). */
  function onAmountCommit() {
    if (planningModeRef.current) return
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    void flushSave()
  }

  function restoreSelectedPaycheck(nextWorkspace: BudgetWorkspace) {
    const slice = getActiveYearBudget(nextWorkspace)
    setSelectedPaycheckId((prev) =>
      slice.paychecks.some((p) => p.id === prev)
        ? prev
        : (slice.paychecks.find((p) => !p.completed)?.id ??
          slice.paychecks[0]?.id ??
          ""),
    )
  }

  async function enterPlanningMode() {
    if (planningModeRef.current || freshPreview || !saveReadyRef.current) return
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    await flushSave()
    planningBaselineRef.current = cloneUndoSnapshot(
      workspaceRef.current,
      doneKeysRef.current,
    )
    planningModeRef.current = true
    setPlanningMode(true)
    dirtyRef.current = false
    clearHistory()
  }

  function discardPlanning() {
    if (!planningModeRef.current) return
    const baseline = planningBaselineRef.current
    planningModeRef.current = false
    setPlanningMode(false)
    planningBaselineRef.current = null
    if (saveTimer.current) {
      clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    if (baseline) {
      workspaceRef.current = baseline.workspace
      doneKeysRef.current = new Set(baseline.doneKeys)
      setWorkspace(baseline.workspace)
      setDoneKeys(new Set(baseline.doneKeys))
      restoreSelectedPaycheck(baseline.workspace)
    }
    dirtyRef.current = false
    clearHistory()
  }

  function savePlanning() {
    if (!planningModeRef.current) return
    planningModeRef.current = false
    setPlanningMode(false)
    planningBaselineRef.current = null
    clearHistory()
    dirtyRef.current = true
    saveGenerationRef.current += 1
    void flushSave()
  }

  function patchWorkspace(updater: (prev: BudgetWorkspace) => BudgetWorkspace) {
    setWorkspace((prev) => {
      const next = updater(prev)
      workspaceRef.current = next
      return next
    })
    markDirty()
  }

  /** Structural edits on the active year also update every later year. */
  function patchActiveYearPropagating(updater: (year: YearBudget) => YearBudget) {
    patchWorkspace((prev) =>
      propagateStructureForward(updateActiveYearBudget(prev, updater)),
    )
  }

  function patchDoneKeys(updater: (prev: Set<string>) => Set<string>) {
    setDoneKeys((prev) => {
      const next = updater(prev)
      doneKeysRef.current = next
      return next
    })
    markDirty()
  }

  function undo() {
    const stack = undoStackRef.current
    if (stack.length === 0) return
    const previous = stack[stack.length - 1]
    undoStackRef.current = stack.slice(0, -1)
    redoStackRef.current = pushUndoSnapshot(
      redoStackRef.current,
      cloneUndoSnapshot(workspaceRef.current, doneKeysRef.current),
    )
    coalesceKeyRef.current = null
    applySnapshot(previous)
  }

  function redo() {
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const next = stack[stack.length - 1]
    redoStackRef.current = stack.slice(0, -1)
    undoStackRef.current = pushUndoSnapshot(
      undoStackRef.current,
      cloneUndoSnapshot(workspaceRef.current, doneKeysRef.current),
    )
    coalesceKeyRef.current = null
    applySnapshot(next)
  }

  useEffect(() => {
    if (profile?.preferred_role) setRole(profile.preferred_role)
  }, [profile?.preferred_role])

  const undoRef = useRef(undo)
  const redoRef = useRef(redo)
  const flushSaveRef = useRef(flushSave)
  undoRef.current = undo
  redoRef.current = redo
  flushSaveRef.current = flushSave

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const key = e.key.toLowerCase()
      if (key === "z" && !e.shiftKey) {
        e.preventDefault()
        undoRef.current()
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault()
        redoRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  useEffect(() => {
    if (freshPreview) {
      setWorkspace(createEmptyWorkspace())
      setWorkspaceId(null)
      setDoneKeys(new Set())
      setSelectedPaycheckId("")
      setLoadingWorkspace(false)
      setSaveReady(false)
      dirtyRef.current = false
      clearHistory()
      return
    }
    if (!user?.id) return
    let cancelled = false
    setLoadingWorkspace(true)
    setSaveReady(false)
    dirtyRef.current = false

    loadOrCreateWorkspace(user.id)
      .then((state) => {
        if (cancelled) return
        dirtyRef.current = false
        workspaceRef.current = state.workspace
        doneKeysRef.current = new Set(state.doneKeys)
        setWorkspaceId(state.id)
        setWorkspace(state.workspace)
        setDoneKeys(new Set(state.doneKeys))
        const active = getActiveYearBudget(state.workspace)
        setSelectedPaycheckId(
          active.paychecks.find((p) => !p.completed)?.id ??
            active.paychecks[0]?.id ??
            "",
        )
        clearHistory()
        setLoadError(null)
        setSaveError(null)
        setLoadingWorkspace(false)
        setSaveReady(true)
      })
      .catch((err: Error) => {
        if (cancelled) return
        const msg = err.message ?? String(err)
        const missingSchema =
          /budget_workspace|schema cache|get_email_for_username/i.test(msg)
        setLoadError(
          missingSchema
            ? "Database tables aren’t set up yet. In Supabase → SQL Editor, paste and Run supabase/schema.sql, then refresh this page."
            : msg,
        )
        setWorkspace(createEmptyWorkspace())
        setWorkspaceId(null)
        clearHistory()
        setSaveReady(false)
        setLoadingWorkspace(false)
      })

    return () => {
      cancelled = true
    }
  }, [user?.id, freshPreview])

  // Flush pending edits if the tab is closing/hiding before debounce fires
  useEffect(() => {
    function onFlush() {
      void flushSaveRef.current()
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") onFlush()
    }
    window.addEventListener("pagehide", onFlush)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      window.removeEventListener("pagehide", onFlush)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [])

  async function onUserChange(next: UserRole) {
    setRole(next)
    try {
      await setPreferredRole(next)
    } catch {
      // Keep local toggle even if profile update fails
    }
  }

  function switchYear(year: number) {
    recordHistory()
    patchWorkspace((prev) => {
      const leaving = updateActiveYearBudget(prev, (y) => ({
        ...y,
        doneKeys: [...doneKeysRef.current],
      }))
      // Push the year we’re leaving into every later year before switching.
      const synced = propagateStructureForward(leaving)
      const next = setActiveYear(synced, year)
      const slice = getActiveYearBudget(next)
      doneKeysRef.current = new Set(slice.doneKeys)
      setDoneKeys(new Set(slice.doneKeys))
      setSelectedPaycheckId(
        slice.paychecks.find((p) => !p.completed)?.id ??
          slice.paychecks[0]?.id ??
          "",
      )
      return next
    })
  }

  function onCreateYear() {
    recordHistory()
    patchWorkspace((prev) => {
      const withDone = updateActiveYearBudget(prev, (y) => ({
        ...y,
        doneKeys: [...doneKeysRef.current],
      }))
      const synced = propagateStructureForward(withDone)
      const next = createNextYear(synced)
      const slice = getActiveYearBudget(next)
      doneKeysRef.current = new Set(slice.doneKeys)
      setDoneKeys(new Set(slice.doneKeys))
      setSelectedPaycheckId(
        slice.paychecks.find((p) => !p.completed)?.id ??
          slice.paychecks[0]?.id ??
          "",
      )
      return next
    })
  }

  function toggleDone(key: string) {
    recordHistory()
    patchDoneKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function onAmountChange(categoryId: string, date: string, value: string) {
    recordHistory(`amount:${categoryId}:${date}`)
    const trimmed = value.trim()
    const num = Number(trimmed.replace(/,/g, ""))
    const parsed =
      trimmed === "" || !Number.isFinite(num) || num === 0
        ? ("" as const)
        : num
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        buckets: year.buckets.map((bucket) => ({
          ...bucket,
          categories: bucket.categories.map((cat) => {
            if (cat.id !== categoryId) return cat
            return {
              ...cat,
              allocations: {
                ...cat.allocations,
                [date]: parsed,
              },
            }
          }),
        })),
      })),
    )
  }

  function onCommentChange(categoryId: string, date: string, comment: string) {
    recordHistory()
    const trimmed = comment.trim()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        buckets: year.buckets.map((bucket) => ({
          ...bucket,
          categories: bucket.categories.map((cat) => {
            if (cat.id !== categoryId) return cat
            const comments = { ...(cat.comments ?? {}) }
            if (trimmed === "") delete comments[date]
            else comments[date] = trimmed
            const next: typeof cat = { ...cat, comments }
            if (Object.keys(comments).length === 0) delete next.comments
            return next
          }),
        })),
      })),
    )
  }

  function onCategoryNoteChange(categoryId: string, note: string) {
    recordHistory(`note:${categoryId}`)
    patchActiveYearPropagating((year) => ({
      ...year,
      buckets: year.buckets.map((bucket) => ({
        ...bucket,
        categories: bucket.categories.map((cat) => {
          if (cat.id !== categoryId) return cat
          if (note.trim() === "") {
            const next = { ...cat }
            delete next.note
            return next
          }
          return { ...cat, note }
        }),
      })),
    }))
  }

  function onAmountApplyToFuture(
    categoryId: string,
    fromDate: string,
    value: string,
  ) {
    const trimmed = value.trim()
    const num = Number(trimmed.replace(/,/g, ""))
    const nextVal =
      trimmed === "" || !Number.isFinite(num) || num === 0
        ? ("" as const)
        : num

    recordHistory()
    patchWorkspace((prev) => {
      // Ensure later years have this category, then fan the value forward.
      const withStructure = propagateStructureForward(prev)
      return applyAmountForwardAcrossYears(
        withStructure,
        categoryId,
        fromDate,
        nextVal,
        applyAmountToFuture,
      )
    })
  }

  function onCategoryFieldChange(
    categoryId: string,
    field: "goal" | "amount",
    value: string,
  ) {
    recordHistory(`field:${categoryId}:${field}`)
    patchActiveYearPropagating((year) => ({
      ...year,
      buckets: year.buckets.map((bucket) => ({
        ...bucket,
        categories: bucket.categories.map((cat) => {
          if (cat.id !== categoryId) return cat
          const trimmed = value.trim()
          if (trimmed === "") {
            if (field === "amount") {
              return {
                ...cat,
                amount: undefined,
                recurringAmount: undefined,
                minPayment: undefined,
              }
            }
            return { ...cat, goal: undefined }
          }
          const parsed = Number(trimmed.replace(/,/g, ""))
          if (!Number.isFinite(parsed)) return cat
          if (field === "amount") {
            return {
              ...cat,
              amount: parsed,
              recurringAmount: parsed,
              isRecurring: true,
            }
          }
          return { ...cat, goal: parsed }
        }),
      })),
    }))
  }

  function onAddBucket(bucket: Bucket) {
    recordHistory()
    patchActiveYearPropagating((year) => ({
      ...year,
      buckets: [...year.buckets, bucket],
    }))
  }

  function onUpdateBucket(bucket: Bucket) {
    recordHistory()
    if (bucket.kind === "income") {
      const today = new Date().toISOString().slice(0, 10)
      patchWorkspace((prev) => {
        const updated = updateActiveYearBudget(prev, (year) => {
          const yearNum = prev.activeYear
          const yearPrefix = String(yearNum)
          const generated = generatePaychecksFromIncomeBucket(bucket, yearNum)
          const prevByDate = new Map(year.paychecks.map((p) => [p.date, p]))
          const generatedDates = new Set(generated.map((p) => p.date))
          const retainedPast = year.paychecks.filter(
            (p) =>
              p.date.startsWith(yearPrefix) &&
              p.date < today &&
              !generatedDates.has(p.date),
          )
          const merged = [...retainedPast, ...generated]
            .filter((p) => p.date.startsWith(yearPrefix))
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((p) => {
              const old = prevByDate.get(p.date)
              return old
                ? {
                    ...p,
                    id: old.id,
                    completed: old.completed || p.date < today,
                  }
                : { ...p, completed: p.date < today }
            })
          const byDate = new Map<string, (typeof merged)[number]>()
          for (const p of merged) byDate.set(p.date, p)
          const paychecks = [...byDate.values()].sort((a, b) =>
            a.date.localeCompare(b.date),
          )

          const prevIncome =
            year.buckets.find((b) => b.id === bucket.id) ?? null
          const next = applyIncomeAllocations(bucket, paychecks, {
            prev: prevIncome,
            fromDate: today,
            year: yearNum,
          })
          const withIncome = {
            ...year,
            buckets: year.buckets.map((b) => (b.id === next.id ? next : b)),
            paychecks,
          }
          return syncYearPrefills(withIncome, yearNum)
        })
        return propagateStructureForward(updated)
      })
      return
    }
    patchActiveYearPropagating((year) => ({
      ...year,
      buckets: year.buckets.map((b) => (b.id === bucket.id ? bucket : b)),
    }))
  }

  function onDeleteBucket(bucketId: string) {
    recordHistory()
    patchActiveYearPropagating((year) => {
      const removed = year.buckets.find((b) => b.id === bucketId)
      const removedCategoryIds = new Set(
        removed?.categories.map((c) => c.id) ?? [],
      )
      const doneKeys = year.doneKeys.filter((key) => {
        const categoryId = key.split("::")[0]
        return categoryId ? !removedCategoryIds.has(categoryId) : true
      })
      const withdrawals = year.withdrawals.filter(
        (w) => !removedCategoryIds.has(w.categoryId),
      )
      const deposits = (year.deposits ?? []).filter(
        (d) => !removedCategoryIds.has(d.categoryId),
      )
      return {
        ...year,
        buckets: year.buckets.filter((b) => b.id !== bucketId),
        doneKeys,
        withdrawals,
        deposits,
      }
    })
  }

  function onSaveGroups(nextBuckets: Bucket[]) {
    recordHistory()
    patchActiveYearPropagating((year) => {
      const nextIds = new Set(nextBuckets.map((b) => b.id))
      const removedCategoryIds = new Set(
        year.buckets
          .filter((b) => !nextIds.has(b.id))
          .flatMap((b) => b.categories.map((c) => c.id)),
      )
      const doneKeys = year.doneKeys.filter((key) => {
        const categoryId = key.split("::")[0]
        return categoryId ? !removedCategoryIds.has(categoryId) : true
      })
      const withdrawals = year.withdrawals.filter(
        (w) => !removedCategoryIds.has(w.categoryId),
      )
      const deposits = (year.deposits ?? []).filter(
        (d) => !removedCategoryIds.has(d.categoryId),
      )
      return {
        ...year,
        buckets: nextBuckets,
        doneKeys,
        withdrawals,
        deposits,
      }
    })
  }

  function onReorderBuckets(fromId: string, beforeId: string | null) {
    recordHistory()
    patchActiveYearPropagating((year) => ({
      ...year,
      buckets: reorderById(year.buckets, fromId, beforeId),
    }))
  }

  function onSetupIncome(sources: IncomeSourceInput[]) {
    recordHistory()
    patchWorkspace((prev) => {
      const yearNum = prev.activeYear
      const anchored = sources.map((s) => ({
        ...s,
        recurrence: {
          ...s.recurrence,
          startDate: s.recurrence.startDate.startsWith(String(yearNum))
            ? s.recurrence.startDate
            : `${yearNum}-01-01`,
        },
      }))
      const paychecks = generatePaychecksFromIncome(anchored, yearNum)
      const incomeBucket = buildIncomeBucket(anchored, paychecks, yearNum)
      setSelectedPaycheckId(
        paychecks.find((p) => !p.completed)?.id ?? paychecks[0]?.id ?? "",
      )
      return propagateStructureForward(
        updateActiveYearBudget(prev, (year) =>
          syncYearPrefills(
            {
              ...year,
              buckets: [
                incomeBucket,
                ...year.buckets.filter((b) => b.kind !== "income"),
              ],
              paychecks,
            },
            yearNum,
          ),
        ),
      )
    })
  }

  function onPaycheckDateChange(paycheckId: string, date: string) {
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) =>
        renamePaycheckDate(year, paycheckId, date),
      ),
    )
  }

  function onConfirmTransfer(input: {
    paycheckId: string
    paycheckDate: string
    total: number
    categoryIds: string[]
  }) {
    if (input.categoryIds.length === 0) return
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        jiTransferLog: [
          ...(year.jiTransferLog ?? []),
          {
            id: crypto.randomUUID(),
            paycheckId: input.paycheckId,
            paycheckDate: input.paycheckDate,
            total: input.total,
            categoryIds: input.categoryIds,
            confirmedAt: new Date().toISOString(),
          },
        ],
      })),
    )
  }

  function onSkipTransferRow(input: {
    paycheckId: string
    paycheckDate: string
    categoryId: string
    amount: number
  }) {
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => {
        const existing = year.jiTransferSkips ?? []
        if (
          existing.some(
            (s) =>
              s.paycheckId === input.paycheckId &&
              s.categoryId === input.categoryId,
          )
        ) {
          return year
        }
        return {
          ...year,
          jiTransferSkips: [
            ...existing,
            {
              id: crypto.randomUUID(),
              paycheckId: input.paycheckId,
              paycheckDate: input.paycheckDate,
              categoryId: input.categoryId,
              amount: input.amount,
              skippedAt: new Date().toISOString(),
            },
          ],
        }
      }),
    )
  }

  function onSaveTransferSources(sources: JiTransferSource[]) {
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        jiTransferSources: sources,
      })),
    )
  }

  function onSaveAccountSources(sources: JiTransferSource[]) {
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        jiAccountSources: sources,
      })),
    )
  }

  function onSaveTransferLog(log: JiTransferLog[]) {
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        jiTransferLog: log,
      })),
    )
  }

  function onWithdraw(input: {
    categoryId: string
    amount: number
    date?: string
    kind?: "transfer" | "borrow"
    note?: string
    allocations?: { categoryId: string; amount: number }[]
  }) {
    const rows =
      input.allocations && input.allocations.length > 0
        ? input.allocations
        : [{ categoryId: input.categoryId, amount: input.amount }]
    const valid = rows.filter(
      (row) => row.categoryId && Number.isFinite(row.amount) && row.amount > 0,
    )
    if (valid.length === 0) return
    const note = input.note?.trim()
    const kind = input.kind ?? "transfer"
    const createdAt = new Date().toISOString()
    const date = input.date || createdAt.slice(0, 10)
    const batchId = valid.length > 1 ? crypto.randomUUID() : undefined
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        withdrawals: [
          ...year.withdrawals,
          ...valid.map((row) => ({
            id: crypto.randomUUID(),
            date,
            amount: row.amount,
            categoryId: row.categoryId,
            kind,
            createdAt,
            ...(batchId ? { batchId } : {}),
            ...(note ? { note } : {}),
          })),
        ],
      })),
    )
  }

  function onDeposit(input: {
    categoryId: string
    amount: number
    date?: string
    note?: string
    allocations?: { categoryId: string; amount: number }[]
  }) {
    const rows =
      input.allocations && input.allocations.length > 0
        ? input.allocations
        : [{ categoryId: input.categoryId, amount: input.amount }]
    const valid = rows.filter(
      (row) => row.categoryId && Number.isFinite(row.amount) && row.amount > 0,
    )
    if (valid.length === 0) return
    const note = input.note?.trim()
    const createdAt = new Date().toISOString()
    const date = input.date || createdAt.slice(0, 10)
    const batchId = valid.length > 1 ? crypto.randomUUID() : undefined
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => ({
        ...year,
        deposits: [
          ...(year.deposits ?? []),
          ...valid.map((row) => ({
            id: crypto.randomUUID(),
            date,
            amount: row.amount,
            categoryId: row.categoryId,
            createdAt,
            ...(batchId ? { batchId } : {}),
            ...(note ? { note } : {}),
          })),
        ],
      })),
    )
  }

  function onDeleteCashMoves(input: {
    depositIds: string[]
    withdrawalIds: string[]
  }) {
    if (input.depositIds.length === 0 && input.withdrawalIds.length === 0) {
      return
    }
    const depositIds = new Set(input.depositIds)
    const withdrawalIds = new Set(input.withdrawalIds)
    recordHistory()
    patchWorkspace((prev) => {
      const years: BudgetWorkspace["years"] = { ...prev.years }
      // Cash-move Delete still removes the record. Borrow deletes from the
      // Borrowed card use onDeleteBorrow so the row stays in history.
      for (const [key, year] of Object.entries(years)) {
        if (!year) continue
        years[key] = deleteCashMovesFromYear(year, depositIds, withdrawalIds)
      }
      return { ...prev, years }
    })
  }

  function onDeleteBorrow(input: {
    withdrawalIds: string[]
    refund: boolean
  }) {
    const ids = new Set(input.withdrawalIds)
    if (ids.size === 0) return
    const now = new Date().toISOString()
    recordHistory()
    patchWorkspace((prev) =>
      mapBorrowIdsAcrossYears(prev, ids, (w) =>
        applyBorrowDelete(w, w.deletedAt ?? now, input.refund),
      ),
    )
  }

  function onUpdateBorrowDelete(input: {
    withdrawalIds: string[]
    deleted: boolean
    refund?: boolean
  }) {
    const ids = new Set(input.withdrawalIds)
    if (ids.size === 0) return
    const now = new Date().toISOString()
    recordHistory()
    patchWorkspace((prev) =>
      mapBorrowIdsAcrossYears(prev, ids, (w) => {
        if (!input.deleted) return clearBorrowDelete(w)
        return applyBorrowDelete(
          w,
          w.deletedAt ?? now,
          input.refund === true,
        )
      }),
    )
  }

  function onUndoCashMoves(input: {
    depositIds: string[]
    withdrawalIds: string[]
  }) {
    if (input.depositIds.length === 0 && input.withdrawalIds.length === 0) {
      return
    }
    const depositIds = new Set(input.depositIds)
    const withdrawalIds = new Set(input.withdrawalIds)
    const now = new Date().toISOString()
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => {
        const deposits = year.deposits ?? []
        // Undoing a payback deposit reopens its borrow.
        const reopenFromDeposits = deposits
          .filter((d) => depositIds.has(d.id) && d.repayWithdrawalId)
          .map((d) => d.repayWithdrawalId!)
        // Undoing a paid-back borrow undoes the check only (not the borrow).
        const repaidBorrowIds = year.withdrawals
          .filter(
            (w) =>
              withdrawalIds.has(w.id) &&
              w.kind === "borrow" &&
              Boolean(w.repaidAt) &&
              !w.undoneAt,
          )
          .map((w) => w.id)
        const reopenBorrowIds = new Set([
          ...reopenFromDeposits,
          ...repaidBorrowIds,
        ])
        const linkedRepayDepositIds = deposits
          .filter(
            (d) =>
              d.repayWithdrawalId &&
              reopenBorrowIds.has(d.repayWithdrawalId) &&
              !d.undoneAt,
          )
          .map((d) => d.id)
        const allDepositIds = new Set([...depositIds, ...linkedRepayDepositIds])
        // Only mark withdrawals undone when they are not paid-back borrows.
        const undoWithdrawalIds = new Set(
          [...withdrawalIds].filter((id) => !reopenBorrowIds.has(id)),
        )
        return {
          ...year,
          deposits: deposits.map((d) =>
            allDepositIds.has(d.id) && !d.undoneAt
              ? { ...d, undoneAt: now }
              : d,
          ),
          withdrawals: year.withdrawals.map((w) => {
            if (reopenBorrowIds.has(w.id)) {
              // Undo the check: open borrow again (never mark the borrow undone).
              const {
                repaidAt: _r,
                repaidDepositId: _d,
                undoneAt: _u,
                ...rest
              } = w
              return rest
            }
            if (undoWithdrawalIds.has(w.id) && !w.undoneAt) {
              return { ...w, undoneAt: now }
            }
            return w
          }),
        }
      }),
    )
  }

  function onReplaceCashMove(input: {
    mode: "deposit" | "withdrawal"
    replaceDepositIds: string[]
    replaceWithdrawalIds: string[]
    date: string
    createdAt?: string
    allocations: { categoryId: string; amount: number }[]
    kind?: "transfer" | "borrow"
    note?: string
    /** When editing a borrow, whether it should stay/mark paid back. */
    paidBack?: boolean
    deleted?: boolean
    deleteRefunded?: boolean
  }) {
    const valid = input.allocations.filter(
      (row) => row.categoryId && Number.isFinite(row.amount) && row.amount > 0,
    )
    if (valid.length === 0) return
    const note = input.note?.trim()
    const createdAt = input.createdAt ?? new Date().toISOString()
    const batchId = valid.length > 1 ? crypto.randomUUID() : undefined
    const removeDeposits = new Set(input.replaceDepositIds)
    const removeWithdrawals = new Set(input.replaceWithdrawalIds)
    recordHistory()
    patchWorkspace((prev) => {
      const updated = updateActiveYearBudget(prev, (year) => {
        const existingDeposits = year.deposits ?? []
        // Drop repay deposits tied to withdrawals we're replacing.
        for (const d of existingDeposits) {
          if (
            d.repayWithdrawalId &&
            removeWithdrawals.has(d.repayWithdrawalId)
          ) {
            removeDeposits.add(d.id)
          }
        }
        const removedRepays = existingDeposits.filter(
          (d) => removeDeposits.has(d.id) && d.repayWithdrawalId,
        )
        const keepRepayWithdrawalId =
          input.mode === "deposit" && removedRepays.length === 1 && valid.length === 1
            ? removedRepays[0]!.repayWithdrawalId
            : undefined
        // Reopen borrow only when a repay deposit is removed and not recreated.
        const reopenBorrowIds = new Set(
          removedRepays
            .map((d) => d.repayWithdrawalId!)
            .filter((id) => id !== keepRepayWithdrawalId),
        )

        if (input.mode === "deposit") {
          const nextDeposits = valid.map((row, index) => {
            const id = crypto.randomUUID()
            return {
              id,
              date: input.date,
              amount: row.amount,
              categoryId: row.categoryId,
              createdAt,
              ...(batchId ? { batchId } : {}),
              ...(note ? { note } : {}),
              ...(index === 0 && keepRepayWithdrawalId
                ? { repayWithdrawalId: keepRepayWithdrawalId }
                : {}),
            }
          })
          return {
            ...year,
            deposits: [
              ...existingDeposits.filter((d) => !removeDeposits.has(d.id)),
              ...nextDeposits,
            ],
            withdrawals: year.withdrawals
              .filter((w) => !removeWithdrawals.has(w.id))
              .map((w) => {
                if (
                  keepRepayWithdrawalId &&
                  w.id === keepRepayWithdrawalId &&
                  nextDeposits[0]
                ) {
                  return {
                    ...w,
                    repaidAt: w.repaidAt ?? input.date,
                    repaidDepositId: nextDeposits[0].id,
                    amount: nextDeposits[0].amount,
                    categoryId: nextDeposits[0].categoryId,
                  }
                }
                if (reopenBorrowIds.has(w.id) && w.repaidAt) {
                  const { repaidAt: _r, repaidDepositId: _d, ...rest } = w
                  return rest
                }
                return w
              }),
          }
        }

        const kind = input.kind ?? "transfer"
        const paidBack = kind === "borrow" && Boolean(input.paidBack)
        const deleted = kind === "borrow" && Boolean(input.deleted)
        const today = new Date().toISOString().slice(0, 10)
        const priorDeleted = year.withdrawals.find(
          (w) => removeWithdrawals.has(w.id) && w.deletedAt,
        )
        const deletedAt = deleted
          ? (priorDeleted?.deletedAt ?? new Date().toISOString())
          : undefined
        const nextWithdrawals = valid.map((row) => ({
          id: crypto.randomUUID(),
          date: input.date,
          amount: row.amount,
          categoryId: row.categoryId,
          kind,
          createdAt,
          ...(batchId ? { batchId } : {}),
          ...(note ? { note } : {}),
          ...(paidBack && !deleted ? { repaidAt: today } : {}),
          ...(deleted
            ? {
                deletedAt,
                deleteRefunded: input.deleteRefunded === true,
              }
            : {}),
        }))

        return {
          ...year,
          deposits: existingDeposits.filter((d) => !removeDeposits.has(d.id)),
          withdrawals: [
            ...year.withdrawals.filter((w) => !removeWithdrawals.has(w.id)),
            ...nextWithdrawals,
          ],
        }
      })
      if (input.mode !== "withdrawal" || input.kind !== "borrow") {
        return updated
      }
      const deleted = Boolean(input.deleted)
      const now = new Date().toISOString()
      const years: BudgetWorkspace["years"] = { ...updated.years }
      for (const [key, year] of Object.entries(years)) {
        if (!year || key === String(updated.activeYear)) continue
        years[key] = {
          ...year,
          withdrawals: (year.withdrawals ?? []).map((w) => {
            if (!removeWithdrawals.has(w.id) || w.kind !== "borrow") return w
            if (!deleted) return clearBorrowDelete(w)
            return applyBorrowDelete(
              w,
              w.deletedAt ?? now,
              input.deleteRefunded === true,
            )
          }),
        }
      }
      return propagateStructureForward(
        { ...updated, years },
        updated.startYear,
      )
    })
  }

  function onRepayBorrow(withdrawalIds: string[] | string) {
    const ids = new Set(
      Array.isArray(withdrawalIds) ? withdrawalIds : [withdrawalIds],
    )
    if (ids.size === 0) return
    recordHistory()
    patchWorkspace((prev) =>
      updateActiveYearBudget(prev, (year) => {
        const today = new Date().toISOString().slice(0, 10)
        let changed = false
        const withdrawals = year.withdrawals.map((w) => {
          if (
            !ids.has(w.id) ||
            w.kind !== "borrow" ||
            w.repaidAt ||
            w.undoneAt
          ) {
            return w
          }
          changed = true
          // Status only — no repay deposit. Unpaid → paid back on this borrow.
          const { repaidDepositId: _d, ...rest } = w
          return { ...rest, repaidAt: today }
        })
        if (!changed) return year
        // Drop any legacy auto-payback deposits tied to these borrows.
        const deposits = (year.deposits ?? []).filter(
          (d) => !(d.repayWithdrawalId && ids.has(d.repayWithdrawalId)),
        )
        return { ...year, withdrawals, deposits }
      }),
    )
  }

  if (loadingWorkspace) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-page text-sm text-muted-foreground">
        Loading budget…
      </div>
    )
  }

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-page text-foreground">
      <AppHeader
        user={role}
        onUserChange={onUserChange}
        onSignOut={signOut}
        username={profile?.username}
        activeYear={workspace.activeYear}
        years={years}
        nextYearLabel={nextYearLabel}
        onYearChange={switchYear}
        onCreateYear={onCreateYear}
        canCreateYear={canCreateYear}
        planningMode={planningMode}
        onEnterPlanning={enterPlanningMode}
        onSavePlanning={savePlanning}
        onDiscardPlanning={discardPlanning}
      />

      {planningMode ? (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 md:px-[60px]">
          Planning mode — this is a worksheet. Edits stay local until you click
          Save.
        </div>
      ) : null}

      {freshPreview ? (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 md:px-[60px]">
          Fresh preview — empty workspace, not saved to your account. Remove{" "}
          <code className="font-mono">?fresh</code> from the URL to use your
          real data.
        </div>
      ) : null}

      {loadError ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive md:px-[60px]">
          Couldn’t load: {loadError}
        </div>
      ) : null}

      {saveError ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive md:px-[60px]">
          Couldn’t save: {saveError}
        </div>
      ) : null}

      {/* Summary + grid fill remaining height; only the table body scrolls */}
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-4 pb-10 md:px-[60px]">
        {role === "liz" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-6">
            <div className="shrink-0">
              <BudgetSummaryCards
                buckets={yearBudget.buckets}
                paychecks={yearBudget.paychecks}
                activeYear={workspace.activeYear}
                doneKeys={doneKeys}
                withdrawals={yearBudget.withdrawals}
                deposits={yearBudget.deposits ?? []}
                transferLog={yearBudget.jiTransferLog ?? []}
                accountSources={yearBudget.jiAccountSources}
                onRepayBorrow={onRepayBorrow}
              />
            </div>
            <BudgetGrid
              buckets={yearBudget.buckets}
              paychecks={yearBudget.paychecks}
              doneKeys={doneKeys}
              withdrawals={yearBudget.withdrawals}
              deposits={yearBudget.deposits ?? []}
              transferLog={yearBudget.jiTransferLog ?? []}
              onToggleDone={toggleDone}
              onAmountChange={onAmountChange}
              onAmountApplyToFuture={onAmountApplyToFuture}
              onAmountCommit={onAmountCommit}
              onCommentChange={onCommentChange}
              onCommentCommit={onAmountCommit}
              onCategoryFieldChange={onCategoryFieldChange}
              onCategoryNoteChange={onCategoryNoteChange}
              onAddBucket={onAddBucket}
              onUpdateBucket={onUpdateBucket}
              onDeleteBucket={onDeleteBucket}
              onReorderBuckets={onReorderBuckets}
              onSaveGroups={onSaveGroups}
              onSetupIncome={onSetupIncome}
              onPaycheckDateChange={onPaycheckDateChange}
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pb-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="mx-auto max-w-7xl space-y-4">
              <HolderPanel
                workspace={yearBudget}
                doneKeys={doneKeys}
                selectedPaycheckId={selectedPaycheckId}
                onSelectedPaycheckChange={setSelectedPaycheckId}
                onConfirmTransfer={onConfirmTransfer}
                onSaveTransferSources={onSaveTransferSources}
                onSaveAccountSources={onSaveAccountSources}
                onSaveTransferLog={onSaveTransferLog}
                onSkipTransferRow={onSkipTransferRow}
                onWithdraw={onWithdraw}
                onDeposit={onDeposit}
                onUndoCashMoves={onUndoCashMoves}
                onDeleteCashMoves={onDeleteCashMoves}
                onDeleteBorrow={onDeleteBorrow}
                onUpdateBorrowDelete={onUpdateBorrowDelete}
                onReplaceCashMove={onReplaceCashMove}
                onRepayBorrow={onRepayBorrow}
                onCategoryNoteChange={onCategoryNoteChange}
              />
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
