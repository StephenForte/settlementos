// The execute response is the fifth tenant surface for compliance results: a
// sender ENTITY gets overall + checkType/status, platform roles get everything.

import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as executePOST } from "@/app/api/payments/[id]/execute/route";
import { API_KEY_HEADER } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { API_KEYS } from "../fixture";
import { createDraftPayment } from "../helpers/payments";

// Above the $1M hard limit → REJECTED; above the $250k review threshold → MANUAL_REVIEW.
const CASES = [
  { overall: "REJECTED", amount: "1500000.00" },
  { overall: "MANUAL_REVIEW", amount: "300000.00" },
];

// Raw status update, unaudited: execute only screens a QUOTED payment. These rows
// are audited by execute, so they are never deleted (it would break the chain).
async function quotedPayment(amount: string) {
  const { id } = await createDraftPayment({ amount });
  await prisma.payment.update({ where: { id }, data: { status: "QUOTED" } });
  return id;
}

function execute(id: string, key: string, idempotencyKey?: string) {
  const req = new NextRequest(`http://test.local/api/payments/${id}/execute`, {
    method: "POST",
    headers: {
      [API_KEY_HEADER]: key,
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
  });
  return executePOST(req, { params: Promise.resolve({ id }) });
}

const sortedKeys = (value: object) => Object.keys(value).sort();

describe.each(CASES)("execute ending $overall", ({ overall, amount }) => {
  it("projects compliance for the sender ENTITY, on the first call and the replay", async () => {
    const id = await quotedPayment(amount);
    const key = `sec4-${id}`;

    for (const replay of [false, true]) {
      const res = await execute(id, API_KEYS.entities.ent_acme_us, key);
      expect(res.status).toBe(200);
      expect(res.headers.get("idempotent-replay")).toBe(replay ? "true" : null);

      const text = await res.text();
      for (const forbidden of ["provider", "score", "reason_codes", "raw", "timestamp"]) {
        expect(text).not.toContain(forbidden);
      }
      const body = JSON.parse(text);
      expect(sortedKeys(body)).toEqual(["compliance", "payment_id", "status"]);
      expect(body.status).toBe(overall);
      expect(sortedKeys(body.compliance)).toEqual(["checks", "overall"]);
      expect(body.compliance.overall).toBe(overall);
      expect(body.compliance.checks).toHaveLength(7);
      for (const check of body.compliance.checks) {
        expect(sortedKeys(check)).toEqual(["checkType", "status"]);
        expect(typeof check.status).toBe("string");
      }
    }
  });

  it("leaves the OPERATOR response unprojected", async () => {
    const res = await execute(await quotedPayment(amount), API_KEYS.operator);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.compliance.overall).toBe(overall);
    for (const check of body.compliance.checks) {
      expect(check.result).toEqual(
        expect.objectContaining({
          provider: expect.any(String),
          score: expect.any(Number),
          reason_codes: expect.any(Array),
          timestamp: expect.any(String),
        })
      );
    }
  });
});
