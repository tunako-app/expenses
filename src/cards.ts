import { Inject, Injectable } from '@nestjs/common';
import { parseUrn, urnToUrl } from '@tunako/contracts';
import {
  type AuthUser,
  type Card,
  type CardProvider,
  Db,
  Fga,
  ForbiddenRefError,
  MissingRefError,
  TUNAKO_CONFIG,
  type TunakoConfig,
} from '@tunako/nest';
import { euros } from './money';
import { n } from './util';

const UUID = /^[0-9a-f-]{36}$/;

/**
 * The cards of `expenses:report` (title, state, total) and `expenses:expense` (merchant, amount, date). OpenFGA
 * answers first: somebody who may not view an object learns nothing, not even that it exists. The kit builds
 * this class inside its own module, so it asks only for kit providers.
 */
@Injectable()
export class ExpensesCards implements CardProvider {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  async describe(urn: string, user: AuthUser): Promise<Card> {
    const p = parseUrn(urn);
    if (!p || !['report', 'expense'].includes(p.type)) throw new MissingRefError();
    if (!(await this.fga.check(`user:${user.id}`, 'viewer', `${p.type}:${p.id}`)))
      throw new ForbiddenRefError();
    if (!UUID.test(p.id)) throw new MissingRefError();
    const url = urnToUrl(urn, this.cfg.appUrls.expenses);
    if (p.type === 'report') {
      const r = (
        await this.db.query<{
          title: string;
          state: string;
          owner_name: string;
          total: string;
          snapshot: { total: number } | null;
        }>(
          `SELECT r.title, r.state, r.owner_name, r.snapshot, coalesce(sum(e.amount_base), 0) AS total FROM reports r
             LEFT JOIN expenses e ON e.report_id = r.id WHERE r.id = $1 GROUP BY r.id`,
          [p.id],
        )
      ).rows[0];
      if (!r) throw new MissingRefError();
      const total = r.snapshot?.total ?? n(r.total);
      return {
        urn,
        app: 'expenses',
        type: 'report',
        title: r.title,
        subtitle: `${r.owner_name}, ${euros(total)}`,
        state: r.state,
        url,
      };
    }
    const e = (
      await this.db.query<{
        merchant: string;
        amount: string;
        currency: string;
        date: string;
        category_name: string;
      }>('SELECT merchant, amount, currency, date, category_name FROM expenses WHERE id = $1', [p.id])
    ).rows[0];
    if (!e) throw new MissingRefError();
    return {
      urn,
      app: 'expenses',
      type: 'expense',
      title: e.merchant,
      subtitle: `${euros(n(e.amount), e.currency)}, ${e.date}`,
      preview: e.category_name,
      url,
    };
  }
}
