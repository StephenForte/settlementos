import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as paymentsGET } from "@/app/api/payments/route";
import { POST as cancelPOST } from "@/app/api/payments/[id]/cancel/route";
import { API_KEY_HEADER } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { executePayment, stuckPayments } from "@/lib/executor";
import * as transitions from "@/lib/transitions";
import { freeTreasuryBalance } from "@/lib/treasury";
import { API_KEYS } from "../fixture";
import { createApprovedPayment, createDraftPayment } from "../helpers/payments";

function cancel(id: string) {
  const req = new NextRequest(`http://test.local/api/payments/${id}/cancel`, {
    method: "POST",
    headers: { [API_KEY_HEADER]: API_KEYS.entities.ent_acme_us },
  });
  return cancelPOST(req, { params: Promise.resolve({ id }) });
}

// Interpose at the real transition boundary, without sleeps or a second
// implementation of the swap. The callback runs before the payment row is locked.
function beforeReservation(id: string, run: () => Promise<void>) {
  const original = transitions.transitionStatus;
  vi.spyOn(transitions, "transitionStatus").mockImplementationOnce(async (payment, to, opts) => {
    expect([payment.id, to]).toEqual([id, "LIQUIDITY_RESERVED"]);
    await run();
    return original(payment, to, opts);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  delete transitions.transitionTestHooks.beforeCommit;
});

describe("cancellation and execution", () => {
  it("refuses cancellation under the execution lease and lets settlement finish", async () => {
    const { id } = await createApprovedPayment({ amount: "100.00" });
    beforeReservation(id, async () => {
      const held = await prisma.payment.findUniqueOrThrow({ where: { id } });
      expect(held.status).toBe("APPROVED");
      expect(held.executionLeaseId).toEqual(expect.any(String));
      const response = await cancel(id);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error_code: "conflict", message: expect.any(String) });
      expect(await prisma.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: "APPROVED", executionLeaseId: held.executionLeaseId, leasedAt: held.leasedAt,
      });
      expect(await prisma.auditEvent.count({
        where: { paymentId: id, action: "payment.status.cancelled" },
      })).toBe(0);
    });

    expect(await executePayment(id)).toMatchObject({ status: "SETTLED", executionLeaseId: null });
    expect(transitions.transitionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id }), "LIQUIDITY_RESERVED", expect.anything()
    );
  });

  it.each(["status", "lease"])("reserves nothing when the %s changes before the swap", async (change) => {
    const { id } = await createApprovedPayment({ amount: "100.00" });
    const before = await freeTreasuryBalance("base-local", "mockJPY");
    const write = change === "status" ? { status: "CANCELLED" } : { executionLeaseId: "replacement" };
    beforeReservation(id, async () => {
      // A separate writer changes just one predicate, leaving the other intact.
      await prisma.payment.update({ where: { id }, data: write });
    });

    await expect(executePayment(id)).rejects.toMatchObject({ code: "conflict" });
    const after = await prisma.payment.findUniqueOrThrow({ where: { id } });
    expect(after.status).toBe(change === "status" ? "CANCELLED" : "APPROVED");
    expect(after.executionLeaseId).toBe(change === "status" ? null : "replacement");
    expect.soft(await freeTreasuryBalance("base-local", "mockJPY")).toEqual(before);
    expect(await prisma.liquidityReservation.count({
      where: { paymentId: id, status: "RESERVED" },
    })).toBe(0);
    expect(await prisma.auditEvent.count({
      where: { paymentId: id, action: "payment.status.liquidity_reserved" },
    })).toBe(0);
  });

  it("rolls back the reservation, status and audit together on a late failure", async () => {
    const { id } = await createApprovedPayment({ amount: "100.00" });
    transitions.transitionTestHooks.beforeCommit = (updated) => {
      if (updated.id === id && updated.status === "LIQUIDITY_RESERVED") {
        throw new Error("abort reservation commit");
      }
    };
    await expect(executePayment(id)).rejects.toThrow("abort reservation commit");
    expect(await prisma.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "APPROVED", executionLeaseId: null, leasedAt: null,
    });
    expect(await prisma.liquidityReservation.findUnique({ where: { paymentId: id } })).toBeNull();
    expect(await prisma.auditEvent.count({
      where: { paymentId: id, action: "payment.status.liquidity_reserved" },
    })).toBe(0);
  });

  it("checks for a lease acquired after the cancel route read", async () => {
    const { id } = await createApprovedPayment();
    const original = transitions.transitionStatus;
    vi.spyOn(transitions, "transitionStatus").mockImplementationOnce(async (payment, to, opts) => {
      expect(to).toBe("CANCELLED");
      await prisma.payment.update({
        where: { id }, data: { executionLeaseId: "new-lease", leasedAt: new Date() },
      });
      return original(payment, to, opts);
    });
    expect((await cancel(id)).status).toBe(409);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "APPROVED", executionLeaseId: "new-lease",
    });
  });

  it("allows cancellation of an unleased approved payment", async () => {
    const { id } = await createApprovedPayment();
    const response = await cancel(id);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ payment_id: id, status: "CANCELLED" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "CANCELLED", executionLeaseId: null,
    });
  });

  it("reports a conflict if cancellation wins before the executor re-reads", async () => {
    const { id } = await createApprovedPayment();
    await cancel(id);
    await expect(executePayment(id)).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("stranded reservations", () => {
  it.each(["CANCELLED", "REJECTED", "EXPIRED", "FAILED", "REFUNDED", "SETTLED", "COMPENSATED"])(
    "lists %s without escrow only while liquidity remains reserved",
    async (status) => {
      const { id } = await createDraftPayment();
      await prisma.payment.update({ where: { id }, data: { status } });
      const find = async () => (await stuckPayments()).find((row) => row.payment.id === id);
      expect(await find()).toBeUndefined();

      await prisma.liquidityReservation.create({
        data: { paymentId: id, asset: "mockJPY", network: "base-local", amount: "100" },
      });
      try {
        const reservation = { status: "RESERVED", asset: "mockJPY", network: "base-local", amount: "100" };
        expect(await find()).toMatchObject({ payment: { id, status, reservation }, escrowState: "NONE" });
        const response = await paymentsGET(new NextRequest("http://test.local/api/payments?stuck=true", {
          headers: { [API_KEY_HEADER]: API_KEYS.operator },
        }));
        expect(response.status).toBe(200);
        const row = (await response.json()).payments.find((p: { id: string }) => p.id === id);
        expect(row.reservation).toEqual(reservation);
      } finally {
        // Leave audited payments intact and restore the shared fixture's free balance.
        await prisma.liquidityReservation.update({
          where: { paymentId: id }, data: { status: "RELEASED" },
        });
      }
      expect(await find()).toBeUndefined();
    }
  );
});
