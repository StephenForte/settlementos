# Security scan wave — 2026-12-29 (SEC-1..3)

An automated scan of `64bfef9` reported three MEDIUM findings. Each was confirmed
by code trace before any work was dispatched, fixed by a separate worker on
disjoint files, and reviewed by the planner before merge.

## Tasks

| ID | Finding | PR | Merge commit | Files owned |
|---|---|---|---|---|
| SEC-1 | A cancel racing an execute could leave a RESERVED liquidity reservation on a CANCELLED payment, invisible to the stuck view | #101 | `6f4d922` | `lib/transitions.ts`, `lib/executor.ts`, cancel route, `app/payments/stuck/` |
| SEC-2 | Tenant payment reads returned unredacted compliance checks and the counterparty's entity and wallet rows | #102 | `8cac095` | `app/api/guard.ts` (additive), payment read routes, `lib/mcp/tools.ts`, payment detail page |
| SEC-3 | Reconciliation CSV cells were not neutralised against spreadsheet formulas | #103 | `4d738bc` | `lib/csv.ts`, reconciliation route |

## What was verified, and how

| ID | Planner verification |
|---|---|
| SEC-1 | Read the lease, reservation, and stuck-view changes line by line; listed every `expectedLeaseId` caller (cancel and the reserve step only). Re-ran typecheck and the full suite on the branch merged with main at `8cac095`: 78 files, 693 / 693. CI green on `5fd800b`. Stuck page not checked in a browser. |
| SEC-2 | Read the scrubber and all four call sites; confirmed allow-list construction and exact key-set assertions in the tests. CI green on `96ddf4d`. Suite **not** re-run locally by the planner (other workers were using the fixed test ports); 665 → 679 is the worker's count, later consistent with the SEC-1 and SEC-3 runs. Manual page check is the worker's report. |
| SEC-3 | Read `csvCell` and the route change. The worker's sandbox could not reach Postgres, so its two route tests were first run by the planner: typecheck, lint on the changed files, and the full suite on `0589def` merged with main at `6f4d922`: 80 files, 713 / 713. |

Suite after the wave: 713 tests in 80 files.

## Decisions

- **SEC-D1 — tenant projection shapes.** A tenant sees a compliance check as
  `id / checkType / status / createdAt` and the counterparty as
  `id / externalId / name / country`, no wallets. Stricter than the finding's
  minimum: a reason code about a counterparty is itself the leak.
- **SEC-D2 — lease expectation is opt-in.** `transitionStatus` checks the lease
  only when asked; cancel and the reserve step ask. Unconditional would make the
  executor refuse its own payment.
- **SEC-D3 — neutralise CSV on export, not at creation.** Stored values stay what
  the client sent; rows already stored are covered.

## Open, for the operator

- **Abandoned execution lease.** Nothing expires a lease. After SEC-1 an abandoned
  lease on an APPROVED payment blocks cancel as well as execute. Nothing is
  escrowed or reserved for such a payment. Who may clear it, after how long, and
  on what evidence is undecided.
- **Releasing an unused reservation.** The stuck view now lists them; there is no
  operator route to release one.
- **Reconciliation export is a GET that writes an audit event.** Left as is;
  changing the method breaks the UI link.
- **Stuck API vs page.** The page lists unused holds on a re-genesised source; the
  `?stuck=true` API still filters those rows out.

## Dispatch lessons (process, not product)

- Briefs were first delivered as attached files. Workers treated attached
  instructions as not coming from the operator and blocked every push and PR.
  Briefs go inline in chat.
- Briefs told workers to clone outside the folder they were launched in. Sandboxed
  workers then needed approval for every command. Step 0 must be "work where you
  were launched", with each worker launched in its own folder.
- Briefs were issued before the tracker project id was known, so two versions
  circulated and one worker never reported.
- Worker sandboxes could not reach GitHub or Postgres. Check both before dispatch.
