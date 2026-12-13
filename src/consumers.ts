import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { EventData, TunakoEvent } from '@tunako/contracts';
import { Db, Events, Outbox } from '@tunako/nest';
import type { PoolClient } from 'pg';
import { Access } from './access';
import { Audit } from './audit';
import { People } from './clients/people';
import { Clock } from './clock';
import { Departures } from './departures';
import { Profiles } from './profiles';
import { Reader } from './reader/reader.service';
import { type Role, Roles } from './roles';
import { idOfUrn } from './urns';

export const INBOUND_DURABLE = 'expenses-inbound';

/**
 * What Expenses follows from the other apps:
 *  - People: `employee.joined` makes the profile, `employee.updated` re-reads the record (the manager changed:
 *    the reports waiting go to the new approver at once, R-041), `employee.left` records the last day;
 *  - ID: `team.approles.changed` and `team.member.added | removed` give the accountant and finance roles,
 *    `user.created` links an account to the profile of its employee;
 *  - Drive: `file.text.extracted` is the text of a receipt's photo, read by the rules.
 */
@Injectable()
export class InboundConsumers implements OnModuleInit {
  private readonly log = new Logger('Consumers');

  constructor(
    private readonly events: Events,
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly profiles: Profiles,
    private readonly people: People,
    private readonly roles: Roles,
    private readonly reader: Reader,
    private readonly access: Access,
    private readonly audit: Audit,
    private readonly departures: Departures,
    private readonly clock: Clock,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.events.subscribe({
      durable: INBOUND_DURABLE,
      subjects: [
        'app.tunako.people.employee.joined',
        'app.tunako.people.employee.updated',
        'app.tunako.people.employee.left',
        'app.tunako.id.team.approles.changed',
        'app.tunako.id.team.member.added',
        'app.tunako.id.team.member.removed',
        'app.tunako.id.user.created',
        'app.tunako.drive.file.text.extracted',
      ],
      handler: (e, tx) => this.handle(e, tx),
    });
    // Roles written before a restart are re-applied: OpenFGA may have been reseeded, the tables are the truth.
    await this.roles.recompute().catch((e) => this.log.warn(`roles not re-applied: ${e.message}`));
    await this.access.reconcile().catch((e) => this.log.warn(`tuples not re-applied: ${e.message}`));
  }

  async handle(event: TunakoEvent, tx: PoolClient): Promise<void> {
    const d = event.data as never;
    switch (event.type) {
      case 'app.tunako.people.employee.joined':
        return this.joined(d, tx);
      case 'app.tunako.people.employee.updated':
        return this.updated(d, tx);
      case 'app.tunako.people.employee.left':
        return this.left(d, tx);
      case 'app.tunako.id.team.approles.changed':
        return this.approles(d);
      case 'app.tunako.id.team.member.added': {
        const m = d as EventData<'app.tunako.id.team.member.added'>;
        return this.roles.memberChanged(m.teamUrn, m.userId, true);
      }
      case 'app.tunako.id.team.member.removed': {
        const m = d as EventData<'app.tunako.id.team.member.removed'>;
        return this.roles.memberChanged(m.teamUrn, m.userId, false);
      }
      case 'app.tunako.id.user.created': {
        const u = d as EventData<'app.tunako.id.user.created'>;
        if (u.employeeUrn)
          await tx.query('UPDATE profiles SET user_id = $2 WHERE employee_urn = $1 AND user_id IS NULL', [
            u.employeeUrn,
            u.userId,
          ]);
        return;
      }
      case 'app.tunako.drive.file.text.extracted':
        return this.text(d);
      default:
        return;
    }
  }

  /** An arrival: the profile (approver from People), and the news to People (`lifecycle.reported`). */
  private async joined(d: EventData<'app.tunako.people.employee.joined'>, tx: PoolClient): Promise<void> {
    let failure: string | null = null;
    try {
      const managerUser = await this.profiles.resolveManager(d.managerId ?? null);
      await this.profiles.upsertFromPeople(tx, {
        employeeUrn: d.employeeUrn,
        userId: d.userId,
        name: d.name,
        jobTitle: d.jobTitle,
        managerEmployeeId: d.managerId ?? null,
        startDate: d.startDate,
        endDate: d.endDate ?? null,
      });
      await tx.query('UPDATE profiles SET manager_user_id = $2 WHERE employee_urn = $1', [
        d.employeeUrn,
        managerUser,
      ]);
    } catch (err) {
      failure = (err as Error).message;
    }
    await this.outbox.add(tx, 'app.tunako.expenses.lifecycle.reported', d.employeeUrn, {
      employeeUrn: d.employeeUrn,
      phase: 'arrival',
      status: failure ? 'failed' : 'done',
      reason: failure,
      refs: [],
    });
  }

  /** People tells which fields changed; the record itself is read from People. A manager change moves the waiting reports. */
  private async updated(d: EventData<'app.tunako.people.employee.updated'>, tx: PoolClient): Promise<void> {
    const p = (
      await tx.query<{ id: string; user_id: string | null; manager_user_id: string | null }>(
        'SELECT id, user_id, manager_user_id FROM profiles WHERE employee_urn = $1',
        [d.employeeUrn],
      )
    ).rows[0];
    const rec = await this.people.employee(idOfUrn(d.employeeUrn));
    if (!rec) return; // People does not answer: the next update re-reads it
    const managerUser = await this.profiles.resolveManager(rec.managerId ?? null);
    if (!p) {
      await this.profiles.upsertFromPeople(tx, {
        employeeUrn: d.employeeUrn,
        userId: rec.userId,
        name: rec.name,
        jobTitle: rec.jobTitle,
        managerEmployeeId: rec.managerId ?? null,
        startDate: rec.startDate,
        endDate: rec.endDate,
      });
      await tx.query('UPDATE profiles SET manager_user_id = $2 WHERE employee_urn = $1', [
        d.employeeUrn,
        managerUser,
      ]);
      return;
    }
    await tx.query(
      `UPDATE profiles SET name = $2, job_title = coalesce($3, job_title), manager_employee_id = $4, manager_user_id = $5,
         user_id = coalesce(user_id, $6), ends_on = coalesce($7, ends_on) WHERE id = $1`,
      [
        p.id,
        rec.name,
        rec.jobTitle ?? null,
        rec.managerId ?? null,
        managerUser,
        rec.userId ?? null,
        rec.endDate ?? null,
      ],
    );
    if (d.changed.includes('managerId') && p.user_id && managerUser !== p.manager_user_id)
      await this.reroute(tx, p.id);
  }

  /** The manager changed: every report of the person that is not decided yet goes to the new approver (R-041). */
  private async reroute(tx: PoolClient, profileId: string): Promise<void> {
    const profile = (await tx.query('SELECT * FROM profiles WHERE id = $1', [profileId])).rows[0];
    const approver = await this.profiles.approverOf(profile, tx);
    if (!approver.userId) return;
    const { rows } = await tx.query<{
      id: string;
      approver_id: string | null;
      owner_id: string;
      state: string;
    }>(
      "SELECT id, approver_id, owner_id, state FROM reports WHERE owner_id = $1 AND state IN ('draft', 'submitted', 'changes_requested') AND approver_id IS DISTINCT FROM $2",
      [profile.user_id, approver.userId],
    );
    for (const r of rows) {
      await tx.query(
        'UPDATE reports SET approver_id = $2, approver_name = $3, updated_at = now() WHERE id = $1',
        [r.id, approver.userId, approver.name],
      );
      await this.audit.history(tx, r.id, 'created', 'system', {
        approverChanged: { from: r.approver_id, to: approver.userId },
      });
      await this.audit.log(tx, 'report.approver-changed', 'system', null, {
        reportId: r.id,
        from: r.approver_id,
        to: approver.userId,
      });
    }
    // OpenFGA is not in the transaction: the new tuples are written once the handler returns (and healed at boot).
    queueMicrotask(() => {
      void (async () => {
        for (const r of rows) {
          if (r.approver_id)
            await this.access.remove([
              { user: `user:${r.approver_id}`, relation: 'approver', object: `report:${r.id}` },
            ]);
          await this.access.write([
            { user: `user:${approver.userId}`, relation: 'approver', object: `report:${r.id}` },
          ]);
        }
      })();
    });
  }

  /** A departure is recorded: no new expense after the last day; the settlement runs on that day (and now if past). */
  private async left(d: EventData<'app.tunako.people.employee.left'>, tx: PoolClient): Promise<void> {
    await tx.query(
      'UPDATE profiles SET ends_on = $2, user_id = coalesce(user_id, $3) WHERE employee_urn = $1',
      [d.employeeUrn, d.endDate, d.userId],
    );
    // The last day is today or past: settle now, but once the inbox transaction has committed. `run()` reads the profile
    // this handler has just written, from another connection: started in a microtask it can run first and find nothing,
    // and the leaver would wait for the hourly job.
    if (d.endDate <= this.clock.today())
      setTimeout(() => void this.departures.run().catch((e) => this.log.warn(e.message)), 1_000).unref();
  }

  private async approles(d: EventData<'app.tunako.id.team.approles.changed'>): Promise<void> {
    const roles = d.appRoles
      .filter((r) => r.app === 'expenses' && (r.role === 'accountant' || r.role === 'finance'))
      .map((r) => r.role as Role);
    await this.roles.setTeamRoles(d.teamUrn, [...new Set(roles)]);
  }

  private async text(d: EventData<'app.tunako.drive.file.text.extracted'>): Promise<void> {
    const r = (
      await this.db.query<{ id: string; reading: { status: string } }>(
        'SELECT id, reading FROM receipts WHERE file_urn = $1',
        [d.fileUrn],
      )
    ).rows[0];
    if (!r || r.reading.status === 'read') return;
    await this.reader.apply(r.id, d.textContent);
  }
}
