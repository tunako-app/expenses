import { Injectable } from '@nestjs/common';
import { Db, Fga } from '@tunako/nest';
import { Access } from './access';
import { Settings } from './settings';
import { Urns } from './urns';
import { n } from './util';

/** Home's federated search (O-091): reports and expenses the caller may view. Each hit passes OpenFGA. */
@Injectable()
export class Search {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly access: Access,
    private readonly urns: Urns,
    private readonly settings: Settings,
  ) {}

  async find(userId: string, q: string, limit: number) {
    const all = (await this.access.isAccountant(userId)) || (await this.access.isFinance(userId));
    const like = `%${q.toLowerCase()}%`;
    const base = (await this.settings.get()).baseCurrency;
    const reports = await this.db.query<{ id: string; title: string; state: string; owner_name: string }>(
      `SELECT id, title, state, owner_name FROM reports
        WHERE (lower(title) LIKE $1 OR lower(owner_name) LIKE $1) AND ($2 OR owner_id = $3 OR approver_id = $3)
        ORDER BY created_at DESC LIMIT $4`,
      [like, all, userId, limit],
    );
    const expenses = await this.db.query<{
      id: string;
      merchant: string;
      category_name: string;
      owner_name: string;
      amount: string;
      currency: string;
      date: string;
    }>(
      `SELECT e.id, e.merchant, e.category_name, e.owner_name, e.amount, e.currency, e.date FROM expenses e
         LEFT JOIN reports r ON r.id = e.report_id
        WHERE (lower(e.merchant) LIKE $1 OR lower(e.category_name) LIKE $1 OR lower(e.owner_name) LIKE $1 OR e.amount::text LIKE $1)
          AND ($2 OR e.owner_id = $3 OR r.approver_id = $3)
        ORDER BY e.date DESC LIMIT $4`,
      [like, all, userId, limit],
    );
    const hits = [
      ...reports.rows.map((r) => ({
        urn: this.urns.report(r.id),
        type: 'report' as const,
        title: r.title,
        excerpt: `${r.owner_name}`,
        state: r.state,
        ownerName: r.owner_name,
      })),
      ...expenses.rows.map((e) => ({
        urn: this.urns.expense(e.id),
        type: 'expense' as const,
        title: e.merchant,
        excerpt: `${e.category_name}, ${e.date}`,
        ownerName: e.owner_name,
        amount: n(e.amount),
        currency: e.currency || base,
      })),
    ].slice(0, limit);
    const ok = new Set(
      await this.fga.filterViewable(
        userId,
        hits.map((h) => h.urn),
      ),
    );
    return hits.filter((h) => ok.has(h.urn));
  }
}
