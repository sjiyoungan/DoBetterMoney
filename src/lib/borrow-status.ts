import type { Withdrawal } from "@/types/budget"

/** Open unpaid borrow still listed on Borrowed. */
export function isOpenBorrow(w: Withdrawal): boolean {
  return w.kind === "borrow" && !w.repaidAt && !w.undoneAt && !w.deletedAt
}

/**
 * Whether this withdrawal still reduces category / account cash.
 * Deleted-with-refund borrows put the money back; deleted-with-no-refund
 * borrows leave the cash off the category.
 */
export function withdrawalReducesCash(w: {
  kind?: string
  undoneAt?: string
  repaidAt?: string
  deletedAt?: string
  deleteRefunded?: boolean
  carriedForward?: boolean
}): boolean {
  // Later-year copies already affected the prior page’s ending cash.
  if (w.carriedForward) return false
  if (w.undoneAt) return false
  if (w.kind === "borrow" && w.deletedAt) return w.deleteRefunded !== true
  if (w.kind === "borrow" && w.repaidAt) return false
  return true
}

export function deletedBorrowHistoryLabel(w: {
  deletedAt?: string
  deleteRefunded?: boolean
}): string | null {
  if (!w.deletedAt) return null
  return w.deleteRefunded ? "Deleted · money put back" : "Deleted · no refund"
}

export function applyBorrowDelete(
  w: Withdrawal,
  deletedAt: string,
  refund: boolean,
): Withdrawal {
  return {
    ...w,
    deletedAt,
    deleteRefunded: refund,
  }
}

export function clearBorrowDelete(w: Withdrawal): Withdrawal {
  const { deletedAt: _d, deleteRefunded: _r, ...rest } = w
  return rest
}
