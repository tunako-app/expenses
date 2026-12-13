import { Injectable } from '@nestjs/common';
import { Apps, Db } from '@tunako/nest';
import { Audit } from './audit';
import { Categories } from './categories';
import { People } from './clients/people';
import { Clock } from './clock';
import { type Cap } from './money';
import { Settings } from './settings';
import { asBody, bad, cursorOf, forbidden, missing, n, newId, offsetOf, type Queryable } from './util';

export interface ProfileRow {
  id: string;
  employee_urn: string;
  user_id: string | null;
  name: string;
  job_title: string | null;
  manager_employee_id: string | null;
  manager_user_id: string | null;
  approver_override_id: string | null;
  cap_overrides: Array<{ categoryId: string; cap: Cap | null }>;
  starts_on: string | null;
  ends_on: string | null;
}

export type Approver = {
  userId: string | null;
  name: string | null;
  source: 'people' | 'override' | 'default' | 'none';
};

/**
 * Expense profiles: one per employee, made from People at arrival (`employee.joined`). The approver is the manager
 * of People, or the profile's override, or the admin's default for somebody with no manager; nobody approves their
 * own report. Departures: `ends_on` is the last day, after it new expenses and reports are refused.
 */
@Injectable()
export class Profiles {
  constructor(
    private readonly db: Db,
    private readonly people: People,
    private readonly settings: Settings,
    private readonly categories: Categories,
    private readonly audit: Audit,
    private readonly clock: Clock,
    private readonly apps: Apps,
  ) {}

  byUser = async (userId: string, q: Queryable = this.db): Promise<ProfileRow | null> =>
    (await q.query<ProfileRow>('SELECT * FROM profiles WHERE user_id = $1', [userId])).rows[0] ?? null;

  /** The profile of the caller, or a refusal: expenses are for people who have one (an external has none). */
  async require(userId: string): Promise<ProfileRow> {
    return (await this.byUser(userId)) ?? forbidden('no expense profile');
  }

  /** After the last day nothing new is accepted (409 `employee-left`). */
  hasLeft(p: ProfileRow): boolean {
    return p.ends_on !== null && this.clock.today() > p.ends_on;
  }

  situation(p: ProfileRow): 'active' | 'leaving' | 'left' {
    if (!p.ends_on) return 'active';
    return this.clock.today() > p.ends_on ? 'left' : 'leaving';
  }

  async approverOf(p: ProfileRow, q: Queryable = this.db): Promise<Approver> {
    const name = async (id: string | null) =>
      id
        ? ((await q.query<{ name: string }>('SELECT name FROM profiles WHERE user_id = $1', [id])).rows[0]
            ?.name ?? id)
        : null;
    if (p.approver_override_id && p.approver_override_id !== p.user_id)
      return { userId: p.approver_override_id, name: await name(p.approver_override_id), source: 'override' };
    if (p.manager_user_id && p.manager_user_id !== p.user_id)
      return { userId: p.manager_user_id, name: await name(p.manager_user_id), source: 'people' };
    const def = (await this.settings.get(q)).defaultApproverId;
    if (def && def !== p.user_id) return { userId: def, name: await name(def), source: 'default' };
    return { userId: null, name: null, source: 'none' };
  }

  /** Somebody reports to the caller (their profile's approver is the caller), or the caller is an override. */
  async isApprover(userId: string): Promise<boolean> {
    const { rows } = await this.db.query(
      'SELECT 1 FROM profiles WHERE (manager_user_id = $1 OR approver_override_id = $1) AND user_id IS DISTINCT FROM $1 LIMIT 1',
      [userId],
    );
    if (rows.length) return true;
    return (await this.settings.get()).defaultApproverId === userId;
  }

  /** The effective cap of a category for this person: their own override replaces the policy's. */
  async capFor(p: ProfileRow, categoryId: string): Promise<Cap | null> {
    const own = p.cap_overrides.find((o) => o.categoryId === categoryId);
    if (own) return own.cap;
    const cat = await this.categories.row(categoryId);
    return cat && cat.cap_amount !== null && cat.cap_unit
      ? { amount: n(cat.cap_amount), unit: cat.cap_unit }
      : null;
  }

  /** What the company still owes the person: approved reports not yet reimbursed, and submitted ones (R-024). */
  async balance(userId: string): Promise<{ amount: number; currency: string; reports: number }> {
    const { rows } = await this.db.query<{ amount: string; reports: number }>(
      `SELECT coalesce(sum(e.amount_base), 0) AS amount, count(DISTINCT r.id)::int AS reports
         FROM reports r JOIN expenses e ON e.report_id = r.id
        WHERE r.owner_id = $1 AND r.state IN ('submitted', 'approved') AND e.payment_means = 'employee_advance'`,
      [userId],
    );
    return {
      amount: n(rows[0].amount),
      currency: (await this.settings.get()).baseCurrency,
      reports: rows[0].reports,
    };
  }

  async view(p: ProfileRow, withBalance = false) {
    const approver = await this.approverOf(p);
    return {
      userId: p.user_id as string,
      employeeUrn: p.employee_urn,
      name: p.name,
      jobTitle: p.job_title,
      approver,
      capOverrides: p.cap_overrides,
      situation: this.situation(p),
      endsOn: p.ends_on,
      ...(withBalance && p.user_id ? { balance: await this.balance(p.user_id) } : {}),
    };
  }

  async list(opts: { q?: string; situation?: string; limit?: number; cursor?: string }) {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const offset = offsetOf(opts.cursor);
    const where = ['user_id IS NOT NULL'];
    const vals: unknown[] = [];
    if (opts.q) {
      vals.push(`%${opts.q.toLowerCase()}%`);
      where.push(`lower(name) LIKE $${vals.length}`);
    }
    const { rows } = await this.db.query<ProfileRow>(
      `SELECT * FROM profiles WHERE ${where.join(' AND ')} ORDER BY lower(name), id`,
      vals,
    );
    const filtered = rows.filter((p) => !opts.situation || this.situation(p) === opts.situation);
    const page = filtered.slice(offset, offset + limit);
    return {
      items: await Promise.all(page.map((p) => this.view(p))),
      nextCursor: offset + limit < filtered.length ? cursorOf(offset + limit) : null,
    };
  }

  async get(userId: string) {
    const p = await this.byUser(userId);
    if (!p) return missing('no profile');
    return this.view(p, true);
  }

  async set(actorId: string, userId: string, raw: unknown) {
    const p = await this.byUser(userId);
    if (!p) return missing('no profile');
    const b = asBody(raw);
    let approver = p.approver_override_id;
    let caps = p.cap_overrides;
    if ('approverId' in b) {
      approver = (b.approverId as string | null) ?? null;
      if (approver === userId) bad('nobody approves their own reports');
    }
    if (Array.isArray(b.capOverrides)) {
      caps = [];
      for (const o of b.capOverrides as unknown[]) {
        const ob = asBody(o);
        if (!(await this.categories.row(String(ob.categoryId)))) bad('unknown category');
        const cap = ob.cap === null || ob.cap === undefined ? null : (asBody(ob.cap) as unknown as Cap);
        if (cap && !(cap.amount > 0 && ['expense', 'night', 'guest', 'day'].includes(cap.unit)))
          bad('invalid cap');
        caps.push({ categoryId: String(ob.categoryId), cap });
      }
    }
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE profiles SET approver_override_id = $1, cap_overrides = $2 WHERE id = $3', [
        approver,
        JSON.stringify(caps),
        p.id,
      ]);
      await this.audit.log(tx, 'profile.changed', actorId, p.employee_urn, {
        userId,
        old: { approverId: p.approver_override_id, capOverrides: p.cap_overrides },
        new: { approverId: approver, capOverrides: caps },
      });
    });
    return this.view((await this.byUser(userId)) as ProfileRow, true);
  }

  // ---- what the People and ID events do (consumers.ts) ----

  /** Arrival or update: the profile follows People. Idempotent per `employeeUrn`. */
  async upsertFromPeople(
    q: Queryable,
    e: {
      employeeUrn: string;
      userId?: string | null;
      name: string;
      jobTitle?: string | null;
      managerEmployeeId?: string | null;
      startDate?: string | null;
      endDate?: string | null;
    },
  ): Promise<void> {
    await q.query(
      `INSERT INTO profiles (id, employee_urn, user_id, name, job_title, manager_employee_id, starts_on, ends_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (employee_urn) DO UPDATE SET
         user_id = coalesce(EXCLUDED.user_id, profiles.user_id), name = EXCLUDED.name,
         job_title = coalesce(EXCLUDED.job_title, profiles.job_title),
         manager_employee_id = EXCLUDED.manager_employee_id,
         starts_on = coalesce(EXCLUDED.starts_on, profiles.starts_on),
         ends_on = coalesce(EXCLUDED.ends_on, profiles.ends_on)`,
      [
        newId(),
        e.employeeUrn,
        e.userId ?? null,
        e.name,
        e.jobTitle ?? null,
        e.managerEmployeeId ?? null,
        e.startDate ?? null,
        e.endDate ?? null,
      ],
    );
  }

  /** The user behind a manager's employee id, asked of People (the event only carries the employee id). */
  async resolveManager(employeeId: string | null): Promise<string | null> {
    if (!employeeId) return null;
    const known = await this.db.query<{ user_id: string | null }>(
      'SELECT user_id FROM profiles WHERE employee_urn LIKE $1 AND user_id IS NOT NULL',
      [`%:${employeeId}`],
    );
    if (known.rows[0]?.user_id) return known.rows[0].user_id;
    return (await this.people.employee(employeeId))?.userId ?? null;
  }

  enabled = () => this.apps.isEnabled('expenses');
}
