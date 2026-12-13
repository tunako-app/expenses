import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Audit } from './audit';
import type { Cap } from './money';
import { asBody, type Body, bad, bool, conflict, has, missing, n, newId, num, oneOf, str } from './util';

export interface CategoryRow {
  id: string;
  name: string;
  account_code: string;
  vat_rate_percent: string;
  vat_recoverable: boolean;
  cap_amount: string | null;
  cap_unit: Cap['unit'] | null;
  prior_approval: boolean;
  units: 'none' | 'nights' | 'guests';
  active: boolean;
  position: number;
}

export interface Category {
  id: string;
  name: string;
  accountCode: string;
  vatRatePercent: number;
  vatRecoverable: boolean;
  cap: Cap | null;
  priorApproval: boolean;
  active: boolean;
  position: number;
  units: 'none' | 'nights' | 'guests';
}

export const toCategory = (r: CategoryRow): Category => ({
  id: r.id,
  name: r.name,
  accountCode: r.account_code,
  vatRatePercent: n(r.vat_rate_percent),
  vatRecoverable: r.vat_recoverable,
  cap: r.cap_amount === null || r.cap_unit === null ? null : { amount: n(r.cap_amount), unit: r.cap_unit },
  priorApproval: r.prior_approval,
  active: r.active,
  position: r.position,
  units: r.units,
});

function capOf(raw: unknown): Cap | null {
  if (raw === null) return null;
  const c = asBody(raw);
  const amount = num(c, 'amount', true) as number;
  const unit = oneOf(c, 'unit', ['expense', 'night', 'guest', 'day'], true);
  if (amount <= 0 || !unit) bad('a cap needs an amount above 0 and a unit');
  return { amount, unit };
}

function vatOf(b: Body): number | undefined {
  const v = num(b, 'vatRatePercent');
  if (v !== undefined && (v < 0 || v > 100)) bad('vatRatePercent is 0 to 100');
  return v;
}

@Injectable()
export class Categories {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}

  async list(includeInactive: boolean): Promise<Category[]> {
    const { rows } = await this.db.query<CategoryRow>(
      `SELECT * FROM categories ${includeInactive ? '' : 'WHERE active'} ORDER BY position, name`,
    );
    return rows.map(toCategory);
  }

  async row(id: string): Promise<CategoryRow | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    return (await this.db.query<CategoryRow>('SELECT * FROM categories WHERE id = $1', [id])).rows[0] ?? null;
  }

  async create(actorId: string, raw: unknown): Promise<Category> {
    const b = asBody(raw);
    const name = str(b, 'name', true) as string;
    const cap = has(b, 'cap') ? capOf(b.cap) : null;
    const id = newId();
    const position =
      num(b, 'position') ?? (await this.db.query('SELECT count(*)::int AS c FROM categories')).rows[0].c;
    try {
      await this.db.tx(async (tx) => {
        await tx.query(
          `INSERT INTO categories (id, name, account_code, vat_rate_percent, vat_recoverable, cap_amount, cap_unit,
             prior_approval, units, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            id,
            name,
            str(b, 'accountCode', true),
            vatOf(b) ?? bad('vatRatePercent is required'),
            bool(b, 'vatRecoverable') ?? bad('vatRecoverable is required'),
            cap?.amount ?? null,
            cap?.unit ?? null,
            bool(b, 'priorApproval') ?? false,
            oneOf(b, 'units', ['none', 'nights', 'guests']) ?? 'none',
            position,
          ],
        );
        await this.audit.log(tx, 'category.created', actorId, null, { name });
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') conflict('a category of that name exists');
      throw err;
    }
    return toCategory((await this.row(id)) as CategoryRow);
  }

  async patch(actorId: string, id: string, raw: unknown): Promise<Category> {
    const old = await this.row(id);
    if (!old) return missing('unknown category');
    const b = asBody(raw);
    const cap = has(b, 'cap') ? capOf(b.cap) : undefined;
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if (b.name !== undefined) set('name', str(b, 'name', true));
    if (b.accountCode !== undefined) set('account_code', str(b, 'accountCode', true));
    if (b.vatRatePercent !== undefined) set('vat_rate_percent', vatOf(b));
    if (b.vatRecoverable !== undefined) set('vat_recoverable', bool(b, 'vatRecoverable'));
    if (cap !== undefined) {
      set('cap_amount', cap?.amount ?? null);
      set('cap_unit', cap?.unit ?? null);
    }
    if (b.priorApproval !== undefined) set('prior_approval', bool(b, 'priorApproval'));
    if (b.units !== undefined) set('units', oneOf(b, 'units', ['none', 'nights', 'guests']));
    if (b.active !== undefined) set('active', bool(b, 'active'));
    if (b.position !== undefined) set('position', num(b, 'position'));
    if (sets.length) {
      vals.push(id);
      try {
        await this.db.tx(async (tx) => {
          await tx.query(`UPDATE categories SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
          await this.audit.log(tx, 'category.changed', actorId, null, { id, old: toCategory(old), patch: b });
        });
      } catch (err) {
        if ((err as { code?: string }).code === '23505') conflict('a category of that name exists');
        throw err;
      }
    }
    return toCategory((await this.row(id)) as CategoryRow);
  }
}
