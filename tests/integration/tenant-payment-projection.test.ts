// Tenant payment reads must project the counterparty and compliance rows.
// Allow-list key sets are the contract: a new Entity / Wallet / ComplianceCheck
// column cannot reach a tenant without this file changing.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as paymentGET } from "@/app/api/payments/[id]/route";
import { GET as paymentsGET } from "@/app/api/payments/route";
import { API_KEY_HEADER, principalForKey } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getPayment, listPayments } from "@/lib/mcp/tools";
import { API_KEYS } from "../fixture";

const COUNTERPARTY_KEYS = ["country", "externalId", "id", "name"];
const COMPLIANCE_KEYS = ["checkType", "createdAt", "id", "status"];

const RAW_SENTINEL = "SEC2_RAW_RESPONSE_SENTINEL_9f3a";
const REASON_SENTINEL = "SEC2_REASON_CODE_SENTINEL_7c1b";
const ACME_WALLET_SENTINEL = "0xsec2acmewallet000000000000000000000001";
const TOKYO_WALLET_SENTINEL = "0xsec2tokyowallet00000000000000000000002";

const PAYMENT_ID = "pay_sec2_projection";

function get(path: string, key: string) {
  return new NextRequest(`http://test.local${path}`, {
    headers: { [API_KEY_HEADER]: key },
  });
}

const routeParams = (id: string) => ({ params: Promise.resolve({ id }) });

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort();
}

function assertNoSentinels(serialized: string, counterpartyWallet: string) {
  expect(serialized).not.toContain(RAW_SENTINEL);
  expect(serialized).not.toContain(REASON_SENTINEL);
  expect(serialized).not.toContain(counterpartyWallet);
}

type Party = {
  id: string;
  sender?: Record<string, unknown>;
  recipient?: Record<string, unknown>;
  complianceChecks?: Record<string, unknown>[];
};

function counterpartyOf(payment: Party, role: "sender" | "recipient") {
  return role === "sender" ? payment.recipient : payment.sender;
}

let acmePrincipal: NonNullable<Awaited<ReturnType<typeof principalForKey>>>;
let tokyoPrincipal: NonNullable<Awaited<ReturnType<typeof principalForKey>>>;
let originalAcmeWallet: { id: string; address: string } | null = null;
let originalTokyoWallet: { id: string; address: string } | null = null;

beforeAll(async () => {
  const [acme, tokyo] = await Promise.all([
    principalForKey(API_KEYS.entities.ent_acme_us),
    principalForKey(API_KEYS.entities.ent_tokyo_supplier),
  ]);
  if (!acme || !tokyo) throw new Error("fixture keys did not resolve");
  acmePrincipal = acme;
  tokyoPrincipal = tokyo;

  const [sender, recipient] = await Promise.all([
    prisma.entity.findUniqueOrThrow({
      where: { externalId: "ent_acme_us" },
      include: { wallets: true },
    }),
    prisma.entity.findUniqueOrThrow({
      where: { externalId: "ent_tokyo_supplier" },
      include: { wallets: true },
    }),
  ]);

  const acmeWallet = sender.wallets.find((w) => w.network === "base-local") ?? sender.wallets[0];
  const tokyoWallet = recipient.wallets.find((w) => w.network === "base-local") ?? recipient.wallets[0];
  if (!acmeWallet || !tokyoWallet) throw new Error("fixture wallets missing");
  originalAcmeWallet = { id: acmeWallet.id, address: acmeWallet.address };
  originalTokyoWallet = { id: tokyoWallet.id, address: tokyoWallet.address };

  await prisma.wallet.update({
    where: { id: acmeWallet.id },
    data: { address: ACME_WALLET_SENTINEL },
  });
  await prisma.wallet.update({
    where: { id: tokyoWallet.id },
    data: { address: TOKYO_WALLET_SENTINEL },
  });

  await prisma.payment.upsert({
    where: { id: PAYMENT_ID },
    update: {},
    create: {
      id: PAYMENT_ID,
      senderId: sender.id,
      recipientId: recipient.id,
      amount: "1000.00",
      sourceCurrency: "USD",
      destinationCurrency: "JPY",
      sourceAsset: "mockUSDC",
      destinationAsset: "mockJPY",
      sourceNetwork: "base-local",
      destinationNetwork: "base-local",
      referenceId: "INV-SEC2",
    },
  });

  await prisma.complianceCheck.deleteMany({ where: { paymentId: PAYMENT_ID } });
  await prisma.complianceCheck.create({
    data: {
      paymentId: PAYMENT_ID,
      provider: "opensanctions",
      checkType: "SANCTIONS",
      status: "PASS",
      score: 0,
      reasonCodes: JSON.stringify([REASON_SENTINEL]),
      rawResponse: JSON.stringify({ sentinel: RAW_SENTINEL, rpc: "https://secret.example/rpc" }),
    },
  });
});

afterAll(async () => {
  await prisma.complianceCheck.deleteMany({ where: { paymentId: PAYMENT_ID } });
  await prisma.payment.deleteMany({ where: { id: PAYMENT_ID } });
  if (originalAcmeWallet) {
    await prisma.wallet.update({
      where: { id: originalAcmeWallet.id },
      data: { address: originalAcmeWallet.address },
    });
  }
  if (originalTokyoWallet) {
    await prisma.wallet.update({
      where: { id: originalTokyoWallet.id },
      data: { address: originalTokyoWallet.address },
    });
  }
});

async function restDetail(key: string) {
  const res = await paymentGET(get(`/api/payments/${PAYMENT_ID}`, key), routeParams(PAYMENT_ID));
  expect(res.status).toBe(200);
  return (await res.json()).payment as Party;
}

async function restListRow(key: string) {
  const res = await paymentsGET(get("/api/payments?limit=200", key));
  expect(res.status).toBe(200);
  const row = (await res.json()).payments.find((p: { id: string }) => p.id === PAYMENT_ID) as
    | Party
    | undefined;
  expect(row).toBeDefined();
  return row!;
}

describe("T1 tenant projection — sender and recipient, four surfaces", () => {
  const tenants = [
    {
      role: "sender" as const,
      key: API_KEYS.entities.ent_acme_us,
      principal: () => acmePrincipal,
      counterpartyWallet: TOKYO_WALLET_SENTINEL,
    },
    {
      role: "recipient" as const,
      key: API_KEYS.entities.ent_tokyo_supplier,
      principal: () => tokyoPrincipal,
      counterpartyWallet: ACME_WALLET_SENTINEL,
    },
  ];

  for (const tenant of tenants) {
    it(`GET /api/payments/[id] as ${tenant.role} projects counterparty and checks`, async () => {
      const payment = await restDetail(tenant.key);
      const counterparty = counterpartyOf(payment, tenant.role)!;
      expect(sortedKeys(counterparty)).toEqual(COUNTERPARTY_KEYS);
      expect(counterparty).not.toHaveProperty("wallets");
      expect(payment.complianceChecks?.length).toBeGreaterThan(0);
      for (const check of payment.complianceChecks ?? []) {
        expect(sortedKeys(check)).toEqual(COMPLIANCE_KEYS);
      }
      assertNoSentinels(JSON.stringify(payment), tenant.counterpartyWallet);
    });

    it(`GET /api/payments as ${tenant.role} projects the counterparty`, async () => {
      const payment = await restListRow(tenant.key);
      const counterparty = counterpartyOf(payment, tenant.role)!;
      expect(sortedKeys(counterparty)).toEqual(COUNTERPARTY_KEYS);
      expect(counterparty).not.toHaveProperty("wallets");
      assertNoSentinels(JSON.stringify(payment), tenant.counterpartyWallet);
    });

    it(`MCP get_payment as ${tenant.role} projects counterparty and checks`, async () => {
      const { payment } = await getPayment(tenant.principal(), { payment_id: PAYMENT_ID });
      const counterparty = counterpartyOf(payment as Party, tenant.role)!;
      expect(sortedKeys(counterparty)).toEqual(COUNTERPARTY_KEYS);
      expect(counterparty).not.toHaveProperty("wallets");
      expect(payment.complianceChecks.length).toBeGreaterThan(0);
      for (const check of payment.complianceChecks) {
        expect(sortedKeys(check)).toEqual(COMPLIANCE_KEYS);
      }
      assertNoSentinels(JSON.stringify(payment), tenant.counterpartyWallet);
    });

    it(`MCP list_payments as ${tenant.role} projects the counterparty`, async () => {
      const page = await listPayments(tenant.principal(), { limit: 200 });
      const payment = page.payments.find((p) => p.id === PAYMENT_ID);
      expect(payment).toBeDefined();
      const counterparty = counterpartyOf(payment as Party, tenant.role)!;
      expect(sortedKeys(counterparty)).toEqual(COUNTERPARTY_KEYS);
      expect(counterparty).not.toHaveProperty("wallets");
      assertNoSentinels(JSON.stringify(payment), tenant.counterpartyWallet);
    });
  }
});

describe("T2 OPERATOR reads stay unprojected", () => {
  it("GET /api/payments/[id] still includes rawResponse, score, wallets, and kybStatus", async () => {
    const payment = await restDetail(API_KEYS.operator);
    const serialized = JSON.stringify(payment);
    expect(serialized).toContain(RAW_SENTINEL);
    expect(serialized).toContain(REASON_SENTINEL);
    expect(serialized).toContain(TOKYO_WALLET_SENTINEL);
    expect(payment.complianceChecks?.[0]).toEqual(
      expect.objectContaining({ rawResponse: expect.stringContaining(RAW_SENTINEL), score: 0 })
    );
    expect(payment.sender).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
    expect(payment.recipient).toEqual(
      expect.objectContaining({
        kybStatus: "PASSED",
        wallets: expect.arrayContaining([expect.objectContaining({ address: TOKYO_WALLET_SENTINEL })]),
      })
    );
  });

  it("GET /api/payments still includes kybStatus on both parties", async () => {
    const payment = await restListRow(API_KEYS.operator);
    expect(payment.sender).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
    expect(payment.recipient).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
  });

  it("MCP get_payment still includes rawResponse, score, wallets, and kybStatus", async () => {
    const operator = await principalForKey(API_KEYS.operator);
    if (!operator) throw new Error("operator key did not resolve");
    const { payment } = await getPayment(operator, { payment_id: PAYMENT_ID });
    const serialized = JSON.stringify(payment);
    expect(serialized).toContain(RAW_SENTINEL);
    expect(payment.complianceChecks[0]).toEqual(
      expect.objectContaining({ rawResponse: expect.stringContaining(RAW_SENTINEL), score: 0 })
    );
    expect(payment.sender).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
    expect(payment.recipient.wallets.some((w) => w.address === TOKYO_WALLET_SENTINEL)).toBe(true);
  });

  it("MCP list_payments still includes kybStatus on both parties", async () => {
    const operator = await principalForKey(API_KEYS.operator);
    if (!operator) throw new Error("operator key did not resolve");
    const page = await listPayments(operator, { limit: 200 });
    const payment = page.payments.find((p) => p.id === PAYMENT_ID);
    expect(payment?.sender).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
    expect(payment?.recipient).toEqual(expect.objectContaining({ kybStatus: "PASSED" }));
  });
});
