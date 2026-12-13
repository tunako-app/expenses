import { ConflictException, Injectable } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access } from './access';
import { Audit } from './audit';
import { Categories, type CategoryRow } from './categories';
import { Drive } from './clients/drive';
import { Clock } from './clock';
import { Connector } from './connector';
import { Fx } from './fx';
import { type Cap, capExcess, normMerchant, taxIn } from './money';
import { type ProfileRow, Profiles } from './profiles';
import { Reader } from './reader/reader.service';
import { Settings } from './settings';
import { Urns } from './urns';
import {
  asBody,
  type Body,
  bad,
  bool,
  cents,
  conflict,
  cursorOf,
  fail,
  forbidden,
  has,
  isDay,
  isPeriod,
  n,
  newId,
  num,
  offsetOf,
  oneOf,
  periodOf,
  type Queryable,
  str,
} from './util';

export interface ExpenseRow {
  id: string;
  owner_id: string;
  owner_name: string;
  report_id: string | null;
  date: string;
  merchant: string;
  merchant_norm: string;
  description: string | null;
  category_id: string;
  category_name: string;
  account_code: string;
  amount: string;
  currency: string;
  amount_base: string;
  fx: {
    rate: number;
    rateDate: string;
    source: 'manual' | 'ecb';
    originalAmount: number;
    originalCurrency: string;
  } | null;
  tax_rate: string;
  tax_amount: string;
  tax_amount_base: string;
  tax_recoverable: boolean;
  payment_means: 'employee_advance' | 'company_paid';
  units: number | null;
  comment: string | null;
  cap_reason: string | null;
  cap_amount: string | null;
  cap_unit: Cap['unit'] | null;
  dup_ack: boolean;
  read_fields: string[];
  account_urn: string | null;
  rebillable: boolean;
  rebill_customer_ref: string | null;
  rebill_customer_name: string | null;
  rebill_invoice_ref: string | null;
  rebill_invoice_url: string | null;
  rebill_billed_at: Date | null;
  check_status: 'pending' | 'ok' | 'to_review' | 'returned';
  check_note: string | null;
  check_by: string | null;
  check_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ReceiptRow {
  id: string;
  owner_id: string;
  expense_id: string | null;
  file_id: string;
  file_urn: string;
  name: string;
  mime_type: string;
  size: number;
  page: number;
  reading: { status: string; engine?: string; fields?: Record<string, unknown>; readAt?: string | null };
  drive_folder_urn: string | null;
  created_at: Date;
}

export interface Warning {
  kind: 'duplicate' | 'cap' | 'no-receipt' | 'receipt-unreadable';
  message: string;
  duplicateOf?: string | null;
  cap?: {
    limit: number;
    unit: Cap['unit'];
    excess: number;
    reasonRequired: boolean;
    reason: string | null;
  } | null;
}

const UNIT_WORDS: Record<Cap['unit'], string> = {
  expense: 'par dépense',
  night: 'par nuit',
  guest: 'par convive',
  day: 'par jour',
};
const REPORT_EDITABLE = ['draft', 'changes_requested'];
const EXPENSE_COLS = 'e.*, r.state AS report_state, r.title AS report_title, r.period AS report_period';

type JoinedExpense = ExpenseRow & {
  report_state: string | null;
  report_title: string | null;
  report_period: string | null;
};

export function receiptView(r: ReceiptRow) {
  return {
    id: r.id,
    fileUrn: r.file_urn,
    name: r.name,
    mimeType: r.mime_type,
    size: r.size,
    page: r.page,
    expenseId: r.expense_id,
    reading: r.reading,
    ...(r.drive_folder_urn ? { driveFolderUrn: r.drive_folder_urn } : {}),
    createdAt: r.created_at.toISOString(),
  };
}

/**
 * Expenses: one spending with its receipts. Warnings (duplicate, cap, no receipt) never block a save; a duplicate
 * needs `ackDuplicate`. The conversion to the base currency is made once, at the rate of the day of the expense,
 * and kept on the expense (`fx`): it is never recomputed unless the amount, the currency or the date change.
 */
@Injectable()
export class Expenses {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly audit: Audit,
    private readonly categories: Categories,
    private readonly profiles: Profiles,
    private readonly settings: Settings,
    private readonly fx: Fx,
    private readonly drive: Drive,
    private readonly urns: Urns,
    private readonly clock: Clock,
    private readonly connector: Connector,
    private readonly reader: Reader,
  ) {}

  // ---- reading ----

  async receiptsOf(ids: string[], q: Queryable = this.db): Promise<Map<string, ReceiptRow[]>> {
    const out = new Map<string, ReceiptRow[]>();
    if (!ids.length) return out;
    const { rows } = await q.query<ReceiptRow>(
      'SELECT * FROM receipts WHERE expense_id = ANY($1) ORDER BY page, created_at',
      [ids],
    );
    for (const r of rows) out.set(r.expense_id as string, [...(out.get(r.expense_id as string) ?? []), r]);
    return out;
  }

  /** Warnings for a batch of rows: one query for the duplicates, the rest from what is on the rows. */
  async warningsFor(
    rows: ExpenseRow[],
    receipts: Map<string, ReceiptRow[]>,
  ): Promise<Map<string, Warning[]>> {
    const s = await this.settings.get();
    const dups = rows.length
      ? (
          await this.db.query<{
            id: string;
            owner_id: string;
            date: string;
            amount: string;
            merchant_norm: string;
          }>(
            'SELECT id, owner_id, date, amount, merchant_norm FROM expenses WHERE owner_id = ANY($1) AND date = ANY($2)',
            [[...new Set(rows.map((r) => r.owner_id))], [...new Set(rows.map((r) => r.date))]],
          )
        ).rows
      : [];
    const out = new Map<string, Warning[]>();
    for (const e of rows) {
      const w: Warning[] = [];
      const twin = dups.find(
        (d) =>
          d.id !== e.id &&
          d.owner_id === e.owner_id &&
          d.date === e.date &&
          n(d.amount) === n(e.amount) &&
          d.merchant_norm === e.merchant_norm,
      );
      if (twin && !e.dup_ack)
        w.push({
          kind: 'duplicate',
          message: 'Cette dépense existe peut-être déjà : même montant, même date, même fournisseur.',
          duplicateOf: twin.id,
        });
      const cap = e.cap_amount !== null && e.cap_unit ? { amount: n(e.cap_amount), unit: e.cap_unit } : null;
      const excess = capExcess(cap, n(e.amount_base), e.units);
      if (cap && excess > 0)
        w.push({
          kind: 'cap',
          message: `Plafond dépassé de ${excess.toFixed(2).replace('.', ',')} € (${cap.amount.toFixed(2).replace('.', ',')} € ${UNIT_WORDS[cap.unit]}).`,
          cap: {
            limit: cap.amount,
            unit: cap.unit,
            excess,
            reasonRequired: s.policy.capReasonRequired,
            reason: e.cap_reason,
          },
        });
      const rs = receipts.get(e.id) ?? [];
      if (rs.length === 0) w.push({ kind: 'no-receipt', message: 'Aucun justificatif.' });
      if (rs.some((r) => r.reading.status === 'unreadable'))
        w.push({ kind: 'receipt-unreadable', message: 'Le justificatif est illisible : reprenez la photo.' });
      out.set(e.id, w);
    }
    return out;
  }

  async views(rows: JoinedExpense[]) {
    const receipts = await this.receiptsOf(rows.map((r) => r.id));
    const warnings = await this.warningsFor(rows, receipts);
    const closed = new Set(
      (await this.db.query<{ period: string }>('SELECT period FROM periods')).rows.map((p) => p.period),
    );
    return rows.map((e) => this.view(e, receipts.get(e.id) ?? [], warnings.get(e.id) ?? [], closed));
  }

  private view(e: JoinedExpense, receipts: ReceiptRow[], warnings: Warning[], closed: Set<string>) {
    return {
      id: e.id,
      urn: this.urns.expense(e.id),
      ownerId: e.owner_id,
      ownerName: e.owner_name,
      date: e.date,
      merchant: e.merchant,
      description: e.description,
      categoryId: e.category_id,
      categoryName: e.category_name,
      accountCode: e.account_code,
      amount: { amount: n(e.amount), currency: e.currency },
      amountBase: n(e.amount_base),
      fx: e.fx,
      tax: { ratePercent: n(e.tax_rate), amount: n(e.tax_amount), recoverable: e.tax_recoverable },
      amountExclTaxBase: cents(n(e.amount_base) - n(e.tax_amount_base)),
      paymentMeans: e.payment_means,
      units: e.units,
      comment: e.comment,
      state: e.report_state ?? 'unattached',
      reportId: e.report_id,
      reportUrn: e.report_id ? this.urns.report(e.report_id) : null,
      reportTitle: e.report_title,
      receipts: receipts.map(receiptView),
      readFields: e.read_fields,
      warnings,
      capReason: e.cap_reason,
      rebill: {
        rebillable: e.rebillable,
        customer: e.rebill_customer_name
          ? { ref: e.rebill_customer_ref, name: e.rebill_customer_name }
          : null,
        status: e.rebill_invoice_ref ? 'billed' : e.rebillable ? 'pending' : 'none',
        invoiceRef: e.rebill_invoice_ref,
        invoiceUrl: e.rebill_invoice_url,
        billedAt: e.rebill_billed_at?.toISOString() ?? null,
      },
      receiptCheck: {
        status: e.check_status,
        note: e.check_note,
        by: e.check_by,
        at: e.check_at?.toISOString() ?? null,
      },
      locked: (e.report_period ? closed.has(e.report_period) : false) || e.report_state === 'closed',
      createdAt: e.created_at.toISOString(),
      updatedAt: e.updated_at.toISOString(),
    };
  }

  async joined(id: string, q: Queryable = this.db): Promise<JoinedExpense | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    return (
      (
        await q.query<JoinedExpense>(
          `SELECT ${EXPENSE_COLS} FROM expenses e LEFT JOIN reports r ON r.id = e.report_id WHERE e.id = $1`,
          [id],
        )
      ).rows[0] ?? null
    );
  }

  async get(userId: string, id: string) {
    const e = await this.joined(id);
    // Same answer whether or not it exists: nothing is learnt from a 403.
    if (!e || !(await this.access.viewExpense(userId, id))) return forbidden();
    return (await this.views([e]))[0];
  }

  async list(
    userId: string,
    o: {
      scope?: string;
      state?: string;
      reportId?: string;
      period?: string;
      ownerId?: string;
      categoryId?: string;
      rebill?: string;
      q?: string;
      limit?: number;
      cursor?: string;
    },
  ) {
    const scope = o.scope ?? 'mine';
    const where: string[] = [];
    const vals: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      vals.push(v);
      where.push(sql.replace('?', `$${vals.length}`));
    };
    if (scope === 'mine') add('e.owner_id = ?', userId);
    else if (scope === 'team') {
      if (!(await this.profiles.isApprover(userId))) forbidden('nobody reports to you');
      add('r.approver_id = ?', userId);
    } else if (scope === 'accounting') {
      await this.access.requireAccountantOrFinance(userId);
      if (o.ownerId) add('e.owner_id = ?', o.ownerId);
    } else bad('scope is mine, team or accounting');
    if (o.state === 'unattached') where.push('e.report_id IS NULL');
    else if (o.state === 'unreadable')
      where.push(
        "EXISTS (SELECT 1 FROM receipts x WHERE x.expense_id = e.id AND x.reading->>'status' = 'unreadable')",
      );
    else if (o.state) add('r.state = ?', o.state);
    if (o.reportId) add('e.report_id = ?', o.reportId);
    if (o.period) {
      if (!isPeriod(o.period)) bad('period is YYYY-MM');
      add("coalesce(r.period, to_char(e.date, 'YYYY-MM')) = ?", o.period);
    }
    if (o.categoryId) add('e.category_id = ?', o.categoryId);
    if (o.rebill === 'pending')
      where.push(
        "e.rebillable AND e.rebill_invoice_ref IS NULL AND r.state IN ('approved','reimbursed','closed')",
      );
    if (o.rebill === 'billed') where.push('e.rebill_invoice_ref IS NOT NULL');
    if (o.q) {
      add(
        "(lower(e.merchant) LIKE ? OR lower(e.category_name) LIKE ? OR replace(e.amount::text, '.', ',') LIKE ? OR e.amount::text LIKE ?)",
        `%${o.q.toLowerCase()}%`,
      );
      // the same pattern is used four times: re-use the first placeholder
      where[where.length - 1] = where[where.length - 1].replace(/\?/g, `$${vals.length}`);
    }
    const limit = Math.min(200, Math.max(1, o.limit ?? 50));
    const offset = offsetOf(o.cursor);
    const base = `FROM expenses e LEFT JOIN reports r ON r.id = e.report_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const { rows } = await this.db.query<JoinedExpense>(
      `SELECT ${EXPENSE_COLS} ${base} ORDER BY e.date DESC, e.created_at DESC, e.id LIMIT ${limit + 1} OFFSET ${offset}`,
      vals,
    );
    const page = rows.slice(0, limit);
    return {
      items: await this.views(page),
      totals: await this.totals(scope === 'mine' ? userId : null, base, vals),
      nextCursor: rows.length > limit ? cursorOf(offset + limit) : null,
    };
  }

  /** The tiles of Mes dépenses. For `mine` they cover all the caller's expenses, whatever the filters. */
  private async totals(ownerId: string | null, base: string, vals: unknown[]) {
    const s = await this.settings.get();
    const from = ownerId
      ? 'FROM expenses e LEFT JOIN reports r ON r.id = e.report_id WHERE e.owner_id = $1'
      : base;
    const { rows } = await this.db.query<{
      to_reimburse: string;
      awaiting: string;
      not_submitted: string;
      not_submitted_count: number;
      unattached: number;
      next_on: string | null;
    }>(
      `SELECT
         coalesce(sum(e.amount_base) FILTER (WHERE r.state = 'approved' AND e.payment_means = 'employee_advance'), 0) AS to_reimburse,
         coalesce(sum(e.amount_base) FILTER (WHERE r.state = 'submitted'), 0) AS awaiting,
         coalesce(sum(e.amount_base) FILTER (WHERE r.id IS NULL OR r.state IN ('draft','changes_requested')), 0) AS not_submitted,
         count(*) FILTER (WHERE r.id IS NULL OR r.state IN ('draft','changes_requested'))::int AS not_submitted_count,
         count(*) FILTER (WHERE r.id IS NULL)::int AS unattached,
         min(r.planned_reimbursement_on) FILTER (WHERE r.state = 'approved') AS next_on
       ${from}`,
      ownerId ? [ownerId] : vals,
    );
    const t = rows[0];
    return {
      toReimburse: n(t.to_reimburse),
      awaitingApproval: n(t.awaiting),
      notYetSubmitted: n(t.not_submitted),
      notYetSubmittedCount: t.not_submitted_count,
      unattachedCount: t.unattached,
      nextReimbursementOn: t.next_on,
      currency: s.baseCurrency,
    };
  }

  // ---- the pieces of a save ----

  /** Amount, conversion and VAT of an input, shared by create and patch. Throws 400/404 as the contract says. */
  private async money(b: { date: string; amount: number; currency: string; tax?: Body }, cat: CategoryRow) {
    const s = await this.settings.get();
    if (!(b.amount >= 0)) bad('amount must not be negative');
    let fx: ExpenseRow['fx'] = null;
    let rate = 1;
    if (b.currency !== s.baseCurrency) {
      const r = await this.fx.rateOn(b.currency, b.date);
      if (!r) fail(404, 'no-rate', { currency: b.currency });
      rate = r.rate;
      fx = {
        rate,
        rateDate: r.rateDate ?? r.date,
        source: r.source,
        originalAmount: b.amount,
        originalCurrency: b.currency,
      };
    }
    const foreign = fx !== null;
    const t = b.tax;
    const ratePercent = t ? (num(t, 'ratePercent', true) as number) : foreign ? 0 : n(cat.vat_rate_percent);
    const taxAmount = t ? (num(t, 'amount', true) as number) : foreign ? 0 : taxIn(b.amount, ratePercent);
    const recoverable = t ? (bool(t, 'recoverable') ?? false) : foreign ? false : cat.vat_recoverable;
    if (ratePercent < 0 || ratePercent > 100 || taxAmount < 0) bad('invalid VAT');
    if (taxAmount > b.amount) bad('the VAT amount is over the total');
    return {
      amountBase: cents(b.amount * rate),
      fx,
      taxRate: ratePercent,
      taxAmount,
      taxAmountBase: cents(taxAmount * rate),
      recoverable,
    };
  }

  /** Which fields still hold what the reader found: the ones the employee has not changed. */
  private readFieldsOf(
    receipts: ReceiptRow[],
    v: { date: string; merchant: string; amount: number; currency: string; vatAmount: number },
  ): string[] {
    const out = new Set<string>();
    for (const r of receipts) {
      const f = r.reading.fields as Record<string, unknown> | undefined;
      if (!f || r.reading.status !== 'read') continue;
      if (f.date === v.date) out.add('date');
      if (typeof f.merchant === 'string' && normMerchant(f.merchant) === normMerchant(v.merchant))
        out.add('merchant');
      if (f.amount === v.amount) out.add('amount');
      if (f.currency === v.currency) out.add('currency');
      if (f.vatAmount === v.vatAmount) out.add('vat');
    }
    return [...out];
  }

  private async duplicateOf(
    owner: string,
    v: { date: string; amount: number; merchant: string },
    exceptId?: string,
  ): Promise<string | null> {
    const { rows } = await this.db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE owner_id = $1 AND date = $2 AND amount = $3 AND merchant_norm = $4 AND ($5::uuid IS NULL OR id <> $5) LIMIT 1',
      [owner, v.date, v.amount, normMerchant(v.merchant), exceptId ?? null],
    );
    return rows[0]?.id ?? null;
  }

  private async ownReceipts(userId: string, ids: string[], expenseId?: string, q: Queryable = this.db) {
    if (!ids.length) return [];
    const { rows } = await q.query<ReceiptRow>('SELECT * FROM receipts WHERE id = ANY($1)', [ids]);
    if (rows.length !== new Set(ids).size) bad('unknown receipt');
    for (const r of rows) {
      if (r.owner_id !== userId) forbidden('a receipt is not yours');
      if (r.expense_id && r.expense_id !== expenseId) bad('a receipt is already attached to another expense');
    }
    return rows;
  }

  private parseInput(raw: unknown) {
    const b = asBody(raw);
    const date = b.date;
    if (!isDay(date)) bad('date must be a day (YYYY-MM-DD)');
    if (date > this.clock.today()) bad('date is in the future');
    const amount = asBody(b.amount);
    return {
      b,
      date,
      merchant: str(b, 'merchant', true) as string,
      categoryId: str(b, 'categoryId', true) as string,
      amount: num(amount, 'amount', true) as number,
      currency: (str(amount, 'currency', true) as string).toUpperCase(),
      paymentMeans: oneOf(
        b,
        'paymentMeans',
        ['employee_advance', 'company_paid'],
        true,
      ) as ExpenseRow['payment_means'],
    };
  }

  // ---- create ----

  async create(userId: string, raw: unknown) {
    const p = await this.profiles.require(userId);
    if (this.profiles.hasLeft(p)) conflict('employee-left');
    const i = this.parseInput(raw);
    const cat = await this.categories.row(i.categoryId);
    if (!cat?.active) bad('unknown category');
    const units = has(i.b, 'units') && i.b.units !== null ? (num(i.b, 'units') as number) : null;
    const m = await this.money(
      { date: i.date, amount: i.amount, currency: i.currency, tax: i.b.tax ? asBody(i.b.tax) : undefined },
      cat,
    );
    const receiptIds = Array.isArray(i.b.receiptIds) ? (i.b.receiptIds as string[]) : [];
    const receipts = await this.ownReceipts(userId, receiptIds);
    const ack = bool(i.b, 'ackDuplicate') ?? false;
    const dup = await this.duplicateOf(userId, i);
    if (dup && !ack) {
      throw new ConflictException({
        statusCode: 409,
        code: 'duplicate',
        message: 'duplicate',
        duplicate: await this.get(userId, dup),
      });
    }
    const reportId = str(i.b, 'reportId');
    if (reportId) await this.requireEditableReport(userId, reportId);
    const rebill = i.b.rebill ? asBody(i.b.rebill) : null;
    const wantsRebill = rebill ? (bool(rebill, 'rebillable') ?? false) : false;
    if (wantsRebill && !(await this.connector.isSet()))
      bad('Invoicerr is not connected: the expense cannot be rebillable');
    const id = newId();
    const cap = await this.profiles.capFor(p, cat.id);
    await this.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO expenses (id, owner_id, owner_name, report_id, date, merchant, merchant_norm, description, category_id,
           category_name, account_code, amount, currency, amount_base, fx, tax_rate, tax_amount, tax_amount_base,
           tax_recoverable, payment_means, units, comment, cap_reason, cap_amount, cap_unit, dup_ack, read_fields,
           account_urn, rebillable, rebill_customer_ref, rebill_customer_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)`,
        [
          id,
          userId,
          p.name,
          reportId ?? null,
          i.date,
          i.merchant,
          normMerchant(i.merchant),
          str(i.b, 'description') ?? null,
          cat.id,
          cat.name,
          cat.account_code,
          i.amount,
          i.currency,
          m.amountBase,
          m.fx ? JSON.stringify(m.fx) : null,
          m.taxRate,
          m.taxAmount,
          m.taxAmountBase,
          m.recoverable,
          i.paymentMeans,
          units,
          str(i.b, 'comment') ?? null,
          str(i.b, 'capReason') ?? null,
          cap?.amount ?? null,
          cap?.unit ?? null,
          !!dup && ack,
          this.readFieldsOf(receipts, {
            date: i.date,
            merchant: i.merchant,
            amount: i.amount,
            currency: i.currency,
            vatAmount: m.taxAmount,
          }),
          str(i.b, 'accountUrn') ?? null,
          wantsRebill,
          rebill ? (str(rebill, 'customerRef') ?? null) : null,
          rebill ? (str(rebill, 'customerName') ?? null) : null,
        ],
      );
      if (receiptIds.length) {
        const { rows: attached } = await tx.query<ReceiptRow>(
          'UPDATE receipts SET expense_id = $1 WHERE id = ANY($2) RETURNING *',
          [id, receiptIds],
        );
        for (const r of attached) await this.reader.announceUnreadable(tx, r);
      }
    });
    await this.access.write(this.access.expenseTuples({ id, owner_id: userId, report_id: reportId ?? null }));
    return this.get(userId, id);
  }

  async requireEditableReport(userId: string, reportId: string, q: Queryable = this.db) {
    const r = (
      await q.query<{ owner_id: string; state: string; period: string }>(
        'SELECT owner_id, state, period FROM reports WHERE id = $1',
        [reportId],
      )
    ).rows[0];
    if (!r || r.owner_id !== userId) forbidden('the report is not yours');
    if (!REPORT_EDITABLE.includes(r.state)) conflict('the report is not editable');
    if ((await q.query('SELECT 1 FROM periods WHERE period = $1', [r.period])).rowCount)
      conflict('period-closed');
  }

  // ---- check (live warnings of the form) ----

  async check(userId: string, raw: unknown) {
    const p = await this.profiles.require(userId);
    const b = asBody(raw);
    const s = await this.settings.get();
    const date = isDay(b.date) ? b.date : null;
    const amountB = b.amount ? asBody(b.amount) : null;
    const amount = amountB ? num(amountB, 'amount') : undefined;
    const currency = amountB
      ? ((str(amountB, 'currency') ?? s.baseCurrency) as string).toUpperCase()
      : s.baseCurrency;
    const merchant = str(b, 'merchant');
    const cat = b.categoryId ? await this.categories.row(String(b.categoryId)) : null;
    const warnings: Warning[] = [];
    let duplicates: unknown[] = [];
    if (date && merchant && amount !== undefined) {
      const dup = await this.duplicateOf(userId, { date, merchant, amount }, str(b, 'expenseId'));
      if (dup) {
        warnings.push({
          kind: 'duplicate',
          message: 'Cette dépense existe peut-être déjà : même montant, même date, même fournisseur.',
          duplicateOf: dup,
        });
        duplicates = [await this.get(userId, dup)];
      }
    }
    let conversion: { rate: number; rateDate: string; amountBase: number } | null = null;
    if (date && amount !== undefined && currency !== s.baseCurrency) {
      const r = await this.fx.rateOn(currency, date);
      if (r)
        conversion = { rate: r.rate, rateDate: r.rateDate ?? r.date, amountBase: cents(amount * r.rate) };
    }
    if (cat && amount !== undefined) {
      const cap = await this.profiles.capFor(p, cat.id);
      const excess = capExcess(cap, conversion?.amountBase ?? amount, num(b, 'units') ?? null);
      if (cap && excess > 0)
        warnings.push({
          kind: 'cap',
          message: `Plafond dépassé de ${excess.toFixed(2).replace('.', ',')} € (${cap.amount.toFixed(2).replace('.', ',')} € ${UNIT_WORDS[cap.unit]}).`,
          cap: {
            limit: cap.amount,
            unit: cap.unit,
            excess,
            reasonRequired: s.policy.capReasonRequired,
            reason: null,
          },
        });
    }
    const ids = Array.isArray(b.receiptIds) ? (b.receiptIds as string[]) : [];
    const rec = ids.length ? (await this.ownReceipts(userId, ids))[0] : null;
    return {
      warnings,
      duplicates,
      suggestedTax: cat ? { ratePercent: n(cat.vat_rate_percent), recoverable: cat.vat_recoverable } : null,
      accountCode: cat?.account_code ?? null,
      conversion,
      ...(rec ? { reading: rec.reading } : {}),
    };
  }

  // ---- update ----

  async patch(userId: string, id: string, raw: unknown) {
    const e = await this.joined(id);
    if (!e || !(await this.access.viewExpense(userId, id))) return forbidden();
    const b = asBody(raw);
    const isOwner = e.owner_id === userId;
    const state = e.report_state;
    const closed = e.report_period
      ? ((await this.db.query('SELECT 1 FROM periods WHERE period = $1', [e.report_period])).rowCount ?? 0) >
        0
      : false;
    // The employee until it is submitted; the accountant until the period is closed (category, account, VAT only).
    const ownerMayEdit = isOwner && (state === null || REPORT_EDITABLE.includes(state));
    let accountantEdit = false;
    if (!ownerMayEdit && (closed || state === 'closed')) conflict('period-closed');
    if (!ownerMayEdit) {
      if (!(await this.access.isAccountant(userId))) {
        if (isOwner || (await this.access.viewExpense(userId, id))) {
          if (state === 'submitted' || state === 'refused') conflict('the report is submitted');
        }
        return forbidden('neither the employee at the right moment nor an accountant');
      }
      if (closed || state === 'closed') conflict('period-closed');
      if (!['approved', 'reimbursed'].includes(state ?? '')) conflict('the report is not approved');
      accountantEdit = true;
    }
    if (ownerMayEdit && closed) conflict('period-closed');
    const allowedByAccountant = ['categoryId', 'tax', 'accountCode'];
    if (accountantEdit && Object.keys(b).some((k) => !allowedByAccountant.includes(k)))
      bad('an accountant changes the category, account and VAT only');

    const cat = b.categoryId
      ? await this.categories.row(String(b.categoryId))
      : await this.categories.row(e.category_id);
    if (!cat) bad('unknown category');
    const catChanged = cat.id !== e.category_id;
    const date = b.date !== undefined ? b.date : e.date;
    if (!isDay(date)) bad('date must be a day');
    if (date > this.clock.today()) bad('date is in the future');
    const amountIn = b.amount ? asBody(b.amount) : null;
    const amount = amountIn ? (num(amountIn, 'amount', true) as number) : n(e.amount);
    const currency = amountIn ? (str(amountIn, 'currency', true) as string).toUpperCase() : e.currency;
    const merchant = b.merchant !== undefined ? (str(b, 'merchant', true) as string) : e.merchant;

    // The rate stays unless the amount, the currency or the day changed: then it is the new day's.
    const recompute = !!amountIn || b.date !== undefined;
    const keepTax = !b.tax && !recompute && !catChanged;
    const mon =
      recompute || b.tax || catChanged
        ? await this.money(
            {
              date,
              amount,
              currency,
              tax: b.tax
                ? asBody(b.tax)
                : keepTax
                  ? { ratePercent: n(e.tax_rate), amount: n(e.tax_amount), recoverable: e.tax_recoverable }
                  : undefined,
            },
            cat,
          )
        : {
            amountBase: n(e.amount_base),
            fx: e.fx,
            taxRate: n(e.tax_rate),
            taxAmount: n(e.tax_amount),
            taxAmountBase: n(e.tax_amount_base),
            recoverable: e.tax_recoverable,
          };
    const fxFinal = recompute ? mon.fx : e.fx;
    const amountBase = recompute ? mon.amountBase : n(e.amount_base);

    const ack = bool(b, 'ackDuplicate') ?? false;
    if ((b.date !== undefined || b.merchant !== undefined || amountIn) && !ack) {
      const dup = await this.duplicateOf(e.owner_id, { date, amount, merchant }, id);
      if (dup && !e.dup_ack)
        throw new ConflictException({
          statusCode: 409,
          code: 'duplicate',
          message: 'duplicate',
          duplicate: await this.get(userId, dup),
        });
    }
    const receiptIds = Array.isArray(b.receiptIds) ? (b.receiptIds as string[]) : null;
    const rebill = b.rebill ? asBody(b.rebill) : null;
    if (rebill && bool(rebill, 'rebillable') && !(await this.connector.isSet()))
      bad('Invoicerr is not connected');
    const owner = await this.profiles.byUser(e.owner_id);
    const cap = catChanged && owner ? await this.profiles.capFor(owner, cat.id) : null;
    const readFields = e.read_fields.filter((f) => {
      const map: Record<string, string> = {
        date: 'date',
        merchant: 'merchant',
        amount: 'amount',
        currency: 'currency',
        vat: 'tax',
      };
      return !(map[f] in b) && !(f === 'currency' && amountIn);
    });

    await this.db.tx(async (tx) => {
      const old = {
        categoryId: e.category_id,
        accountCode: e.account_code,
        tax: { ratePercent: n(e.tax_rate), amount: n(e.tax_amount), recoverable: e.tax_recoverable },
      };
      await tx.query(
        `UPDATE expenses SET date=$2, merchant=$3, merchant_norm=$4, description=$5, category_id=$6, category_name=$7,
           account_code=$8, amount=$9, currency=$10, amount_base=$11, fx=$12, tax_rate=$13, tax_amount=$14,
           tax_amount_base=$15, tax_recoverable=$16, payment_means=$17, units=$18, comment=$19, cap_reason=$20,
           cap_amount=$21, cap_unit=$22, dup_ack = dup_ack OR $23, read_fields=$24,
           rebillable=$25, rebill_customer_ref=$26, rebill_customer_name=$27, updated_at=now()
         WHERE id=$1`,
        [
          id,
          date,
          merchant,
          normMerchant(merchant),
          has(b, 'description') ? (b.description as string | null) : e.description,
          cat.id,
          cat.name,
          accountantEdit && typeof b.accountCode === 'string'
            ? b.accountCode
            : catChanged
              ? cat.account_code
              : e.account_code,
          amount,
          currency,
          amountBase,
          fxFinal ? JSON.stringify(fxFinal) : null,
          mon.taxRate,
          mon.taxAmount,
          mon.taxAmountBase,
          mon.recoverable,
          b.paymentMeans !== undefined
            ? oneOf(b, 'paymentMeans', ['employee_advance', 'company_paid'])
            : e.payment_means,
          has(b, 'units') ? (b.units as number | null) : e.units,
          has(b, 'comment') ? (b.comment as string | null) : e.comment,
          has(b, 'capReason') ? (b.capReason as string | null) : e.cap_reason,
          catChanged ? (cap?.amount ?? null) : e.cap_amount,
          catChanged ? (cap?.unit ?? null) : e.cap_unit,
          ack,
          readFields,
          rebill && has(rebill, 'rebillable') ? bool(rebill, 'rebillable') : e.rebillable,
          rebill && has(rebill, 'customerRef')
            ? (rebill.customerRef as string | null)
            : e.rebill_customer_ref,
          rebill && has(rebill, 'customerName')
            ? (rebill.customerName as string | null)
            : e.rebill_customer_name,
        ],
      );
      if (receiptIds) {
        await this.ownReceipts(e.owner_id, receiptIds, id, tx);
        await tx.query('UPDATE receipts SET expense_id = NULL WHERE expense_id = $1 AND NOT (id = ANY($2))', [
          id,
          receiptIds,
        ]);
        const { rows: attached } = await tx.query<ReceiptRow>(
          'UPDATE receipts SET expense_id = $1 WHERE id = ANY($2) AND expense_id IS NULL RETURNING *',
          [id, receiptIds],
        );
        for (const r of attached) await this.reader.announceUnreadable(tx, r);
      }
      if (accountantEdit && e.report_id) {
        const detail = {
          expenseId: id,
          old,
          new: {
            categoryId: cat.id,
            accountCode: b.accountCode ?? cat.account_code,
            tax: { ratePercent: mon.taxRate, amount: mon.taxAmount, recoverable: mon.recoverable },
          },
        };
        await this.audit.history(tx, e.report_id, 'modified-after-approval', userId, detail);
        await this.audit.log(
          tx,
          'report.modified-after-approval',
          userId,
          this.urns.report(e.report_id),
          detail,
        );
      }
    });
    return this.get(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    const e = await this.joined(id);
    if (!e || !(await this.access.viewExpense(userId, id))) return forbidden();
    if (e.owner_id !== userId) forbidden('only the employee deletes an expense');
    if (e.report_state && !REPORT_EDITABLE.includes(e.report_state))
      conflict('the expense is in a submitted, approved or closed report');
    const { rows: receipts } = await this.db.query<ReceiptRow>(
      'SELECT * FROM receipts WHERE expense_id = $1',
      [id],
    );
    await this.db.tx(async (tx) => {
      await tx.query('DELETE FROM receipts WHERE expense_id = $1', [id]);
      await tx.query('DELETE FROM expenses WHERE id = $1', [id]);
      await this.outbox.addDeleted(tx, this.urns.expense(id), userId);
    });
    await this.access.remove(this.access.expenseTuples({ id, owner_id: e.owner_id, report_id: e.report_id }));
    for (const r of receipts) await this.drive.trash(r.file_id).catch(() => undefined);
  }

  /** The accountant's check of one expense's receipt. */
  async checkReceipt(userId: string, id: string, raw: unknown) {
    await this.access.requireAccountant(userId);
    const e = await this.joined(id);
    if (!e) return forbidden();
    const b = asBody(raw);
    const status = oneOf(b, 'status', ['ok', 'to_review', 'returned'], true) as
      | 'ok'
      | 'to_review'
      | 'returned';
    const note = str(b, 'note');
    if (status !== 'ok' && !note) bad('a note is required for to_review and returned');
    if (
      e.report_period &&
      (await this.db.query('SELECT 1 FROM periods WHERE period = $1', [e.report_period])).rowCount
    )
      conflict('period-closed');
    const receipt = (
      await this.db.query<ReceiptRow>('SELECT * FROM receipts WHERE expense_id = $1 ORDER BY page LIMIT 1', [
        id,
      ])
    ).rows[0];
    await this.db.tx(async (tx) => {
      await tx.query(
        'UPDATE expenses SET check_status=$2, check_note=$3, check_by=$4, check_at=now(), updated_at=now() WHERE id=$1',
        [id, status, note ?? null, userId],
      );
      if (e.report_id)
        await this.audit.history(
          tx,
          e.report_id,
          status === 'returned' ? 'receipt-returned' : 'receipt-checked',
          userId,
          { expenseId: id, status, note },
        );
      if (status === 'returned' && receipt)
        await this.outbox.add(
          tx,
          'app.tunako.expenses.receipt.requested',
          this.urns.expense(id),
          {
            expenseUrn: this.urns.expense(id),
            employeeId: e.owner_id,
            reason: 'returned',
            note: note ?? null,
            receiptFileUrn: receipt.file_urn,
            refs: [{ urn: receipt.file_urn, rel: 'attachment' }],
          },
          userId,
        );
    });
    return this.get(userId, id);
  }
}

export type { ProfileRow };
export { periodOf };
