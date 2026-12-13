import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access } from './access';
import { Audit } from './audit';
import { Drive } from './clients/drive';
import { Clock } from './clock';
import { type ExpenseRow, Expenses, type ReceiptRow } from './expenses';
import { Mailer } from './mailer';
import { capExcess, euros, plannedReimbursement } from './money';
import { Profiles } from './profiles';
import { Settings } from './settings';
import { Urns } from './urns';
import {
  asBody,
  bad,
  cents,
  conflict,
  cursorOf,
  fail,
  forbidden,
  isDay,
  isPeriod,
  n,
  newId,
  nextPeriod,
  offsetOf,
  periodOf,
  type Queryable,
  str,
} from './util';

export interface ReportRow {
  id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  period: string;
  state: 'draft' | 'submitted' | 'changes_requested' | 'approved' | 'refused' | 'reimbursed' | 'closed';
  approver_id: string | null;
  approver_name: string | null;
  reason: string | null;
  resubmission: boolean;
  leaving: boolean;
  snapshot: {
    total: number;
    count: number;
    toReimburse: number;
    companyPaid: number;
    vatRecoverable: number;
  } | null;
  submitted_at: Date | null;
  decided_at: Date | null;
  decided_by: string | null;
  planned_reimbursement_on: string | null;
  reimbursed_on: string | null;
  reimbursed_by: string | null;
  receipts_checked_at: Date | null;
  closed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface Agg {
  expense_count: number;
  total: string;
  vat_rec: string;
  to_reimburse: string;
  company_paid: string;
  cap_exceeded: number;
  receipts_to_review: number;
  date_from: string | null;
  date_to: string | null;
  rebill_count: number;
  rebill_customers: string[] | null;
}

export type ReportCheck = {
  code: 'receipts' | 'required-fields' | 'caps' | 'duplicates' | 'period';
  status: 'ok' | 'warning' | 'blocking';
  message: string;
  expenseIds?: string[];
};

const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];
export const monthName = (period: string) => `${MONTHS[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
const EDITABLE = ['draft', 'changes_requested'];

const AGG_SQL = `
  SELECT count(e.id)::int AS expense_count,
    coalesce(sum(e.amount_base), 0) AS total,
    coalesce(sum(e.tax_amount_base) FILTER (WHERE e.tax_recoverable), 0) AS vat_rec,
    coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'employee_advance'), 0) AS to_reimburse,
    coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'company_paid'), 0) AS company_paid,
    count(e.id) FILTER (WHERE e.cap_amount IS NOT NULL AND
      e.amount_base > e.cap_amount * (CASE WHEN e.cap_unit = 'expense' THEN 1 ELSE coalesce(e.units, 1) END))::int AS cap_exceeded,
    count(e.id) FILTER (WHERE e.check_status IN ('to_review', 'returned'))::int AS receipts_to_review,
    min(e.date) AS date_from, max(e.date) AS date_to,
    count(e.id) FILTER (WHERE e.rebillable)::int AS rebill_count,
    array_agg(DISTINCT e.rebill_customer_name) FILTER (WHERE e.rebillable AND e.rebill_customer_name IS NOT NULL) AS rebill_customers
  FROM expenses e WHERE e.report_id = $1`;

/**
 * Reports ("notes de frais") and their lifecycle: draft, submitted, changes_requested, approved, refused,
 * reimbursed, closed. Every transition writes the report's history and the journal and, when the contract says
 * so, an event, in ONE transaction. Rights (who may approve, who may mark reimbursed) are OpenFGA's `report`.
 */
@Injectable()
export class Reports {
  private readonly log = new Logger('Reports');

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly audit: Audit,
    private readonly profiles: Profiles,
    private readonly settings: Settings,
    private readonly expenses: Expenses,
    private readonly drive: Drive,
    private readonly urns: Urns,
    private readonly clock: Clock,
    private readonly mailer: Mailer,
  ) {}

  // ---- views ----

  async row(id: string, q: Queryable = this.db): Promise<ReportRow | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    return (await q.query<ReportRow>('SELECT * FROM reports WHERE id = $1', [id])).rows[0] ?? null;
  }

  async isClosed(period: string, q: Queryable = this.db): Promise<boolean> {
    return ((await q.query('SELECT 1 FROM periods WHERE period = $1', [period])).rowCount ?? 0) > 0;
  }

  async view(r: ReportRow) {
    const base = (await this.settings.get()).baseCurrency;
    const a = (await this.db.query<Agg>(AGG_SQL, [r.id])).rows[0];
    const snap = r.state === 'refused' ? r.snapshot : null;
    const closed = r.state === 'closed' || (await this.isClosed(r.period));
    return {
      id: r.id,
      urn: this.urns.report(r.id),
      title: r.title,
      ownerId: r.owner_id,
      ownerName: r.owner_name,
      state: r.state,
      period: r.period,
      from: a.date_from,
      to: a.date_to,
      approverId: r.approver_id,
      approverName: r.approver_name,
      totals: {
        total: snap ? snap.total : n(a.total),
        currency: base,
        vatRecoverable: snap ? snap.vatRecoverable : n(a.vat_rec),
        toReimburse: snap ? snap.toReimburse : n(a.to_reimburse),
        companyPaid: snap ? snap.companyPaid : n(a.company_paid),
      },
      expenseCount: snap ? snap.count : a.expense_count,
      capExceededCount: a.cap_exceeded,
      rebillable: a.rebill_count ? { count: a.rebill_count, customers: a.rebill_customers ?? [] } : null,
      reason: r.reason,
      submittedAt: r.submitted_at?.toISOString() ?? null,
      decidedAt: r.decided_at?.toISOString() ?? null,
      decidedBy: r.decided_by,
      plannedReimbursementOn: r.planned_reimbursement_on,
      reimbursedOn: r.reimbursed_on,
      reimbursedBy: r.reimbursed_by,
      receiptsCheckedAt: r.receipts_checked_at?.toISOString() ?? null,
      receiptsToReview: a.receipts_to_review,
      closedAt: r.closed_at?.toISOString() ?? null,
      locked: closed,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  async detail(userId: string, id: string) {
    const r = await this.row(id);
    // Same answer whether or not it exists.
    if (!r || !(await this.access.viewReport(userId, id))) return forbidden();
    if (r.owner_id !== userId && r.approver_id !== userId)
      await this.audit.log(this.db, 'report.opened', userId, this.urns.report(id), { ownerId: r.owner_id });
    const { rows } = await this.db.query<
      ExpenseRow & { report_state: string; report_title: string; report_period: string }
    >(
      `SELECT e.*, r.state AS report_state, r.title AS report_title, r.period AS report_period
         FROM expenses e JOIN reports r ON r.id = e.report_id WHERE e.report_id = $1 ORDER BY e.date, e.created_at`,
      [id],
    );
    const owner = r.owner_id === userId && EDITABLE.includes(r.state);
    const unattached = owner
      ? (
          await this.db.query<ExpenseRow & { report_state: null; report_title: null; report_period: null }>(
            `SELECT e.*, NULL AS report_state, NULL AS report_title, NULL AS report_period
               FROM expenses e WHERE e.owner_id = $1 AND e.report_id IS NULL ORDER BY e.date DESC`,
            [userId],
          )
        ).rows
      : [];
    const folder = (
      await this.db.query<{ drive_folder_urn: string | null }>(
        'SELECT drive_folder_urn FROM receipts WHERE expense_id IN (SELECT id FROM expenses WHERE report_id = $1) AND drive_folder_urn IS NOT NULL LIMIT 1',
        [id],
      )
    ).rows[0]?.drive_folder_urn;
    return {
      ...(await this.view(r)),
      expenses: await this.expenses.views(rows),
      ...(owner ? { unattached: await this.expenses.views(unattached) } : {}),
      ...(folder ? { drive: { folderUrn: folder } } : {}),
    };
  }

  async list(
    userId: string,
    o: {
      scope?: string;
      state?: string;
      period?: string;
      ownerId?: string;
      reimbursable?: boolean;
      rebillable?: boolean;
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
      where.push(sql.replace(/\?/g, `$${vals.length}`));
    };
    if (scope === 'mine') add('r.owner_id = ?', userId);
    else if (scope === 'to-approve') {
      if (!(await this.profiles.isApprover(userId))) forbidden('nobody reports to you');
      add('r.approver_id = ?', userId);
      where.push("r.state IN ('submitted', 'changes_requested')");
    } else if (scope === 'accounting') {
      await this.access.requireAccountantOrFinance(userId);
      if (o.ownerId) add('r.owner_id = ?', o.ownerId);
    } else bad('scope is mine, to-approve or accounting');
    if (o.period) {
      if (!isPeriod(o.period)) bad('period is YYYY-MM');
      add('r.period = ?', o.period);
    }
    if (o.q) add('(lower(r.title) LIKE ? OR lower(r.owner_name) LIKE ?)', `%${o.q.toLowerCase()}%`);
    if (o.reimbursable)
      where.push(
        "r.state = 'approved' AND EXISTS (SELECT 1 FROM expenses x WHERE x.report_id = r.id AND x.payment_means = 'employee_advance')",
      );
    if (o.rebillable)
      where.push('EXISTS (SELECT 1 FROM expenses x WHERE x.report_id = r.id AND x.rebillable)');
    const scoped = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const counts = (
      await this.db.query<{ state: string; c: number }>(
        `SELECT r.state, count(*)::int AS c FROM reports r ${scoped} GROUP BY r.state`,
        vals,
      )
    ).rows;
    const filtered = [...where];
    const fvals = [...vals];
    if (o.state) {
      fvals.push(o.state);
      filtered.push(`r.state = $${fvals.length}`);
    }
    const limit = Math.min(100, Math.max(1, o.limit ?? 25));
    const offset = offsetOf(o.cursor);
    const { rows } = await this.db.query<ReportRow>(
      `SELECT r.* FROM reports r ${filtered.length ? `WHERE ${filtered.join(' AND ')}` : ''}
        ORDER BY r.period DESC, r.created_at DESC, r.id LIMIT ${limit + 1} OFFSET ${offset}`,
      fvals,
    );
    const items = await Promise.all(rows.slice(0, limit).map((r) => this.view(r)));
    const by = Object.fromEntries(counts.map((c) => [c.state, c.c]));
    const byPlanned = new Map<string, { toReimburse: number; reports: number }>();
    for (const i of items)
      if (i.state === 'approved' && i.plannedReimbursementOn && i.totals.toReimburse > 0) {
        const g = byPlanned.get(i.plannedReimbursementOn) ?? { toReimburse: 0, reports: 0 };
        byPlanned.set(i.plannedReimbursementOn, {
          toReimburse: cents(g.toReimburse + i.totals.toReimburse),
          reports: g.reports + 1,
        });
      }
    return {
      items,
      counts: {
        all: counts.reduce((s, c) => s + c.c, 0),
        draft: 0,
        submitted: 0,
        changes_requested: 0,
        approved: 0,
        refused: 0,
        reimbursed: 0,
        closed: 0,
        ...by,
      },
      totals: {
        total: cents(items.reduce((s, i) => s + i.totals.total, 0)),
        toReimburse: cents(
          items.reduce((s, i) => s + (i.state === 'approved' ? i.totals.toReimburse : 0), 0),
        ),
        currency: (await this.settings.get()).baseCurrency,
        byPlannedDate: [...byPlanned]
          .map(([date, g]) => ({ date, ...g }))
          .sort((a, b) => a.date.localeCompare(b.date)),
      },
      nextCursor: rows.length > limit ? cursorOf(offset + limit) : null,
    };
  }

  // ---- the employee's side ----

  /** The first open period at or after `period`: a report never sits in a closed month. */
  async openFrom(period: string, q: Queryable = this.db): Promise<string> {
    let p = period;
    for (let i = 0; i < 120 && (await this.isClosed(p, q)); i++) p = nextPeriod(p);
    return p;
  }

  async create(userId: string, raw: unknown) {
    const p = await this.profiles.require(userId);
    if (this.profiles.hasLeft(p)) conflict('employee-left');
    const b = asBody(raw);
    const ids = Array.isArray(b.expenseIds) ? (b.expenseIds as string[]) : [];
    const found = ids.length
      ? (
          await this.db.query<{ id: string; owner_id: string; report_id: string | null; date: string }>(
            'SELECT id, owner_id, report_id, date FROM expenses WHERE id = ANY($1)',
            [ids],
          )
        ).rows
      : [];
    if (found.length !== new Set(ids).size || found.some((e) => e.owner_id !== userId || e.report_id))
      bad('an expense is not yours or is already in a report');
    const latest = found
      .map((e) => e.date)
      .sort()
      .at(-1);
    const wanted =
      b.period !== undefined
        ? isPeriod(b.period)
          ? b.period
          : bad('period is YYYY-MM')
        : latest
          ? periodOf(latest)
          : periodOf(this.clock.today());
    if (b.period !== undefined && (await this.isClosed(wanted))) bad('the period is closed');
    const period = b.period !== undefined ? wanted : await this.openFrom(wanted);
    const approver = await this.profiles.approverOf(p);
    if (!approver.userId)
      fail(422, 'no-approver', { message: 'no approver can be found: no manager and no default approver' });
    const title = str(b, 'title') ?? `Frais de ${monthName(period)}`;
    const id = newId();
    await this.db.tx(async (tx) => {
      await tx.query(
        'INSERT INTO reports (id, owner_id, owner_name, title, period, approver_id, approver_name) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, userId, p.name, title, period, approver.userId, approver.name],
      );
      if (ids.length)
        await tx.query('UPDATE expenses SET report_id = $1, updated_at = now() WHERE id = ANY($2)', [
          id,
          ids,
        ]);
      await this.audit.history(tx, id, 'created', userId, { expenses: ids.length });
    });
    const row = (await this.row(id)) as ReportRow;
    await this.access.write([
      ...this.access.reportTuples(row),
      ...ids.flatMap((e) => this.access.expenseTuples({ id: e, owner_id: userId, report_id: id })),
    ]);
    return this.view(row);
  }

  /** A report made by the system on a leaver's last day, to carry the expenses that were in no report. */
  async createForDeparture(userId: string, expenseIds: string[]) {
    const p = await this.profiles.require(userId);
    const approver = await this.profiles.approverOf(p);
    if (!approver.userId) fail(422, 'no-approver', { message: 'no approver can be found' });
    const period = await this.openFrom(periodOf(this.clock.today()));
    const id = newId();
    await this.db.tx(async (tx) => {
      await tx.query(
        'INSERT INTO reports (id, owner_id, owner_name, title, period, approver_id, approver_name) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, userId, p.name, `Frais de départ, ${monthName(period)}`, period, approver.userId, approver.name],
      );
      await tx.query('UPDATE expenses SET report_id = $1 WHERE id = ANY($2) AND owner_id = $3', [
        id,
        expenseIds,
        userId,
      ]);
      await this.audit.history(tx, id, 'created', 'system', { departure: true });
    });
    const row = (await this.row(id)) as ReportRow;
    await this.access.write([
      ...this.access.reportTuples(row),
      ...expenseIds.flatMap((e) => this.access.expenseTuples({ id: e, owner_id: userId, report_id: id })),
    ]);
    return row;
  }

  private async mine(userId: string, id: string): Promise<ReportRow> {
    const r = await this.row(id);
    if (!r || !(await this.access.viewReport(userId, id))) return forbidden();
    if (r.owner_id !== userId) forbidden('not the employee');
    return r;
  }

  async patch(userId: string, id: string, raw: unknown) {
    const r = await this.mine(userId, id);
    if (!EDITABLE.includes(r.state)) conflict('the report is not a draft nor changes_requested');
    const b = asBody(raw);
    const title = b.title !== undefined ? (str(b, 'title', true) as string) : r.title;
    let period = r.period;
    if (b.period !== undefined) {
      if (!isPeriod(b.period)) bad('period is YYYY-MM');
      if (await this.isClosed(b.period)) bad('the period is closed');
      period = b.period;
    }
    if (await this.isClosed(r.period)) conflict('period-closed');
    await this.db.query('UPDATE reports SET title = $2, period = $3, updated_at = now() WHERE id = $1', [
      id,
      title,
      period,
    ]);
    return this.view((await this.row(id)) as ReportRow);
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = await this.mine(userId, id);
    if (r.state !== 'draft') conflict('only a draft is deleted');
    const exp = (await this.db.query<{ id: string }>('SELECT id FROM expenses WHERE report_id = $1', [id]))
      .rows;
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE expenses SET report_id = NULL WHERE report_id = $1', [id]);
      await tx.query('DELETE FROM reports WHERE id = $1', [id]);
      await this.outbox.addDeleted(tx, this.urns.report(id), userId);
    });
    await this.access.remove([
      ...this.access.reportTuples(r),
      ...exp.map((e) => ({ user: `report:${id}`, relation: 'report', object: `expense:${e.id}` })),
    ]);
  }

  async setExpenses(userId: string, id: string, raw: unknown) {
    const r = await this.mine(userId, id);
    if (!EDITABLE.includes(r.state) || (await this.isClosed(r.period)))
      conflict(
        EDITABLE.includes(r.state) ? 'period-closed' : 'the report is not a draft nor changes_requested',
      );
    const b = asBody(raw);
    if (!Array.isArray(b.expenseIds)) bad('expenseIds is required');
    const ids = b.expenseIds as string[];
    const found = ids.length
      ? (
          await this.db.query<{ id: string; owner_id: string; report_id: string | null }>(
            'SELECT id, owner_id, report_id FROM expenses WHERE id = ANY($1)',
            [ids],
          )
        ).rows
      : [];
    if (
      found.length !== new Set(ids).size ||
      found.some((e) => e.owner_id !== userId || (e.report_id && e.report_id !== id))
    )
      bad('an expense is not yours or is in another report');
    const dropped = (
      await this.db.query<{ id: string }>(
        'SELECT id FROM expenses WHERE report_id = $1 AND NOT (id = ANY($2))',
        [id, ids],
      )
    ).rows;
    await this.db.tx(async (tx) => {
      await tx.query(
        'UPDATE expenses SET report_id = NULL, updated_at = now() WHERE report_id = $1 AND NOT (id = ANY($2))',
        [id, ids],
      );
      await tx.query('UPDATE expenses SET report_id = $1, updated_at = now() WHERE id = ANY($2)', [id, ids]);
      await tx.query('UPDATE reports SET updated_at = now() WHERE id = $1', [id]);
    });
    await this.access.remove(
      dropped.map((e) => ({ user: `report:${id}`, relation: 'report', object: `expense:${e.id}` })),
    );
    await this.access.write(
      ids.flatMap((e) => this.access.expenseTuples({ id: e, owner_id: userId, report_id: id })),
    );
    return this.detail(userId, id);
  }

  /** The checks before sending. `submit` runs the very same function, so the screen and the call cannot disagree. */
  async evaluate(
    r: ReportRow,
    capReasons: Map<string, string> = new Map(),
  ): Promise<{ canSubmit: boolean; checks: ReportCheck[] }> {
    const s = await this.settings.get();
    const { rows } = await this.db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE report_id = $1 ORDER BY date',
      [r.id],
    );
    const receipts = await this.expenses.receiptsOf(rows.map((e) => e.id));
    const warn = await this.expenses.warningsFor(rows, receipts);
    const checks: ReportCheck[] = [];
    const label = (e: ExpenseRow) => `${e.merchant} (${euros(n(e.amount_base))})`;

    if (rows.length === 0)
      checks.push({
        code: 'required-fields',
        status: 'blocking',
        message: 'La note est vide : ajoutez au moins une dépense.',
      });
    const zero = rows.filter((e) => n(e.amount) <= 0);
    if (rows.length && zero.length)
      checks.push({
        code: 'required-fields',
        status: 'blocking',
        message: `Montant à saisir : ${zero.map(label).join(', ')}.`,
        expenseIds: zero.map((e) => e.id),
      });
    else if (rows.length)
      checks.push({
        code: 'required-fields',
        status: 'ok',
        message: 'Date, fournisseur, montant, catégorie et moyen de paiement sont remplis.',
      });

    const noReceipt = rows.filter((e) => !(receipts.get(e.id) ?? []).length);
    if (noReceipt.length)
      checks.push({
        code: 'receipts',
        status: s.policy.receiptRequired ? 'blocking' : 'warning',
        message: `Justificatif manquant sur ${noReceipt.length} ligne${noReceipt.length > 1 ? 's' : ''} : ${noReceipt.map((e) => e.merchant).join(', ')}.`,
        expenseIds: noReceipt.map((e) => e.id),
      });
    else if (rows.length)
      checks.push({
        code: 'receipts',
        status: 'ok',
        message: `Un justificatif sur chaque ligne (${rows.length} sur ${rows.length}).`,
      });

    const over = rows.filter(
      (e) =>
        capExcess(
          e.cap_amount === null || !e.cap_unit ? null : { amount: n(e.cap_amount), unit: e.cap_unit },
          n(e.amount_base),
          e.units,
        ) > 0,
    );
    const noReason = over.filter(
      (e) => s.policy.capReasonRequired && !(capReasons.get(e.id) ?? e.cap_reason)?.trim(),
    );
    if (noReason.length)
      checks.push({
        code: 'caps',
        status: 'blocking',
        message: `Un motif est obligatoire pour un plafond dépassé : ${noReason.map(label).join(', ')}.`,
        expenseIds: noReason.map((e) => e.id),
      });
    else if (over.length)
      checks.push({
        code: 'caps',
        status: s.policy.warnBeforeSubmit ? 'warning' : 'ok',
        message: `Plafond dépassé sur ${over.length} ligne${over.length > 1 ? 's' : ''} : ${over.map(label).join(', ')}.`,
        expenseIds: over.map((e) => e.id),
      });
    else if (rows.length) checks.push({ code: 'caps', status: 'ok', message: 'Plafonds respectés.' });

    const dups = rows.filter((e) => (warn.get(e.id) ?? []).some((w) => w.kind === 'duplicate'));
    if (dups.length && s.policy.warnBeforeSubmit)
      checks.push({
        code: 'duplicates',
        status: 'warning',
        message: `Doublon possible : ${dups.map(label).join(', ')}.`,
        expenseIds: dups.map((e) => e.id),
      });
    else if (rows.length) checks.push({ code: 'duplicates', status: 'ok', message: 'Aucun doublon.' });

    if (await this.isClosed(r.period))
      checks.push({
        code: 'period',
        status: 'blocking',
        message: `La période ${monthName(r.period)} est clôturée.`,
      });
    else checks.push({ code: 'period', status: 'ok', message: `Période ${monthName(r.period)} ouverte.` });
    return { canSubmit: !checks.some((c) => c.status === 'blocking'), checks };
  }

  async checks(userId: string, id: string) {
    return this.evaluate(await this.mine(userId, id));
  }

  async submit(userId: string, id: string, raw: unknown, opts: { leaving?: boolean } = {}) {
    const r = await this.mine(userId, id);
    if (r.state === 'submitted') return this.view(r);
    if (!EDITABLE.includes(r.state)) conflict('the report is not a draft nor changes_requested');
    const p = await this.profiles.require(userId);
    const b = raw ? asBody(raw) : {};
    const reasons = new Map<string, string>();
    if (Array.isArray(b.capReasons))
      for (const c of b.capReasons as unknown[]) {
        const cb = asBody(c);
        reasons.set(str(cb, 'expenseId', true) as string, str(cb, 'reason', true) as string);
      }
    const result = await this.evaluate(r, reasons);
    if (!result.canSubmit)
      throw new ConflictException({
        statusCode: 409,
        code: 'not-submittable',
        message: 'not-submittable',
        checks: result.checks,
      });
    const approver = await this.profiles.approverOf(p);
    if (!approver.userId) fail(422, 'no-approver', { message: 'no approver can be found' });
    const agg = (await this.db.query<Agg>(AGG_SQL, [id])).rows[0];
    const resubmission = r.state === 'changes_requested';
    await this.db.tx(async (tx) => {
      for (const [eid, reason] of reasons)
        await tx.query('UPDATE expenses SET cap_reason = $2 WHERE id = $1 AND report_id = $3', [
          eid,
          reason,
          id,
        ]);
      await tx.query(
        `UPDATE reports SET state = 'submitted', approver_id = $2, approver_name = $3, submitted_at = now(), resubmission = $4,
           leaving = $5, updated_at = now() WHERE id = $1`,
        [id, approver.userId, approver.name, resubmission, !!opts.leaving],
      );
      await this.audit.history(tx, id, 'submitted', userId, {
        total: n(agg.total),
        expenses: agg.expense_count,
        resubmission,
        ...(opts.leaving ? { mention: 'départ' } : {}),
      });
      await this.audit.log(tx, 'report.submitted', userId, this.urns.report(id), {
        total: n(agg.total),
        approverId: approver.userId,
      });
      await this.outbox.add(
        tx,
        'app.tunako.expenses.report.submitted',
        this.urns.report(id),
        {
          reportUrn: this.urns.report(id),
          title: r.title,
          employeeId: userId,
          approverId: approver.userId as string,
          total: n(agg.total),
          currency: (await this.settings.get(tx)).baseCurrency,
          expenseCount: agg.expense_count,
          period: r.period,
          capExceeded: agg.cap_exceeded > 0,
          rebillable: agg.rebill_count > 0,
          resubmission,
          refs: [],
        },
        userId,
      );
    });
    const next = (await this.row(id)) as ReportRow;
    // The approver is the manager of the moment: move the OpenFGA tuple if it changed, then open the receipts.
    if (r.approver_id && r.approver_id !== approver.userId)
      await this.access.remove([
        { user: `user:${r.approver_id}`, relation: 'approver', object: `report:${id}` },
      ]);
    await this.access.write(this.access.reportTuples(next));
    void this.shareReceipts(id, approver.userId as string);
    return this.view(next);
  }

  /** The approver gets read access to the receipts when the report is submitted (best effort: a warning if Drive refuses). */
  private async shareReceipts(reportId: string, approverId: string): Promise<void> {
    const { rows } = await this.db.query<ReceiptRow>(
      'SELECT r.* FROM receipts r JOIN expenses e ON e.id = r.expense_id WHERE e.report_id = $1',
      [reportId],
    );
    for (const r of rows)
      await this.drive
        .share(r.file_id, approverId, r.owner_id)
        .catch((e) => this.log.warn(`receipt not shared: ${(e as Error).message}`));
  }

  // ---- the approver's side ----

  private async asApprover(userId: string, id: string): Promise<ReportRow> {
    const r = await this.row(id);
    if (!r || !(await this.access.viewReport(userId, id))) return forbidden();
    if (r.approver_id !== userId) forbidden('not the approver of this report');
    return r;
  }

  private async decided(
    tx: Queryable,
    r: ReportRow,
    userId: string,
    decision: 'approved' | 'refused' | 'changes_requested',
    extra: { reason?: string | null; plannedOn?: string | null; total: number },
  ) {
    const type = {
      approved: 'report.approved',
      refused: 'report.refused',
      changes_requested: 'report.changes.requested',
    } as const;
    await this.audit.log(
      tx,
      `report.${decision === 'changes_requested' ? 'changes-requested' : decision}`,
      userId,
      this.urns.report(r.id),
      { total: extra.total, reason: extra.reason },
    );
    await this.outbox.add(
      tx as import('pg').PoolClient,
      `app.tunako.expenses.${type[decision]}` as 'app.tunako.expenses.report.approved',
      this.urns.report(r.id),
      {
        reportUrn: this.urns.report(r.id),
        title: r.title,
        employeeId: r.owner_id,
        decidedBy: userId,
        decision,
        reason: extra.reason ?? null,
        total: extra.total,
        currency: (await this.settings.get(tx)).baseCurrency,
        reimbursementOn: decision === 'approved' ? (extra.plannedOn ?? null) : null,
        refs: [],
      },
      userId,
    );
    const money = euros(extra.total);
    const text =
      decision === 'approved'
        ? `Votre note « ${r.title} » (${money}) a été approuvée.${extra.plannedOn ? ` Remboursement prévu le ${extra.plannedOn.split('-').reverse().join('/')}.` : ' Rien à rembourser.'}`
        : decision === 'refused'
          ? `Votre note « ${r.title} » (${money}) a été refusée. Motif : ${extra.reason}`
          : `Un complément est demandé sur votre note « ${r.title} » (${money}). Motif : ${extra.reason}`;
    await this.mailer.enqueue(tx, `${r.id}:${decision}:${Date.now()}`, {
      to: r.owner_id,
      subject:
        decision === 'approved'
          ? 'Note de frais approuvée'
          : decision === 'refused'
            ? 'Note de frais refusée'
            : 'Complément demandé sur votre note de frais',
      text,
      source: { urn: this.urns.report(r.id) },
    });
  }

  async approve(userId: string, id: string, raw?: unknown) {
    const r = await this.asApprover(userId, id);
    if (r.state === 'approved') return this.view(r);
    if (r.state !== 'submitted') conflict('the report is not submitted');
    const comment = raw ? str(asBody(raw), 'comment') : undefined;
    const s = await this.settings.get();
    const agg = (await this.db.query<Agg>(AGG_SQL, [id])).rows[0];
    const plannedOn =
      n(agg.to_reimburse) > 0 ? plannedReimbursement(this.clock.today(), s.reimbursement) : null;
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE reports SET state = 'approved', decided_at = now(), decided_by = $2, planned_reimbursement_on = $3, reason = NULL, updated_at = now() WHERE id = $1`,
        [id, userId, plannedOn],
      );
      if (comment)
        await tx.query(
          'INSERT INTO report_comments (id, report_id, author_id, author_name, text) VALUES ($1,$2,$3,$4,$5)',
          [newId(), id, userId, await this.nameOf(userId, tx), comment],
        );
      await this.audit.history(tx, id, 'approved', userId, {
        total: n(agg.total),
        plannedReimbursementOn: plannedOn,
      });
      await this.decided(tx, r, userId, 'approved', { plannedOn, total: n(agg.total) });
    });
    return this.view((await this.row(id)) as ReportRow);
  }

  async approveMany(userId: string, raw: unknown) {
    const b = asBody(raw);
    if (!Array.isArray(b.reportIds) || !b.reportIds.length || b.reportIds.length > 100)
      bad('reportIds: 1 to 100 ids');
    const out: Array<{ reportId: string; status: string; plannedReimbursementOn?: string | null }> = [];
    for (const id of b.reportIds as string[]) {
      const r = await this.row(id);
      if (!r) out.push({ reportId: id, status: 'not-found' });
      else if (r.approver_id !== userId) out.push({ reportId: id, status: 'not-approver' });
      else if (r.state !== 'submitted') out.push({ reportId: id, status: 'not-submitted' });
      else {
        const done = await this.approve(userId, id);
        out.push({ reportId: id, status: 'approved', plannedReimbursementOn: done.plannedReimbursementOn });
      }
    }
    return out;
  }

  async refuse(userId: string, id: string, raw: unknown) {
    const reason = str(asBody(raw), 'reason') ?? bad('reason is required');
    const r = await this.asApprover(userId, id);
    if (r.state !== 'submitted') conflict('the report is not submitted');
    const agg = (await this.db.query<Agg>(AGG_SQL, [id])).rows[0];
    const exp = (await this.db.query<{ id: string }>('SELECT id FROM expenses WHERE report_id = $1', [id]))
      .rows;
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE reports SET state = 'refused', decided_at = now(), decided_by = $2, reason = $3, updated_at = now(),
           snapshot = $4 WHERE id = $1`,
        [
          id,
          userId,
          reason,
          JSON.stringify({
            total: n(agg.total),
            count: agg.expense_count,
            toReimburse: n(agg.to_reimburse),
            companyPaid: n(agg.company_paid),
            vatRecoverable: n(agg.vat_rec),
          }),
        ],
      );
      // Final: the expenses become unattached again, and the employee may put them in a new report.
      await tx.query('UPDATE expenses SET report_id = NULL, updated_at = now() WHERE report_id = $1', [id]);
      await this.audit.history(tx, id, 'refused', userId, { reason, total: n(agg.total) });
      await this.decided(tx, r, userId, 'refused', { reason, total: n(agg.total) });
    });
    await this.access.remove(
      exp.map((e) => ({ user: `report:${id}`, relation: 'report', object: `expense:${e.id}` })),
    );
    return this.view((await this.row(id)) as ReportRow);
  }

  async requestChanges(userId: string, id: string, raw: unknown) {
    const reason = str(asBody(raw), 'reason') ?? bad('reason is required');
    const r = await this.asApprover(userId, id);
    if (r.state !== 'submitted') conflict('the report is not submitted');
    const agg = (await this.db.query<Agg>(AGG_SQL, [id])).rows[0];
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE reports SET state = 'changes_requested', decided_at = now(), decided_by = $2, reason = $3, updated_at = now() WHERE id = $1`,
        [id, userId, reason],
      );
      await this.audit.history(tx, id, 'changes_requested', userId, { reason });
      await this.decided(tx, r, userId, 'changes_requested', { reason, total: n(agg.total) });
    });
    return this.view((await this.row(id)) as ReportRow);
  }

  // ---- the accountant's side ----

  async validateReceipts(userId: string, id: string) {
    await this.access.requireAccountant(userId);
    const r = await this.row(id);
    if (!r) return forbidden();
    if (r.state !== 'approved') conflict('the report is not approved');
    if (await this.isClosed(r.period)) conflict('period-closed');
    const bad_ = (
      await this.db.query(
        "SELECT 1 FROM expenses WHERE report_id = $1 AND check_status IN ('to_review', 'returned') LIMIT 1",
        [id],
      )
    ).rowCount;
    if (bad_) conflict('a receipt is still to review');
    await this.db.tx(async (tx) => {
      await tx.query(
        "UPDATE expenses SET check_status = 'ok', check_by = $2, check_at = now() WHERE report_id = $1 AND check_status = 'pending'",
        [id, userId],
      );
      await tx.query('UPDATE reports SET receipts_checked_at = now(), updated_at = now() WHERE id = $1', [
        id,
      ]);
      await this.audit.history(tx, id, 'receipt-checked', userId, { all: true });
    });
    return this.view((await this.row(id)) as ReportRow);
  }

  async reimburse(userId: string, id: string, raw?: unknown) {
    await this.access.requireAccountant(userId);
    const r = await this.row(id);
    if (!r) return forbidden();
    if (r.state === 'reimbursed' || (r.state === 'closed' && r.reimbursed_on)) return this.view(r);
    const b = raw ? asBody(raw) : {};
    const on =
      b.reimbursedOn === undefined
        ? this.clock.today()
        : isDay(b.reimbursedOn)
          ? b.reimbursedOn
          : bad('reimbursedOn must be a day');
    if (on > this.clock.today()) bad('the day is in the future');
    const agg = (await this.db.query<Agg>(AGG_SQL, [id])).rows[0];
    if (r.state !== 'approved' || n(agg.to_reimburse) <= 0) conflict('not approved, or nothing to reimburse');
    const closed = await this.isClosed(r.period);
    const note = str(b, 'note');
    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE reports SET state = $2, reimbursed_on = $3, reimbursed_by = $4, closed_at = CASE WHEN $2 = 'closed' THEN now() ELSE closed_at END, updated_at = now() WHERE id = $1`,
        [id, closed ? 'closed' : 'reimbursed', on, userId],
      );
      await this.audit.history(tx, id, 'reimbursed', userId, {
        reimbursedOn: on,
        amount: n(agg.to_reimburse),
        note,
      });
      await this.audit.log(tx, 'report.reimbursed', userId, this.urns.report(id), {
        reimbursedOn: on,
        amount: n(agg.to_reimburse),
      });
      await this.outbox.add(
        tx,
        'app.tunako.expenses.report.reimbursed',
        this.urns.report(id),
        {
          reportUrn: this.urns.report(id),
          title: r.title,
          employeeId: r.owner_id,
          markedBy: userId,
          reimbursedOn: on,
          amount: n(agg.to_reimburse),
          currency: (await this.settings.get(tx)).baseCurrency,
          refs: [],
        },
        userId,
      );
      if (closed)
        await this.audit.history(tx, id, 'closed', userId, {
          reason: 'reimbursed after the period was closed',
        });
    });
    return this.view((await this.row(id)) as ReportRow);
  }

  // ---- comments and history ----

  private async viewable(userId: string, id: string): Promise<ReportRow> {
    const r = await this.row(id);
    if (!r || !(await this.access.viewReport(userId, id))) return forbidden();
    return r;
  }

  async comments(userId: string, id: string) {
    await this.viewable(userId, id);
    const { rows } = await this.db.query<{
      id: string;
      author_id: string;
      author_name: string;
      text: string;
      created_at: Date;
    }>('SELECT * FROM report_comments WHERE report_id = $1 ORDER BY created_at', [id]);
    return rows.map((c) => ({
      id: c.id,
      authorId: c.author_id,
      authorName: c.author_name,
      text: c.text,
      createdAt: c.created_at.toISOString(),
    }));
  }

  async addComment(userId: string, id: string, raw: unknown) {
    await this.viewable(userId, id);
    const text = str(asBody(raw), 'text', true) as string;
    if (text.length > 4000) bad('text is at most 4000 characters');
    const cid = newId();
    const name = await this.nameOf(userId);
    await this.db.query(
      'INSERT INTO report_comments (id, report_id, author_id, author_name, text) VALUES ($1,$2,$3,$4,$5)',
      [cid, id, userId, name, text],
    );
    return { id: cid, authorId: userId, authorName: name, text, createdAt: new Date().toISOString() };
  }

  async history(userId: string, id: string) {
    await this.viewable(userId, id);
    const { rows } = await this.db.query<{
      id: string;
      at: Date;
      type: string;
      actor_id: string;
      detail: Record<string, unknown>;
    }>('SELECT * FROM report_history WHERE report_id = $1 ORDER BY at, id', [id]);
    return rows.map((h) => ({
      id: h.id,
      at: h.at.toISOString(),
      type: h.type,
      actorId: h.actor_id,
      detail: h.detail,
    }));
  }

  /** A person's name for comments and history: their profile, else their id. */
  async nameOf(userId: string, q: Queryable = this.db): Promise<string> {
    return (
      (await q.query<{ name: string }>('SELECT name FROM profiles WHERE user_id = $1', [userId])).rows[0]
        ?.name ?? userId
    );
  }
}
