import type Stripe from "stripe";
import { verifySeries, type Invoicing } from "../config.js";
import { stripeId } from "./amounts.js";
import type { StripeInvoicing } from "./index.js";

export function verifyStripeProvider(config: Invoicing) {
  if (config.provider !== "stripe") throw new Error("Invalid Stripe invoice provider");
}

interface Scan {
  stream: "invoices" | "refunds" | "credits";
  since: number;
  through: number;
  until_at: number | null;
  cursor: string | null;
}

export type FiscalCandidate = {
  id: string;
  customer: string | null;
  type: Stripe.Event.Type;
  charge?: string | null;
  payment_intent?: string | null;
};

async function readPage(stripe: Stripe, scan: Scan, through: number) {
  const params = {
    created: { gte: Math.max(scan.since, scan.through - 72 * 3600), lte: through },
    starting_after: scan.cursor ?? undefined, limit: 100,
  };
  const page = await (scan.stream === "invoices" ? stripe.invoices.list(params)
    : scan.stream === "credits" ? stripe.creditNotes.list(params) : stripe.refunds.list(params));
  const candidates: FiscalCandidate[] = [];
  for (const item of page.data) {
    const customer = stripeId(item.customer);
    if (item.object === "invoice") {
      if (!item.parent?.subscription_details?.subscription || !item.total) continue;
      if (item.status === "paid" || (item.status === "open" && item.billing_reason === "subscription_cycle"))
        candidates.push({ customer, id: item.id, type: item.status === "paid" ? "invoice.paid" : "invoice.finalized" });
    } else if (item.object === "refund" && item.status === "succeeded") {
      candidates.push({ customer, id: item.id, type: "refund.updated",
        charge: stripeId(item.charge), payment_intent: stripeId(item.payment_intent) });
    } else if (item.object === "credit_note" && item.status === "issued") {
      candidates.push({ customer, id: item.id, type: "credit_note.created" });
    }
  }
  const cursor = page.has_more ? page.data.at(-1)?.id : null;
  if (cursor === undefined || (cursor && cursor === scan.cursor)) throw new Error("Invalid fiscal scan cursor");
  return { candidates, cursor };
}

export async function reconcileFiscalPage(
  config: StripeInvoicing,
  client: () => Stripe,
  enqueue: (stripe: Stripe, missing: FiscalCandidate[]) => Promise<void>,
) {
  verifyStripeProvider(config);
  const now = Math.floor(Date.now() / 1000);
  const due = await config.db.prepare(
    "SELECT * FROM stripe_fiscal_scans WHERE due<=? AND since<=? ORDER BY due,stream LIMIT 1",
  ).bind(now, now - 300).first<Scan>();
  if (!due) return;
  await verifySeries(config, true);
  const through = due.until_at ?? now - 300;
  const stripe = client();
  const { candidates, cursor } = await readPage(stripe, due, through);
  const mysql = config.db.dialect === "mysql";
  if (candidates.length) {
    const ids = mysql
      ? "SELECT ordinal-1 AS idx,value FROM JSON_TABLE(?, '$[*]' COLUMNS(ordinal FOR ORDINALITY, value VARCHAR(512) PATH '$')) ids"
      : "SELECT key AS idx,value FROM json_each(?)";
    const pending = await config.db.prepare(
      `SELECT idx FROM (${ids}) candidates
        WHERE NOT EXISTS(SELECT 1 FROM fiscal_documents d JOIN fiscal_delivery f ON d.number=f.number
          WHERE d.provider=? AND d.source=candidates.value AND (d.original_number IS NOT NULL OR
            EXISTS(SELECT 1 FROM fiscal_settlements s WHERE s.number=d.number)))
        ORDER BY idx DESC`,
    ).bind(JSON.stringify(candidates.map((item) => item.id)), config.provider).all<{ idx: number }>();
    if (pending.results.length) await enqueue(stripe, pending.results.map(({ idx }) => candidates[idx]));
  }
  await config.db.prepare(
    `UPDATE stripe_fiscal_scans SET due=?,\`cursor\`=?,through=?,until_at=?
     WHERE stream=? AND through=? AND \`cursor\` ${mysql ? "<=>" : "IS"} ?`,
  ).bind(cursor ? now : now + 3600, cursor, cursor ? due.through : through, cursor ? through : null,
    due.stream, due.through, due.cursor).run();
}
