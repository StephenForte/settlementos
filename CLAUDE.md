@AGENTS.md

# SettlementOS — project status notes

Engineering guide (architecture, run/verify, invariants, gotchas) lives in
AGENTS.md above. README.md has full docs, DEMO.md the demo script, PRD.md the
product requirements + phase roadmap (canonical; updated 2026-07-08 with
implementation status and the JLTXX-inspired tokenized-MMF phase).

## State (2026-08-03)
- Phases 1–4 complete: single-chain settlement; FX/routing/compliance/liquidity;
  multi-chain demo (base-local 31337 + polygon-local 31338, simulated bridge);
  real Base Sepolia (84532) with public Basescan links.
- Phase 5 complete: vitest suite (unit/DB/on-chain integration, see AGENTS.md
  "Tests") + GitHub Actions CI. Lint, tsc, and tests all green.
- Phase 6 complete (2026-07-10): compliance-provider sandbox — OpenSanctions
  (sanctions match API) + Chainalysis sanctions oracle (keyless on-chain
  `isSanctioned()` wallet screening — the free HTTP API's signup no longer
  exists, so we read the public contract instead) in `lib/providers/`,
  env-driven dispatch with mock fallback (`OPENSANCTIONS_API_KEY` /
  `CHAINALYSIS_ORACLE_RPC_URL` in .env), fail-safe to MANUAL_REVIEW, raw
  provider evidence persisted on `ComplianceCheck.rawResponse`. Suite now 91
  tests; FIXTURE_ENV pins provider env off so tests stay hermetic (Vitest
  loads dev .env). Both providers smoke-tested LIVE (2026-07-10): oracle on
  Ethereum mainnet (Chatex SDN address → true, vitalik.eth → false);
  OpenSanctions match with Stephen's trial key (gmail-registered) — Rosneft
  score=1 match=true, clean name 0 results. .env has both
  `CHAINALYSIS_ORACLE_RPC_URL` and `OPENSANCTIONS_API_KEY`, so dev-server
  compliance runs are now real for sanctions + wallet checks. KYB stays
  mocked.
- Phase 7 code complete (2026-07-13, branch phase-7-polygon-amoy): polygon-amoy
  (80002) in the network registry, `loadDeployments()` generalized to one
  `deployments.<id>.json` overlay per live network, parameterized
  `scripts/deploy-testnet.mjs` (replaces deploy-base-sepolia.mjs; per-network
  gas-dust targets — Amoy enforces ~30 gwei so dust is ~100× Base Sepolia's),
  setup.mjs re-registers all live-network wallets. Suite now 93 tests.
- Phase 8 complete (2026-07-14, branch ralph/phase-8-tokenized-mmf — built
  autonomously by the Ralph loop in `scripts/ralph/`, 10/10 stories):
  JLTXX-inspired overnight liquidity parking per PRD §24. `TokenizedMMF.sol`
  (operator-permissioned subscribe/redeem, monotonic share index from 1e18),
  `TreasuryPosition` model + `mmfEligible`/`mmfOptIn` entity flags,
  `lib/treasury.ts` park/recall/accrueDaily (3.5% APY simulated, pure-bigint
  index math), 4 treasury API routes (opt-in guardrail → 403), route engine
  quotes against parked liquidity (`recall_required`) with executor
  auto-recall, Liquidity-page MMF card (park/recall/accrue, guardrail pills),
  segregation proven on-chain (escrow balance untouched through
  park→accrue→recall) with TREASURY_* events on the intact audit chain.
  Suite now 131 tests; full park→accrue→recall cycle also verified visually
  in the browser (+4.79 on 50k/day = 3.5%/365 exactly).
- Phase 7 deploy complete (2026-07-15): contracts live on Polygon Amoy —
  PaymentSettlement at the SAME address as Base Sepolia
  (0x9d8b8b7c476ab02306046f3da719d380fa0456aa, same deployer nonce sequence).
  First real bridged payment SETTLED: $25k USD→JPY, escrow+settle on Base
  Sepolia, mockJPY payout on Amoy (~7s). First attempt FAILED live on public
  RPC replica lag (settle + auto-refund both reverted "not initiated");
  fixed with `retryOnReplicaLag` in `operatorWrite` (lib/chain.ts, see AGENTS
  gotcha), stuck escrow recovered via manual failAndRefund + hash-correct
  audit events (chain INTACT). Suite now 135 tests. Deployer has ~0.33 POL
  left on Amoy (deploy cost ~0.23; faucet drips ~0.185/day if more needed —
  see auto-memory polygon-amoy-faucet-lessons).
- Phase 9 Track A complete (2026-07-16, branch ralph/phase-9-hardening — built
  autonomously by the Ralph loop in `scripts/ralph/`, 18/18 stories): production
  hardening per AUDIT.md. API-key identity + login cookie (US-001/2), authz +
  tenant scoping on every route (US-003/4), safe error vocabulary (US-005),
  compare-and-swap transitions + execution leases (US-006/7), idempotency keys
  (US-008), the compensation saga + operator repair view (US-009/10), bigint
  money/FX/liquidity math with canonical amount validation (US-011/12/13), exact
  per-payment allowances (US-014), the signer custody seam (US-015), atomic
  domain+audit writes (US-016), signed audit checkpoints (US-017), and baseline
  web hardening — CSP + security headers, 30 writes/min per principal, a 64KB
  body cap, cursor pagination, and a date-bounded CSV export (US-018). Suite now
  327 tests; lint, tsc, and build green.
- Phase 9 Track A hardened + merged (2026-07-16, PR #8 → main `e328ca2`): an
  8-angle multi-agent review found 16 confirmed issues; the 12 critical/high
  (double-payout, FAILED-strands-compensation, stuck-view visibility, quote-route
  CAS bypass, route-select race, create+audit atomicity, audit incremental→full
  verification, tenant page scoping, tenant audit-detail scrub, cookie 500,
  liquidity fallthrough, treasury idempotency) + 4 mediums (cursor oracle,
  unbounded lists, audit cursor overflow, 29→30-day reconciliation) + cleanups
  (withExecutionLease, fx parseScaledUnits) all fixed with regression tests.
  Suite 327 → 341. 2 PLAUSIBLE findings deferred to a background task (legacy
  amount rows, login x-forwarded-for spoof).
- Phase 9 Track B drafts written (2026-07-16, branch track-b-regulatory):
  `docs/regulatory/` — technical architecture + regulatory design, legal
  classification (framed as questions for counsel), partner integration, corridor
  strategy, and pilot options memos. Decisions: markdown memos, US-first, no legal
  conclusions. DRAFTS for Stephen's review; the legal memo is for actual counsel.
- ForteL2 integration F1–F5 (see `tasks/prd-fortel2-integration.md`):
  - F1 registry (`fortel2-sepolia` 852 + optional local 901) — PR #21.
  - F2 deploy to 852 — PR #24 (2026-07-24).
  - F3 first single-chain settle on the home rail — 2026-07-24
    (`pay_8c318fcae804`); F5 docs/demo beat landed with it (PR #26).
  - F4 TokenizedMMF on live networks — PR #29 (2026-08-03):
    `deploy-testnet.mjs` provisions `TokenizedMMF` + 50k mockUSDC yield
    buffer + treasury approval on every live network (base-sepolia /
    polygon-amoy / fortel2-sepolia); hermetic overlay wiring test added;
    park→accrue→recall verified on a local chainId-852 node. Suite 398 tests.
    **Verified live 2026-08-07** — see the live-session entry below.
- ForteL2 parallel-worker waves 1+2 (2026-08-03, PRs #32–#37, dispatched per
  `tasks/fortel2-worker-plan.md` with `tasks/fortel2-decisions-2026-08-03.md`
  as the wave decisions log):
  - T1 (PR #33): hermetic BRIDGE_AND_SETTLE quoting proof for
    base-sepolia↔fortel2-sepolia (`tests/db/fortel2-bridge-route.test.ts`) +
    bridge manual-QA runbook. Surfaced T1-1 (receipt-loss double-pay window)
    and T1-2 (replica-lag retries wasted on a single-sequencer rail).
  - T2 (PR #34): deploy script mode-aware — auto-detected full / MMF add-on
    (fund + buffer + approval merged into an existing overlay) / no-op, plus
    `--preflight-only`; preflight extracted into unit-tested helpers.
  - T3 (PR #35): MMF live-redeploy runbook
    (`tasks/runbooks/fortel2-mmf-redeploy.md`) + treasury-seam tests.
  - T4 (PR #37): executor RPC resilience — `destinationTxHash` persisted on
    submit as an *attempt*, catch path reconciles the destination receipt
    (`transactionOutcome`) before compensating or completing forward, unknown
    outcome stays PAYOUT_PENDING in the stuck view, `repairCompensation`
    refuses on confirmed/unknown, `replicaLagRetries` 0 on fortel2-*/local.
  - Suite 398 → 438. T5 (hardening review) was held until after the live 852
    session; it landed as PR #41 (see below).
- ForteL2 live session (2026-08-07) — full results and every tx hash in
  `tasks/runbooks/fortel2-live-session-2026-08-07.md`:
  - **F4/US-F005 done live**: the 2026-07-24 deploy was intact, so T2's MMF
    **add-on** path applied — `TokenizedMMF` `0xaed29387417dad9ab1993332e2c2b99d35ffe7ff`
    + 50k buffer + treasury MAX approval, escrow/tokens untouched; a re-run
    then reported `noop` (T2's idempotency, live). park→accrue→recall of 50k
    returned **50004.79452** (+4.794520 = 3.5%/365 exactly, index matched an
    independent recompute). **Escrow balance delta 0.000000** through the
    cycle *and* through a later real settlement — segregation proven on-chain.
  - **F7/US-F008 done live**, both directions with dual hashes:
    `base-local`→`fortel2-sepolia` (~4.5s; recipient's ForteL2 mockJPY moved
    +3,915,077, exactly the quote) and `fortel2-sepolia`→`base-local` (~12.5s,
    escrow+settle on the L2). No bridge code was written — T1 was right that
    the path was already network-pair generic.
  - **T4's persist-on-submit verified in production**: two events per
    cross-chain payment, `bridge.destination_payout_submitted` then
    `bridge.destination_payout`. Audit INTACT throughout.
  - Second bridge leg is `base-local`, **not** Base Sepolia: this machine's
    `deployments.base-sepolia.json` / `.polygon-amoy.json` were gone and were
    never committed (they hold generated wallet keys). An earlier note claimed
    those networks' signing keys were wholly unrecoverable — that was too
    broad. What was lost is the **generated treasury/entity keys in the
    overlay**; what survived is the live contracts plus `DEPLOYER_PRIVATE_KEY`
    in `.env` (the on-chain operator). Base Sepolia is adoptable via
    `scripts/deploy-testnet.mjs --adopt` (J1) without redeploying escrow/tokens
    or breaking the same-address property. Polygon Amoy remains without an
    overlay (same class of loss; not yet adopted). `npm run setup` was run to
    restore the local chains after this session's evidence was committed; the
    ForteL2 overlay and its MMF survived.
  - **`chain/deployments.fortel2-sepolia.json` is the only copy of ForteL2's
    generated wallet keys — back it up offline.** Losing an overlay costs the
    generated wallets, not the contracts or the deployer/operator key.
  - Not run: 3 of T4's 4 live checks (staged receipt-loss timing needs the
    test-only `executorTestHooks`); hermetic tests cover them.
- **ForteL2 re-genesis is the entry gate to Phase 7, not its exit** (confirmed
  by the ForteL2 side 2026-08-11; fault-game immutables only change via
  redeploy, so the wipe opens the phase). Every ForteL2 address we hold is on
  that clock: escrow, the three mock tokens, and `TokenizedMMF`
  `0xaed29387417dad9ab1993332e2c2b99d35ffe7ff`. **Earlier in the sequence is not
  sooner in time**: Phase 7 is "Planned", not scheduled, no date attached, and
  the ForteL2 deployment stays pinned until it (their 2026-08-11 follow-up).
  Consequences: back up `chain/deployments.fortel2-sepolia.json` for the
  *current* chain only — its generated wallet keys cannot sign on the post-wipe
  chain, so the backup is not insurance against re-genesis; the 2026-08-07
  live-session hashes stop resolving. **Recovery is a full redeploy, not
  `--adopt`** — adopt bytecode-verifies *surviving* contracts and regenerates
  only the wallets around them, so it is the overlay-lost/chain-intact path
  (Base Sepolia J1) and has nothing to verify after a wipe. Move the old overlay
  aside, run the full deploy, re-seed wallets, re-verify one settlement,
  republish the explorer address book; record the new addresses in
  `ADOPTABLE_NETWORKS` afterwards so a *future* overlay loss can adopt. Cost is
  roughly an afternoon of attention, so it is not worth pre-optimizing — the
  same-beat request (bundling re-genesis with their off-box write-URL publish)
  was **withdrawn** 2026-08-11 for that reason; the two are gated independently
  (theirs on a US-012 security go/no-go) and the write URL should ship whenever
  it clears. They owe us ≥1 day's notice plus the new addresses once they exist,
  written into their reset runbook (README "Network reset procedure" step 1 and
  the `resetPolicy` field in `rail-interface.json`).
- **Registry id `fortel2-sepolia` is confirmed fixed across re-genesis**
  (2026-08-11). It is registry metadata keyed to the rail, not a deployment
  artifact — chain id 852 and the key both survive a state wipe. ForteL2 dropped
  it from `openQuestions` in their `deployments/rail-interface.json` and recorded
  that regenerating that file must not reopen it. The sibling `fortel2-local`
  (901) keeps the same `fortel2-<environment>` convention. Do not rename either:
  the literal `fortel2-` prefix drives `replicaLagRetries()` (lib/chain.ts:329),
  the overlay filename, and the `FORTEL2_SEPOLIA_*` env stems.
- T5 complete (2026-08-07, PR #41): hardening review of the ForteL2 surface
  after the live 852 session (`tasks/fortel2-hardening-review-2026-08.md`,
  T5-1…T5-12). Residual rulings R1–R4 (no auto-act on unknown destination
  evidence; do not map a missing receipt to "absent"). Low-risk fixes landed
  in-branch: destination hash kept in memory before the DB persist so a
  persist throw still reconciles (T5-9), `stuckPayments` candidacy widened
  to every PAYOUT_PENDING (T5-10), add-on treasury key bound to the overlay
  address (T5-11), R4 regression that a missing receipt is `unknown`
  (T5-12). Larger money-path items (compensation receipt-loss, execute-time
  recall, R1 operator re-reconcile) went to T6/T7.
- T6 complete (2026-08-07, PR #44): compensation attempt-hash reconciliation,
  mirroring T4's destination-leg shape. `compensationTxHash` is persisted on
  submit as an *attempt*; `transactionOutcome` is read before any re-send
  (confirmed → COMPENSATED with no second transfer; unknown → refuse, stay
  COMPENSATION_PENDING; reverted → a fresh transfer is correct). R1's
  operator tool is `POST /api/payments/[id]/reconcile` →
  `reconcileUnresolvedPayment`: re-reads chain evidence under the execution
  lease and never broadcasts. Confirmed destination completes forward;
  reverted destination opens COMPENSATION_PENDING for `/repair` to send.
- T7 complete (2026-08-07, PR #46): execute-time auto-recall gated on the
  measured free balance, not the frozen quote `recall_required` (T5-6).
  Step 0 reads `availableLiquidity` and, when free is short, `parkedBalance`
  (`lib/executor.ts:337`); recall only if parked > 0 in that asset, so a
  wrong-asset destination falls through to the existing
  insufficient-liquidity check rather than failing as Auto-recall. When
  free already covers, the fund is not touched.
- T8 complete (2026-08-22, PR #91): on-chain verification for non-adopt deploy paths
  (`scripts/deploy-testnet.mjs`). After `decideDeployMode` + the adoptable-full
  guard, and before `--preflight-only` returns, every overlay-recorded address
  is bytecode-checked and every recorded token's `decimals()` is compared to
  the overlay. Empty or wrong-identity aborts (names every offender + the
  overlay path to move aside); does not auto-escalate to `full`;
  `--force-full-deploy` does not bypass. `decideDeployMode` stays pure. Residual:
  PaymentSettlement/TokenizedMMF identity is presence-only.
- J9 complete (2026-08-13, PR #67, `6da310f`): `priorityFeeFor()` in
  `lib/chain.ts` returns `1n` on `fortel2-*` (sequencer floor is 1 wei; the
  node's GPO default was 1,000,000 wei and viem was using it) and
  `undefined` elsewhere so Amoy / Base Sepolia keep estimating. Measured on
  `pay_4bf481cdc9ea`.
- PR #68 (2026-08-13, `5cfef8b`): ForteL2 calldata DA (batches posted to L1
  as calldata, not blobs, so posted history is permanently re-derivable
  from L1), span batches (shipped 2026-08-13, ~12× L1 cost reduction,
  invisible to SettlementOS), and fee provenance recorded in the
  regulatory memos §10, README, and AGENTS.md.
- Security scan wave SEC-1..3 complete (2026-12-29, PRs #101–#103; record in
  `tasks/security-scan-2026-12-29.md`): cancel can no longer strand a liquidity
  reservation (opt-in lease check on `transitionStatus`, reservation committed
  inside the LIQUIDITY_RESERVED transition, unused holds listed in the stuck
  view); tenant payment reads project the counterparty and compliance checks by
  allow-list (`scrubPaymentProjection`); every reconciliation CSV cell goes
  through `csvCell` (lib/csv.ts). Suite now 713 tests. Open: who may clear an
  abandoned execution lease (operator decision).
- NEXT: optional F6 explorer address book — build it so the ForteL2 rows can
  be **re-keyed** after the re-genesis rather than holding it until then (an
  earlier note here said those addresses were "now final", which the
  re-genesis gate makes false; a later one said hold, which assumed an
  audience — this is a one-user POC and no one outside sees the rail before
  the wipe). Optional J8 MCP server — nothing waits on it. Stephen's review
  of the Track B regulatory drafts; the US-F007 checkbox inconsistency in
  the PRD still needs Stephen's call.

## Base Sepolia (live)
- Deployed 2026-07-07, verified with a real settled payment.
  PaymentSettlement: 0x9d8b8b7c476ab02306046f3da719d380fa0456aa; first settled
  payment tx 0xdbf963150f5c1c90e3a007cc474c3fd42255fd3d019e3d71a6d821528fe258c5.
- Deployer/operator 0x5128889F20Ec13e0Be38b2BeBC568594159B652d (key in .env).
  Verified 2026-08-10: contracts still live (PaymentSettlement 4270 bytes,
  mockUSDC/mockJPY/mockSGD each with code); deployer balance ~2.048 ETH,
  nonce 24. Overlay was lost earlier; adopt via
  `node --env-file=.env scripts/deploy-testnet.mjs base-sepolia --adopt`
  (see `tasks/runbooks/adopt-base-sepolia.md`) regenerates treasury/entity
  wallets and adds TokenizedMMF (pre-F4 deploy had none) without redeploying
  escrow/tokens.
- Faucet lessons are in auto-memory (base-sepolia-faucet-lessons).

## Database (2026-08-10)
- Provider is **Postgres** (`provider = "postgresql"`), not SQLite. Tables live in
  the `settlementos` schema via `DATABASE_URL=...?schema=settlementos` so a shared
  Render instance can keep chainbank in `public.*`.
- Local prerequisite: Postgres 18 on loopback. `npm test` creates/drops an
  ephemeral database; `npm run setup` refuses non-localhost URLs (wipe guard).
- Deployed schema path: `npm run db:deploy` (`prisma migrate deploy`). Local reset
  still uses `prisma db push` inside `npm run setup`.
- Audit chain serialization under READ COMMITTED: `lockAuditChain` advisory lock
  in `lib/audit.ts` (see AGENTS.md invariant + `tests/db/audit-concurrency.test.ts`).
