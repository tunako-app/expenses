import { Injectable, Logger } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Clock } from '../clock';
import type { ReceiptRow } from '../expenses';
import { Urns } from '../urns';
import { isUnreadable, type Reading, readReceipt } from './rules';

type Stored = ReceiptRow['reading'];

export function toStored(r: Reading, engine: 'local' | 'ai' = 'local'): Stored {
  if (isUnreadable(r)) return { status: 'unreadable', engine, readAt: new Date().toISOString() };
  const fields: Record<string, unknown> = {};
  for (const k of ['date', 'merchant', 'amount', 'currency', 'vatAmount', 'vatRatePercent'] as const)
    if (r[k] !== undefined) fields[k] = r[k];
  return { status: 'read', engine, fields, readAt: new Date().toISOString() };
}

/**
 * The receipt reader. The text comes from Drive's OCR (`app.tunako.drive.file.text.extracted`, one OCR engine
 * for the suite) or from a PDF's own text layer, read here; the rules in `rules.ts` find the fields. Nothing is
 * sent anywhere. A receipt with nothing readable is `unreadable`: the employee is told "Reprendre la photo".
 */
@Injectable()
export class Reader {
  private readonly log = new Logger('Reader');

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly urns: Urns,
    private readonly clock: Clock,
  ) {}

  /** The text layer of a PDF, empty when it has none (a scan): then Drive's OCR may still deliver text. */
  async pdfText(bytes: Buffer): Promise<string> {
    try {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const { text } = await extractText(pdf, { mergePages: true });
      return text.trim();
    } catch (err) {
      this.log.warn(`PDF text layer not readable: ${(err as Error).message}`);
      return '';
    }
  }

  /** Reads `text` for a receipt and stores the result. Returns the new reading. */
  async apply(receiptId: string, text: string): Promise<Stored> {
    const reading = toStored(readReceipt(text, this.clock.today()));
    await this.db.tx(async (tx) => {
      const { rows } = await tx.query<ReceiptRow>(
        'UPDATE receipts SET reading = $2 WHERE id = $1 RETURNING *',
        [receiptId, JSON.stringify(reading)],
      );
      if (rows[0]) await this.announceUnreadable(tx, rows[0]);
    });
    return reading;
  }

  /**
   * "Reprendre la photo": told once per receipt, and only when the receipt belongs to an expense (the event's
   * subject is the expense). A receipt not yet attached is announced when it gets attached (see `Expenses`).
   */
  async announceUnreadable(tx: import('pg').PoolClient, r: ReceiptRow): Promise<void> {
    if (r.reading.status !== 'unreadable' || !r.expense_id) return;
    const expenseUrn = this.urns.expense(r.expense_id);
    await this.outbox.add(tx, 'app.tunako.expenses.receipt.requested', expenseUrn, {
      expenseUrn,
      employeeId: r.owner_id,
      reason: 'unreadable',
      note: null,
      receiptFileUrn: r.file_urn,
      refs: [{ urn: r.file_urn, rel: 'attachment' }],
    });
  }
}
