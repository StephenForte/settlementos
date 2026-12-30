// Authorization glue for the route handlers. lib/auth answers *who* the caller
// is; this answers *whether they may*. Colocated under app/api because it is an
// HTTP concern (statuses, response bodies) — lib/ stays framework-free.
//
// Errors are deliberately generic: an anonymous or invalid key both get the same
// 401, and a tenant asking for someone else's payment gets a 404 rather than a
// 403, so no response tells an attacker what exists.

import { NextResponse } from "next/server";
import { authenticate, isPlatformRole, type Principal, type Role } from "@/lib/auth";
import { apiError, fromThrown, SAFE_FAILURE_SUMMARY, type ApiErrorCode } from "@/lib/api-errors";
import type { ComplianceOutcome } from "@/lib/compliance";

// Re-exported so route handlers keep importing it from the guard layer while the
// pure definition lives beside Principal in lib/auth.ts (server components use it).
export { isPlatformRole };

/** Turn a client-safe error into the response to return. */
export function errorResponse(code: ApiErrorCode, message?: string): NextResponse {
  const { status, body } = apiError(code, message);
  return NextResponse.json(body, { status });
}

/**
 * The catch-path helper every handler uses: logs the real error server-side and
 * answers with a canned body. `fallback` applies when the thrown error is not an
 * ApiError; `context` labels the server log line.
 */
export function caughtErrorResponse(e: unknown, fallback: ApiErrorCode, context: string): NextResponse {
  const { status, body } = fromThrown(e, fallback, context);
  return NextResponse.json(body, { status });
}

export function unauthorized(): NextResponse {
  return errorResponse("unauthorized");
}

export function forbidden(): NextResponse {
  return errorResponse("forbidden");
}

export function notFound(): NextResponse {
  return errorResponse("not_found");
}

export function invalidRequest(message: string): NextResponse {
  return errorResponse("invalid_request", message);
}

export function conflict(message: string): NextResponse {
  return errorResponse("conflict", message);
}

/**
 * Identify the caller, or hand back the 401 to return. Callers narrow with
 * `if (result instanceof NextResponse) return result;`.
 */
export async function requirePrincipal(req: Request): Promise<Principal | NextResponse> {
  const principal = await authenticate(req);
  return principal ?? unauthorized();
}

/** As requirePrincipal, but the caller's role must be one of `roles` (else 403). */
export async function requireRole(req: Request, ...roles: Role[]): Promise<Principal | NextResponse> {
  const principal = await requirePrincipal(req);
  if (principal instanceof NextResponse) return principal;
  return roles.includes(principal.role) ? principal : forbidden();
}

/**
 * The audit-trail actor for a principal. The audit log records who the key says
 * they are, never what a request body claims — a caller cannot forge an actor.
 */
export function actorOf(principal: Principal): string {
  return `${principal.label} (${principal.role})`;
}

/**
 * Redact a payment's stored failure detail for tenant callers. The reason the
 * executor writes names assets, networks, free balances, and RPC failures —
 * operator diagnostics, not something to hand a counterparty. Platform roles
 * still see it verbatim.
 *
 * Returns a copy: never mutate the prisma row, which callers may still use.
 */
export function scrubFailureReason<T extends { failureReason: string | null }>(
  principal: Principal,
  payment: T
): T {
  if (isPlatformRole(principal) || payment.failureReason === null) return payment;
  return { ...payment, failureReason: SAFE_FAILURE_SUMMARY };
}

/** What a tenant sees in place of an audit event's raw detail. Valid JSON, so a
 *  consumer that parses `detail` still gets an object. */
const REDACTED_AUDIT_DETAIL = JSON.stringify({ redacted: true });

/**
 * Redact audit-event detail for tenant callers. Event detail is free-form and
 * routinely carries operator diagnostics — failure reasons naming treasury
 * balances and networks (transitionStatus merges the written columns in), and raw
 * viem/RPC error strings. Scrubbing only Payment.failureReason is not enough when
 * the same text rides inside an included audit event. Platform roles see detail
 * verbatim; a tenant still gets each event's action, timestamps, and hash (the
 * chain is intact — the hash was computed server-side over the original detail and
 * is verified against the DB, never this response). Never mutate the prisma rows.
 */
export function scrubAuditDetail<T extends { detail: string }>(principal: Principal, events: T[]): T[] {
  if (isPlatformRole(principal)) return events;
  return events.map((e) => ({ ...e, detail: REDACTED_AUDIT_DETAIL }));
}

/** Keys a tenant may see on the *other* party to a payment. Allow-list: a new
 *  Entity column cannot ride along unless it is named here. */
const TENANT_COUNTERPARTY_KEYS = ["id", "externalId", "name", "country"] as const;

/** Keys a tenant may see on a compliance check. Provider, score, reason codes,
 *  and rawResponse stay operator-internal — a reason code about a counterparty
 *  is the same class of leak as the raw vendor payload. */
const TENANT_COMPLIANCE_KEYS = ["id", "checkType", "status", "createdAt"] as const;

type CounterpartySource = {
  id: string;
  externalId: string;
  name: string;
  country: string;
};

type ComplianceSource = {
  id: string;
  checkType: string;
  status: string;
  createdAt: Date | string;
};

function pickAllowList<T extends object, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  const projected = {} as Pick<T, K>;
  for (const key of keys) {
    projected[key] = row[key];
  }
  return projected;
}

function projectPartyForTenant<T extends CounterpartySource>(
  principal: Principal,
  party: T
): T | Pick<T, (typeof TENANT_COUNTERPARTY_KEYS)[number]> {
  if (principal.entityId && party.id === principal.entityId) return party;
  return pickAllowList(party, TENANT_COUNTERPARTY_KEYS);
}

/**
 * Project a payment graph for tenant callers. Platform roles get the same
 * reference back. A tenant gets a copy: the counterparty entity is reduced to
 * id/externalId/name/country with no wallets key, and each compliance check is
 * reduced to id/checkType/status/createdAt. The caller's own entity row is
 * unchanged. Never mutate the Prisma row.
 */
export function scrubPaymentProjection<
  T extends {
    senderId: string;
    recipientId: string;
    sender?: CounterpartySource;
    recipient?: CounterpartySource;
    complianceChecks?: ComplianceSource[];
  },
>(principal: Principal, payment: T): T {
  if (isPlatformRole(principal)) return payment;

  const projected = { ...payment };
  if (payment.sender) {
    projected.sender = projectPartyForTenant(principal, payment.sender) as T["sender"];
  }
  if (payment.recipient) {
    projected.recipient = projectPartyForTenant(principal, payment.recipient) as T["recipient"];
  }
  if (payment.complianceChecks) {
    projected.complianceChecks = payment.complianceChecks.map((check) =>
      pickAllowList(check, TENANT_COMPLIANCE_KEYS)
    ) as T["complianceChecks"];
  }
  return projected;
}

/**
 * Project the execute response's compliance outcome. Platform roles get the same
 * reference back. A tenant gets the overall verdict and each check's type and
 * status only: provider, score, reason codes, timestamp, and the raw vendor
 * response stay operator-internal. Allow-list, like scrubPaymentProjection.
 */
export function scrubComplianceOutcome(principal: Principal, outcome: ComplianceOutcome) {
  if (isPlatformRole(principal)) return outcome;
  return {
    overall: outcome.overall,
    checks: outcome.checks.map((c) => ({ checkType: c.checkType, status: c.result.status })),
  };
}

/**
 * Authorize a write that drives one payment (quote/execute/cancel): the
 * OPERATOR, or the payment's sender — the party whose funds move. Returns the
 * response to send, or null when the caller may proceed.
 *
 * A REVIEWER decides on manual reviews but does not drive settlement, and the
 * recipient may watch a payment but not move it: both get 403. A tenant that is
 * not party to the payment gets the same 404 a nonexistent id gets, so no write
 * route becomes the existence oracle the read routes refuse to be.
 */
export function authorizePaymentWrite(
  principal: Principal,
  payment: { senderId: string; recipientId: string }
): NextResponse | null {
  if (principal.role === "OPERATOR") return null;
  if (principal.role !== "ENTITY") return forbidden();
  if (principal.entityId === payment.senderId) return null;
  return principal.entityId === payment.recipientId ? forbidden() : notFound();
}
