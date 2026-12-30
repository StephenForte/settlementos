// The one way a payment's status changes.
//
// `assertTransition` (lib/state.ts) says whether a move is *legal*; this module
// says whether it still *applies*. Every write is a compare-and-swap against the
// status the caller believes the row is in, so two writers racing from the same
// status cannot both win: the loser's updateMany matches zero rows and throws
// StaleTransitionError rather than overwriting whatever the winner just did.
//
// The audit event is written only after a successful swap — a losing writer must
// not leave a record of a change it did not make — and in the *same* transaction
// as the swap, so the log can never disagree with the state it describes.
//
// Framework-free (same reason as lib/auth.ts and lib/api-errors.ts): callable
// from plain vitest, no next/server import.

import type { Payment, Prisma } from "@prisma/client";
import { prisma } from "./db";
import { audit } from "./audit";
import { assertTransition, LEASE_RELEASE_STATES, type PaymentStatus } from "./state";
import { ApiError } from "./api-errors";

/**
 * A legal transition that no longer applies: the row moved out of `from` before
 * this writer got there (a concurrent execute, a reviewer deciding at the same
 * moment, a retry of an already-applied request).
 *
 * An ApiError so route handlers need no mapping table — `caughtErrorResponse`
 * already turns it into a 409. The message names no internals.
 */
export class StaleTransitionError extends ApiError {
  constructor(
    readonly paymentId: string,
    readonly expectedFrom: string,
    readonly to: PaymentStatus
  ) {
    super("conflict", "payment changed while the request was in flight");
    this.name = "StaleTransitionError";
  }
}

export interface TransitionOpts {
  /** Omit for a status-only CAS. Null requires no lease, a string requires that owner. */
  expectedLeaseId?: string | null;
  /** Related DB writes after a winning swap, in its transaction and before the audit. */
  afterSwap?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Extra columns to write in the same statement as the status. */
  data?: Partial<Payment>;
  /** Merged into the audit detail alongside { from, to, ...data }. */
  detail?: Record<string, unknown>;
  /**
   * When set, replaces `data` in the audit detail (the columns are still
   * written). For a column written for state but too large or redundant to
   * belong in the log — a quote's full quoteJson. Defaults to `data`, so every
   * existing caller is unchanged.
   */
  auditData?: Partial<Payment>;
  /** Defaults to `payment.status.<to>`; override for domain events (reviews). */
  action?: string;
  /** Defaults to "system" — the machine acting on its own initiative. */
  actor?: string;
}

/**
 * Move a payment `from → to` if and only if it is still in `from`.
 *
 * Returns the updated row. Throws on an illegal move (a bug — the caller asked
 * for something the state machine forbids) and StaleTransitionError on a lost
 * race (not a bug — expected under concurrency).
 */
export async function transitionStatus(
  payment: { id: string; status: string },
  to: PaymentStatus,
  opts: TransitionOpts = {}
): Promise<Payment> {
  const { data = {}, detail = {}, auditData, action, actor } = opts;
  const from = payment.status;
  assertTransition(from, to);

  // Reaching one of these ends the execution attempt, so its lease goes with the
  // status in the same statement — a lease outliving the attempt that took it
  // would block every later retry. Kept out of the audit detail below: releasing
  // the lease is bookkeeping, not part of the change being recorded.
  const releaseLease = LEASE_RELEASE_STATES.includes(to)
    ? { executionLeaseId: null, leasedAt: null }
    : {};

  // Swap and audit commit together or not at all: a throw anywhere in here (the
  // audit's own write included) leaves the payment in `from` with no event
  // claiming otherwise. `audit` is handed this tx — calling it without one from
  // inside here could block on a lock held by this transaction.
  return prisma.$transaction(async (tx) => {
    // The CAS: `status: from` in the WHERE is what makes this safe. A plain
    // update({ where: { id } }) would clobber a concurrent writer's result.
    const { count } = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: from,
        ...(opts.expectedLeaseId === undefined ? {} : { executionLeaseId: opts.expectedLeaseId }),
      },
      data: { status: to, ...data, ...releaseLease },
    });
    if (count === 0) throw new StaleTransitionError(payment.id, from, to as PaymentStatus);

    await opts.afterSwap?.(tx);
    const updated = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    await audit(
      action ?? `payment.status.${to.toLowerCase()}`,
      { from, to, ...(auditData ?? data), ...detail },
      payment.id,
      actor,
      tx
    );
    await transitionTestHooks.beforeCommit?.(updated);
    return updated;
  });
}

/**
 * Test-only throw points, same shape as `executorTestHooks` (lib/executor.ts):
 * `beforeCommit` fires inside the transaction, after both the swap and the audit
 * event, which is the only way to make a committed-looking write roll back.
 * Nothing in the app ever assigns these.
 */
export const transitionTestHooks: {
  beforeCommit?: (payment: Payment) => void | Promise<void>;
} = {};
