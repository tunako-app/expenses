import { Inject, Injectable } from '@nestjs/common';
import { urnToUrl } from '@tunako/contracts';
import { Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Access } from './access';
import { Audit } from './audit';
import { Connector, InvoicerrError } from './connector';
import { Expenses } from './expenses';
import { Urns } from './urns';
import { cents, conflict, fail, forbidden, n } from './util';

/**
 * Rebilling (EXP-24): a rebillable expense with a customer becomes a line of a DRAFT invoice in Invoicerr, with
 * the receipt's Drive link. Expenses keeps Invoicerr's reference of the draft on the expense, which protects it
 * from being added twice. The invoice is never sent from here.
 */
@Injectable()
export class Rebill {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: Audit,
    private readonly connector: Connector,
    private readonly expenses: Expenses,
    private readonly urns: Urns,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async customers(q: string) {
    try {
      return await this.connector.customers(q);
    } catch (err) {
      if (err instanceof InvoicerrError) return fail(502, 'invoicerr-error', { upstreamStatus: err.status });
      throw err;
    }
  }

  async rebill(userId: string, id: string) {
    await this.access.requireAccountant(userId);
    const e = await this.expenses.joined(id);
    if (!e) return forbidden();
    if (!e.rebillable || !e.rebill_customer_ref) conflict('not rebillable');
    if (!['approved', 'reimbursed', 'closed'].includes(e.report_state ?? '')) conflict('not approved');
    if (e.rebill_invoice_ref) conflict('already billed');
    if (!(await this.connector.isSet())) return fail(422, 'no-connector');
    const receipt = (
      await this.db.query<{ file_urn: string }>(
        'SELECT file_urn FROM receipts WHERE expense_id = $1 ORDER BY page LIMIT 1',
        [id],
      )
    ).rows[0];
    try {
      const done = await this.connector.addLine(e.rebill_customer_ref as string, {
        description: `${e.merchant}, ${e.date}`,
        amountExclTax: cents(n(e.amount_base) - n(e.tax_amount_base)),
        vatRatePercent: n(e.tax_rate),
        currency:
          (await this.db.query<{ data: { baseCurrency: string } }>('SELECT data FROM settings WHERE id = 1'))
            .rows[0].data.baseCurrency ?? 'EUR',
        date: e.date,
        receiptUrl: receipt ? urnToUrl(receipt.file_urn, this.cfg.appUrls.drive) : null,
      });
      await this.db.tx(async (tx) => {
        await tx.query(
          'UPDATE expenses SET rebill_invoice_ref = $2, rebill_invoice_url = $3, rebill_billed_at = now(), updated_at = now() WHERE id = $1',
          [id, done.invoiceRef, done.invoiceUrl],
        );
        await this.audit.log(tx, 'expense.rebilled', userId, this.urns.expense(id), {
          invoiceRef: done.invoiceRef,
        });
      });
    } catch (err) {
      if (err instanceof InvoicerrError)
        return err.status === 404 || err.status === 400
          ? fail(422, 'unknown-customer', { upstreamStatus: err.status })
          : fail(502, 'invoicerr-error', { upstreamStatus: err.status });
      throw err;
    }
    return this.expenses.get(userId, id);
  }
}
