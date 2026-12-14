import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { urnToUrl } from '@tunako/contracts';
import { Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Access } from './access';
import { Audit } from './audit';
import { Drive } from './clients/drive';
import { UpstreamError } from './clients/http';
import { Clock } from './clock';
import { monthName, type ReportRow, Reports } from './reports';
import { type AdminSettings, Settings } from './settings';
import { Urns } from './urns';
import {
  bad,
  cents,
  conflict,
  cursorOf,
  fail,
  isPeriod,
  missing,
  n,
  newId,
  nextPeriod,
  offsetOf,
  periodOf,
} from './util';

const STATES = [
  'draft',
  'submitted',
  'changes_requested',
  'approved',
  'refused',
  'reimbursed',
  'closed',
] as const;
// What an export holds: the lines of the reports that left the employee's hands and were not refused.
const EXPORTED = ['submitted', 'approved', 'reimbursed', 'closed'];

interface ExportRow {
  id: string;
  period: string;
  format: string;
  line_count: number;
  total: string;
  currency: string;
  file_urn: string;
  file_name: string;
  provisional: boolean;
  created_at: Date;
  created_by: string;
}

export interface ExportLine {
  date: string;
  employee: string;
  merchant: string;
  category: string;
  accountCode: string;
  amountExclTax: number;
  vat: number;
  amountInclTax: number;
  paymentMeans: string;
  rebillable: boolean;
  receiptFileUrn: string | null;
}

/** One CSV cell: quoted when it holds the delimiter, a quote or a line break. */
function cell(v: string, delimiter: string): string {
  return v.includes(delimiter) || /["\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(
  lines: ExportLine[],
  s: AdminSettings['csv'],
  receiptUrl: (urn: string) => string,
): string {
  const num = (x: number) => x.toFixed(2).replace('.', s.decimalSeparator);
  const head = [
    'Date',
    'Salarié',
    'Fournisseur',
    'Catégorie',
    'Compte',
    'HT',
    'TVA',
    'TTC',
    'Moyen de paiement',
    'Refacturable',
    'Justificatif',
  ];
  const rows = lines.map((l) => [
    l.date,
    l.employee,
    l.merchant,
    l.category,
    l.accountCode,
    num(l.amountExclTax),
    num(l.vat),
    num(l.amountInclTax),
    l.paymentMeans === 'employee_advance' ? 'Avance du salarié' : 'Payé par l’entreprise',
    l.rebillable ? 'Oui' : 'Non',
    l.receiptFileUrn ? receiptUrl(l.receiptFileUrn) : '',
  ]);
  // A byte order mark so a spreadsheet opens the accents right; CRLF as the CSV standard wants.
  return `﻿${[head, ...rows].map((r) => r.map((c) => cell(c, s.delimiter)).join(s.delimiter)).join('\r\n')}\r\n`;
}

/** The accountant's work: the counters, the periods and their closing, and the exports. */
@Injectable()
export class Accounting {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: Audit,
    private readonly settings: Settings,
    private readonly reports: Reports,
    private readonly drive: Drive,
    readonly _urns: Urns,
    private readonly clock: Clock,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async summary(userId: string) {
    await this.access.requireAccountantOrFinance(userId);
    const s = await this.settings.get();
    const r = (
      await this.db.query<{ to_check: number; count: number; total: string; next_on: string | null }>(
        `WITH a AS (
           SELECT r.id, r.receipts_checked_at, r.planned_reimbursement_on,
                  coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'employee_advance'), 0) AS due,
                  count(*) FILTER (WHERE e.check_status IN ('to_review', 'returned')) AS review
             FROM reports r LEFT JOIN expenses e ON e.report_id = r.id WHERE r.state = 'approved' GROUP BY r.id)
         SELECT count(*) FILTER (WHERE receipts_checked_at IS NULL OR review > 0)::int AS to_check,
                count(*) FILTER (WHERE due > 0)::int AS count,
                coalesce(sum(due) FILTER (WHERE due > 0), 0) AS total,
                min(planned_reimbursement_on) FILTER (WHERE due > 0) AS next_on
           FROM a`,
      )
    ).rows[0];
    const periods = await this.periods(userId, 60);
    return {
      toCheck: r.to_check,
      toReimburse: { count: r.count, total: n(r.total), currency: s.baseCurrency, nextPlannedOn: r.next_on },
      periods: {
        open: periods.filter((p) => p.state === 'open').length,
        toClose: periods.filter((p) => p.state === 'to_close').length,
        closed: periods.filter((p) => p.state === 'closed').length,
      },
    };
  }

  /** Months from the oldest with a report to the current one, latest first. */
  async periods(userId: string, limit = 12) {
    await this.access.requireAccountantOrFinance(userId);
    const s = await this.settings.get();
    const current = periodOf(this.clock.today());
    const first =
      (await this.db.query<{ p: string | null }>('SELECT min(period) AS p FROM reports')).rows[0].p ??
      current;
    const closedRows = (
      await this.db.query<{ period: string; closed_at: Date; closed_by: string }>('SELECT * FROM periods')
    ).rows;
    const closed = new Map(closedRows.map((c) => [c.period, c]));
    const months: string[] = [];
    for (let p = [first, current].sort()[0]; p <= current && months.length < 600; p = nextPeriod(p))
      months.push(p);
    const byState = (
      await this.db.query<{ period: string; state: string; c: number }>(
        'SELECT period, state, count(*)::int AS c FROM reports GROUP BY period, state',
      )
    ).rows;
    const money = (
      await this.db.query<{ period: string; count: number; total: string; vat: string }>(
        `SELECT r.period, count(e.id)::int AS count, coalesce(sum(e.amount_base), 0) AS total,
                coalesce(sum(e.tax_amount_base) FILTER (WHERE e.tax_recoverable), 0) AS vat
           FROM reports r JOIN expenses e ON e.report_id = r.id GROUP BY r.period`,
      )
    ).rows;
    const pending = (
      await this.db.query<{ period: string; c: number }>(
        `SELECT r.period, count(DISTINCT r.id)::int AS c FROM reports r
          WHERE r.state IN ('draft','submitted','changes_requested')
             OR (r.state = 'approved' AND EXISTS (SELECT 1 FROM expenses e WHERE e.report_id = r.id AND e.payment_means = 'employee_advance'))
          GROUP BY r.period`,
      )
    ).rows;
    const exported = (
      await this.db.query<{ period: string; at: Date }>(
        'SELECT period, max(created_at) AS at FROM exports WHERE NOT provisional GROUP BY period',
      )
    ).rows;
    return months
      .reverse()
      .slice(0, limit)
      .map((p) => {
        const c = closed.get(p);
        const counts = Object.fromEntries(
          STATES.map((st) => [st, byState.find((b) => b.period === p && b.state === st)?.c ?? 0]),
        ) as Record<(typeof STATES)[number], number>;
        const m = money.find((x) => x.period === p);
        const state = c ? 'closed' : p < current ? 'to_close' : 'open';
        const blocked = counts.submitted;
        return {
          period: p,
          state,
          reports: { total: STATES.reduce((t, st) => t + counts[st], 0), ...counts },
          expenseCount: m?.count ?? 0,
          total: n(m?.total),
          vatRecoverable: state === 'open' ? null : n(m?.vat),
          notYetReimbursed: pending.find((x) => x.period === p)?.c ?? 0,
          currency: s.baseCurrency,
          closable: !c && blocked === 0,
          blockedBy: blocked ? { submittedReports: blocked } : null,
          closedAt: c?.closed_at.toISOString() ?? null,
          closedBy: c?.closed_by ?? null,
          exportedAt: exported.find((x) => x.period === p)?.at.toISOString() ?? null,
        };
      });
  }

  async period(userId: string, period: string) {
    if (!isPeriod(period)) bad('period is YYYY-MM');
    const all = await this.periods(userId, 600);
    const p = all.find((x) => x.period === period);
    const { rows } = await this.db.query<ReportRow>(
      'SELECT * FROM reports WHERE period = $1 ORDER BY owner_name, created_at',
      [period],
    );
    if (!p || !rows.length) return missing('no report in that month');
    return { ...p, items: await Promise.all(rows.map((r) => this.reports.view(r))) };
  }

  /** Close and lock. Refused while a report of the period is still `submitted` (the button says why). */
  async close(userId: string, period: string) {
    await this.access.requireAccountant(userId);
    if (!isPeriod(period)) bad('period is YYYY-MM');
    if (period > periodOf(this.clock.today())) bad('a future period cannot be closed');
    if (await this.reports.isClosed(period)) return this.period(userId, period);
    const blockers = (
      await this.db.query<{ id: string; title: string; owner_name: string; total: string }>(
        `SELECT r.id, r.title, r.owner_name, coalesce(sum(e.amount_base), 0) AS total FROM reports r
           LEFT JOIN expenses e ON e.report_id = r.id WHERE r.period = $1 AND r.state = 'submitted' GROUP BY r.id ORDER BY r.created_at`,
        [period],
      )
    ).rows;
    if (blockers.length)
      throw new ConflictException({
        statusCode: 409,
        code: 'submitted-reports',
        message: 'submitted-reports',
        reports: blockers.map((b) => ({
          id: b.id,
          title: b.title,
          ownerName: b.owner_name,
          total: n(b.total),
        })),
      });
    let moved = 0;
    await this.db.tx(async (tx) => {
      // The lock first: nothing below can slip a report into this period again.
      await tx.query('INSERT INTO periods (period, closed_at, closed_by) VALUES ($1, now(), $2)', [
        period,
        userId,
      ]);
      const closing = await tx.query<{ id: string; state: string; due: string }>(
        `SELECT r.id, r.state, coalesce(sum(e.amount_base) FILTER (WHERE e.payment_means = 'employee_advance'), 0) AS due
           FROM reports r LEFT JOIN expenses e ON e.report_id = r.id WHERE r.period = $1 GROUP BY r.id`,
        [period],
      );
      const target = await this.reports.openFrom(nextPeriod(period), tx);
      for (const r of closing.rows) {
        if (r.state === 'draft' || r.state === 'changes_requested') {
          // Drafts and reports sent back for a complement go on to the next open period (the decision of 2026-12-12).
          await tx.query('UPDATE reports SET period = $2, updated_at = now() WHERE id = $1', [r.id, target]);
          await this.audit.history(tx, r.id, 'moved-to-period', userId, { from: period, to: target });
          moved++;
        } else if (r.state === 'reimbursed' || (r.state === 'approved' && n(r.due) <= 0)) {
          // Reimbursed: closed. Approved with nothing to reimburse will never be marked reimbursed: closed too.
          await tx.query(
            "UPDATE reports SET state = 'closed', closed_at = now(), updated_at = now() WHERE id = $1",
            [r.id],
          );
          await this.audit.history(tx, r.id, 'closed', userId, { period });
        }
      }
      await tx.query('UPDATE periods SET moved_to_next = $2 WHERE period = $1', [period, moved]);
      await this.audit.log(tx, 'period.closed', userId, null, { period, movedToNext: moved });
    });
    const all = await this.periods(userId, 600);
    return { ...(all.find((x) => x.period === period) as (typeof all)[number]), movedToNext: moved };
  }

  // ---- exports ----

  private async lines(period: string): Promise<ExportLine[]> {
    const { rows } = await this.db.query<{
      date: string;
      owner_name: string;
      merchant: string;
      category_name: string;
      account_code: string;
      amount_base: string;
      tax_amount_base: string;
      payment_means: string;
      rebillable: boolean;
      file_urn: string | null;
    }>(
      `SELECT e.date, e.owner_name, e.merchant, e.category_name, e.account_code, e.amount_base, e.tax_amount_base,
              e.payment_means, e.rebillable,
              (SELECT file_urn FROM receipts x WHERE x.expense_id = e.id ORDER BY x.page LIMIT 1) AS file_urn
         FROM expenses e JOIN reports r ON r.id = e.report_id
        WHERE r.period = $1 AND r.state = ANY($2) ORDER BY e.date, e.owner_name, e.created_at`,
      [period, EXPORTED],
    );
    return rows.map((e) => ({
      date: e.date,
      employee: e.owner_name,
      merchant: e.merchant,
      category: e.category_name,
      accountCode: e.account_code,
      amountExclTax: cents(n(e.amount_base) - n(e.tax_amount_base)),
      vat: n(e.tax_amount_base),
      amountInclTax: n(e.amount_base),
      paymentMeans: e.payment_means,
      rebillable: e.rebillable,
      receiptFileUrn: e.file_urn,
    }));
  }

  async preview(userId: string, period: string, limit = 5) {
    await this.access.requireAccountantOrFinance(userId);
    if (!isPeriod(period)) bad('period is YYYY-MM');
    const lines = await this.lines(period);
    return {
      period,
      provisional: !(await this.reports.isClosed(period)),
      lineCount: lines.length,
      total: cents(lines.reduce((t, l) => t + l.amountInclTax, 0)),
      currency: (await this.settings.get()).baseCurrency,
      lines: lines.slice(0, Math.min(50, Math.max(1, limit))),
      destination: `Comptabilité / Exports / ${period}`,
    };
  }

  private exportView(e: ExportRow) {
    return {
      id: e.id,
      period: e.period,
      format: 'csv' as const,
      lineCount: e.line_count,
      total: n(e.total),
      currency: e.currency,
      fileUrn: e.file_urn,
      fileName: e.file_name,
      provisional: e.provisional,
      createdAt: e.created_at.toISOString(),
      createdBy: e.created_by,
    };
  }

  async createExport(userId: string, raw: { period?: unknown; format?: unknown }) {
    await this.access.requireAccountant(userId);
    const period = raw.period;
    if (!isPeriod(period)) return bad('period is YYYY-MM');
    if (raw.format !== undefined && raw.format !== 'csv') bad('only csv: the Docs spreadsheet is V2');
    const lines = await this.lines(period);
    if (!lines.length) return missing('no report to export in that period');
    const s = await this.settings.get();
    const provisional = !(await this.reports.isClosed(period));
    const taken = (
      await this.db.query<{ c: number }>('SELECT count(*)::int AS c FROM exports WHERE period = $1', [period])
    ).rows[0].c;
    const name = `comptabilite-${period}${taken ? `-${taken + 1}` : ''}.csv`;
    const csv = toCsv(lines, s.csv, (urn) => urnToUrl(urn, this.cfg.appUrls.drive));
    let file: Awaited<ReturnType<Drive['upload']>>;
    try {
      const folder = await this.drive.ensurePath(userId, 'company', ['Comptabilité', 'Exports', period]);
      file = await this.drive.upload(userId, folder.id, name, 'text/csv', Buffer.from(csv, 'utf8'));
    } catch (err) {
      if (
        err instanceof UpstreamError ||
        (err instanceof Error && /no (personal|company) space/.test(err.message))
      )
        return fail(423, 'drive-unavailable');
      throw err;
    }
    const id = newId();
    const total = cents(lines.reduce((t, l) => t + l.amountInclTax, 0));
    await this.db.tx(async (tx) => {
      await tx.query(
        'INSERT INTO exports (id, period, format, line_count, total, currency, file_urn, file_name, provisional, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [id, period, 'csv', lines.length, total, s.baseCurrency, file.urn, name, provisional, userId],
      );
      await this.audit.log(tx, 'export.created', userId, file.urn, {
        period,
        lines: lines.length,
        provisional,
        fileName: name,
      });
    });
    return this.exportView(
      (await this.db.query<ExportRow>('SELECT * FROM exports WHERE id = $1', [id])).rows[0],
    );
  }

  async listExports(userId: string, limit = 20, cursor?: string) {
    await this.access.requireAccountantOrFinance(userId);
    const lim = Math.min(100, Math.max(1, limit));
    const offset = offsetOf(cursor);
    const { rows } = await this.db.query<ExportRow>(
      `SELECT * FROM exports ORDER BY created_at DESC, id LIMIT ${lim + 1} OFFSET ${offset}`,
    );
    return {
      items: rows.slice(0, lim).map((e) => this.exportView(e)),
      nextCursor: rows.length > lim ? cursorOf(offset + lim) : null,
    };
  }

  /** Used by the screens' wording only: "Novembre 2026". */
  label = monthName;
  conflictClosed = () => conflict('period-closed');
}
