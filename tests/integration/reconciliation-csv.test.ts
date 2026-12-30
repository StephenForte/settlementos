// Exercise the real payment creation and reconciliation handlers with fixture
// identities. Do not delete the created payments: their audit events hash the
// payment id, and deleting the rows would break the shared suite's audit chain.
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { POST as paymentsPOST } from "@/app/api/payments/route";
import { GET as reconciliationGET } from "@/app/api/reconciliation/route";
import { API_KEY_HEADER } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { API_KEYS } from "../fixture";

const HEADER = [
  "payment_id", "reference_id", "created_at", "status", "sender", "recipient",
  "corridor", "source_amount", "source_asset", "fx_rate", "destination_amount",
  "destination_currency", "platform_fee", "source_network", "destination_network",
  "escrow_tx_hash", "settlement_tx_hash", "destination_payout_tx_hash", "ledger_credit_amount",
];

/** Parse RFC 4180 fields, also accepting the export's existing LF row endings.
 * Quoted commas, doubled quotes and embedded CR/LF are data, not separators. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "start" | "unquoted" | "quoted" | "after_quote" = "start";
  const endField = () => {
    row.push(field);
    field = "";
    state = "start";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (state === "quoted") {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          state = "after_quote";
        }
      } else {
        field += char;
      }
    } else if (char === ",") {
      endField();
    } else if (char === "\n" || (char === "\r" && text[i + 1] === "\n")) {
      if (char === "\r") i++;
      endRow();
    } else if (state === "start" && char === '"') {
      state = "quoted";
    } else if (state === "after_quote" || char === '"' || char === "\r") {
      throw new Error("Malformed CSV field");
    } else {
      field += char;
      state = "unquoted";
    }
  }
  if (state === "quoted") throw new Error("Unterminated CSV field");
  if (row.length || state !== "start" || field.length) endRow();
  return rows;
}

async function createPayment(reference: string) {
  const res = await paymentsPOST(new NextRequest("http://test.local/api/payments", {
    method: "POST",
    headers: { "content-type": "application/json", [API_KEY_HEADER]: API_KEYS.entities.ent_acme_us },
    body: JSON.stringify({
      sender_id: "ent_acme_us",
      recipient_id: "ent_tokyo_supplier",
      amount: "1000.00",
      source_currency: "USD",
      destination_currency: "JPY",
      reference_id: reference,
    }),
    ...({ duplex: "half" } as object),
  }));
  expect(res.status).toBe(201);
  const { payment_id: id } = await res.json();
  const payment = await prisma.payment.findUniqueOrThrow({ where: { id } });
  expect(payment.referenceId).toBe(reference); // neutralise only on export, not at rest
  return payment;
}

async function exportAt(createdAt: Date) {
  const url = new URL("http://test.local/api/reconciliation");
  url.searchParams.set("from", createdAt.toISOString());
  url.searchParams.set("to", new Date(createdAt.getTime() + 1).toISOString());
  const res = await reconciliationGET(new NextRequest(url, {
    headers: { [API_KEY_HEADER]: API_KEYS.operator },
  }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/csv");
  expect(res.headers.get("content-disposition")).toBe('attachment; filename="settlementos-reconciliation.csv"');
  return res.text();
}

describe("reconciliation CSV cells", () => {
  it("neutralises cell prefixes without corrupting the CSV structure or stored reference", async () => {
    const reference = '=HYPERLINK("http://x","y")';
    const payment = await createPayment(reference);
    // Exercise a second column so a reference-only fix cannot pass this test.
    // The suite shares seeded entities; restore its original name even on failure.
    const recipient = await prisma.entity.findUniqueOrThrow({ where: { id: payment.recipientId } });
    const recipientName = '@Recipient, "Example"';
    await prisma.entity.update({ where: { id: recipient.id }, data: { name: recipientName } });
    try {
      const rows = parseCsv(await exportAt(payment.createdAt));
      expect(rows[0]).toEqual(HEADER);
      expect(rows.every((row) => row.length === HEADER.length)).toBe(true);
      const cells = rows.find((row) => row[0] === payment.id);
      expect(cells).toBeDefined();
      expect(cells?.[HEADER.indexOf("reference_id")]).toBe(`'${reference}`);
      expect(cells?.[HEADER.indexOf("recipient")]).toBe(`'${recipientName}`);
      expect(rows.flat().filter((cell) => /^[=+\-@\t\r]/.test(cell))).toEqual([]);
    } finally {
      await prisma.entity.update({ where: { id: recipient.id }, data: { name: recipient.name } });
    }
  });

  it("keeps the header and a formula-free payment row byte-identical", async () => {
    const payment = await createPayment('INV-SEC-3, "ordinary"');
    const csv = await exportAt(payment.createdAt);
    const expectedRow = [
      payment.id, '"INV-SEC-3, ""ordinary"""', payment.createdAt.toISOString(),
      "DRAFT", "ACME US Inc", "Tokyo Trading KK", "USD-JPY", "1000.00", "mockUSDC",
      "", "", "JPY", "", "base-local", "base-local", "", "", "", "",
    ].join(",");
    const lines = csv.split("\n");
    expect(lines[0]).toBe(HEADER.join(","));
    expect(lines.find((line) => line.startsWith(`${payment.id},`))).toBe(expectedRow);
    expect(csv.endsWith("\n")).toBe(false);
  });
});
