import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Db, Outbox, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Audit } from './audit';
import { Clock } from './clock';
import type { ProfileRow } from './profiles';
import { Reports } from './reports';

/**
 * Departures (EXP-41): on the leaver's last day Expenses submits their draft reports to the approver with the
 * mention "départ", the reports already in progress are settled normally, and People is told how it went
 * (`lifecycle.reported`, departure). A report that cannot be submitted (a receipt missing) is left as it is and
 * the departure is reported `failed` with the reason: accounting then sees it in the balance of the profile.
 * Nobody can create an expense or a report after the last day (409 `employee-left`).
 */
@Injectable()
export class Departures implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Departures');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly reports: Reports,
    private readonly audit: Audit,
    private readonly clock: Clock,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  onModuleInit(): void {
    if (this.cfg.relay && process.env.EXPENSES_JOBS !== 'off')
      this.timer = setInterval(() => void this.run().catch((e) => this.log.error(e.message)), 3_600_000);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Settles every leaver whose last day has come and who was not settled yet. Returns how many. */
  async run(): Promise<number> {
    const { rows } = await this.db.query<ProfileRow>(
      'SELECT * FROM profiles WHERE ends_on IS NOT NULL AND ends_on <= $1 AND departure_settled_at IS NULL AND user_id IS NOT NULL',
      [this.clock.today()],
    );
    for (const p of rows) await this.settle(p);
    return rows.length;
  }

  private async settle(p: ProfileRow): Promise<void> {
    const drafts = (
      await this.db.query<{ id: string; title: string }>(
        "SELECT id, title FROM reports WHERE owner_id = $1 AND state IN ('draft', 'changes_requested')",
        [p.user_id],
      )
    ).rows;
    // The loose expenses of the leaver go in one last report, so nothing is left outside accounting.
    const loose = (
      await this.db.query<{ id: string }>(
        'SELECT id FROM expenses WHERE owner_id = $1 AND report_id IS NULL',
        [p.user_id],
      )
    ).rows;
    const failures: string[] = [];
    const ids = drafts.map((d) => d.id);
    if (loose.length) {
      try {
        const r = await this.reports.createForDeparture(
          p.user_id as string,
          loose.map((e) => e.id),
        );
        ids.push(r.id);
      } catch (err) {
        failures.push(`loose expenses: ${(err as Error).message}`);
      }
    }
    for (const id of ids)
      try {
        await this.reports.submit(p.user_id as string, id, undefined, { leaving: true });
      } catch (err) {
        failures.push(`${id}: ${(err as Error).message}`);
      }
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE profiles SET departure_settled_at = now() WHERE id = $1', [p.id]);
      await this.audit.log(tx, 'departure.settled', 'system', p.employee_urn, {
        submitted: ids.length - failures.length,
        failures,
      });
      await this.outbox.add(tx, 'app.tunako.expenses.lifecycle.reported', p.employee_urn, {
        employeeUrn: p.employee_urn,
        phase: 'departure',
        status: failures.length ? 'failed' : 'done',
        reason: failures.length ? failures.join('; ').slice(0, 500) : null,
        refs: [],
      });
    });
  }
}
