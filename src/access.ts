import { Inject, Injectable, Logger } from '@nestjs/common';
import { Db, Fga, TUNAKO_CONFIG, type TunakoConfig, type Tuple } from '@tunako/nest';
import { forbidden } from './util';

/**
 * Who may do what, answered by OpenFGA (model.fga: `organization` roles, `report`, `expense`). The roles
 * accountant and finance are tuples on the organization written from ID groups (see `consumers.ts`); a report's
 * `owner` and `approver` are written when it is made and the approver MOVES with the manager until the report is
 * submitted, and again if the manager changes while it waits (R-041).
 */
@Injectable()
export class Access {
  private readonly log = new Logger('Access');
  readonly org: string;

  constructor(
    private readonly fga: Fga,
    private readonly db: Db,
    @Inject(TUNAKO_CONFIG) cfg: TunakoConfig,
  ) {
    this.org = `organization:${cfg.org}`;
  }

  private role = (userId: string, relation: string) => this.fga.check(`user:${userId}`, relation, this.org);

  isAdmin = (userId: string) => this.role(userId, 'admin');
  isAccountant = (userId: string) => this.role(userId, 'accountant');
  isFinance = (userId: string) => this.role(userId, 'finance');

  async requireAccountant(userId: string): Promise<void> {
    if (!(await this.isAccountant(userId))) forbidden('accountants only');
  }
  async requireAccountantOrFinance(userId: string): Promise<void> {
    if (!(await this.isAccountant(userId)) && !(await this.isFinance(userId))) forbidden('accounting only');
  }
  /** The admin settings: the accountant (the one who knows the chart of accounts) and the admin. */
  async requireSettings(userId: string): Promise<void> {
    if (!(await this.isAccountant(userId)) && !(await this.isAdmin(userId)))
      forbidden('accountants and admins only');
  }
  async requireAdmin(userId: string): Promise<void> {
    if (!(await this.isAdmin(userId))) forbidden('admins only');
  }

  viewReport = (userId: string, reportId: string) =>
    this.fga.check(`user:${userId}`, 'viewer', `report:${reportId}`);
  viewExpense = (userId: string, expenseId: string) =>
    this.fga.check(`user:${userId}`, 'viewer', `expense:${expenseId}`);

  reportTuples(r: { id: string; owner_id: string; approver_id: string | null }): Tuple[] {
    const object = `report:${r.id}`;
    const t: Tuple[] = [
      { user: this.org, relation: 'org', object },
      { user: `user:${r.owner_id}`, relation: 'owner', object },
    ];
    if (r.approver_id) t.push({ user: `user:${r.approver_id}`, relation: 'approver', object });
    return t;
  }

  expenseTuples(e: { id: string; owner_id: string; report_id: string | null }): Tuple[] {
    const object = `expense:${e.id}`;
    const t: Tuple[] = [{ user: `user:${e.owner_id}`, relation: 'owner', object }];
    if (e.report_id) t.push({ user: `report:${e.report_id}`, relation: 'report', object });
    return t;
  }

  /** Written AFTER the transaction commits (OpenFGA is not in it); a failure is healed by `reconcile` at boot. */
  async write(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.write(tuples);
    } catch (err) {
      this.log.error(`could not write ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  async remove(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.delete(tuples);
    } catch (err) {
      this.log.error(`could not delete ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  /** Rewrites every report and expense tuple from the tables. Idempotent. */
  async reconcile(): Promise<number> {
    const { rows: reports } = await this.db.query<{
      id: string;
      owner_id: string;
      approver_id: string | null;
    }>('SELECT id, owner_id, approver_id FROM reports');
    const { rows: expenses } = await this.db.query<{
      id: string;
      owner_id: string;
      report_id: string | null;
    }>('SELECT id, owner_id, report_id FROM expenses');
    const tuples = [
      ...reports.flatMap((r) => this.reportTuples(r)),
      ...expenses.flatMap((e) => this.expenseTuples(e)),
    ];
    for (let i = 0; i < tuples.length; i += 50) await this.fga.write(tuples.slice(i, i + 50));
    return tuples.length;
  }
}
