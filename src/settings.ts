import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Apps, Db } from '@tunako/nest';
import { Audit } from './audit';
import { type Reimbursement } from './money';
import { asBody, type Body, bad, bool, fail, newId, num, oneOf, type Queryable, str } from './util';

export interface AdminSettings {
  policy: { receiptRequired: boolean; capReasonRequired: boolean; warnBeforeSubmit: boolean };
  reimbursement: Reimbursement;
  baseCurrency: string;
  currencies: string[];
  fxSource: 'manual' | 'ecb';
  receiptReading: { local: true; ai: boolean };
  defaultApproverId: string | null;
  retentionYears: number;
  csv: { delimiter: ';' | ','; decimalSeparator: ',' | '.' };
}

export const DEFAULT_SETTINGS: AdminSettings = {
  policy: { receiptRequired: true, capReasonRequired: true, warnBeforeSubmit: true },
  reimbursement: { day: 15, monthsAfter: 1 },
  baseCurrency: 'EUR',
  currencies: [],
  fxSource: 'manual',
  receiptReading: { local: true, ai: false },
  defaultApproverId: null,
  retentionYears: 10,
  csv: { delimiter: ';', decimalSeparator: ',' },
};

// A starter list so a new organization can enter its first expense. The accounts are placeholders of a French
// chart (the organization's accountant edits them in Réglages): no rule of any country is built in.
const STARTER_CATEGORIES = [
  { name: 'Repas', account: '6256', vat: 10 },
  { name: 'Transport', account: '6251', vat: 10 },
  { name: 'Hébergement', account: '6256', vat: 10 },
  { name: 'Fournitures', account: '6063', vat: 20 },
  { name: 'Logiciel', account: '6135', vat: 20 },
];

const CURRENCY = /^[A-Z]{3}$/;

/** The AdminSettings document, one row. Reads merge over the defaults so a new setting never breaks an old row. */
@Injectable()
export class Settings implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly apps: Apps,
    private readonly audit: Audit,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.db.ready();
    await this.db.query('INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [
      JSON.stringify(DEFAULT_SETTINGS),
    ]);
    const { rows } = await this.db.query('SELECT 1 FROM categories LIMIT 1');
    if (rows.length === 0) {
      let position = 0;
      for (const c of STARTER_CATEGORIES)
        await this.db.query(
          'INSERT INTO categories (id, name, account_code, vat_rate_percent, position) VALUES ($1, $2, $3, $4, $5)',
          [newId(), c.name, c.account, c.vat, position++],
        );
    }
  }

  async get(q: Queryable = this.db): Promise<AdminSettings> {
    const { rows } = await q.query<{ data: Partial<AdminSettings> }>(
      'SELECT data FROM settings WHERE id = 1',
    );
    const d = rows[0]?.data ?? {};
    return {
      ...DEFAULT_SETTINGS,
      ...d,
      policy: { ...DEFAULT_SETTINGS.policy, ...d.policy },
      reimbursement: { ...DEFAULT_SETTINGS.reimbursement, ...d.reimbursement },
      receiptReading: { local: true, ai: d.receiptReading?.ai ?? false },
      csv: { ...DEFAULT_SETTINGS.csv, ...d.csv },
    };
  }

  async put(actorId: string, raw: unknown): Promise<AdminSettings> {
    const b = asBody(raw);
    const old = await this.get();
    const policy = asBody(b.policy ?? {});
    const reimb = asBody(b.reimbursement ?? {});
    const csv = asBody(b.csv ?? {});
    const reading = asBody(b.receiptReading ?? {});
    const day = reimb.day === undefined ? old.reimbursement.day : reimb.day;
    if (day !== 'last' && !(Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 28))
      bad('reimbursement.day must be 1 to 28 or last');
    const monthsAfter = num(reimb, 'monthsAfter') ?? old.reimbursement.monthsAfter;
    if (!Number.isInteger(monthsAfter) || monthsAfter < 0 || monthsAfter > 3)
      bad('monthsAfter must be 0 to 3');
    const baseCurrency = str(b, 'baseCurrency') ?? old.baseCurrency;
    const currencies = Array.isArray(b.currencies) ? (b.currencies as unknown[]) : old.currencies;
    if (!CURRENCY.test(baseCurrency) || currencies.some((c) => typeof c !== 'string' || !CURRENCY.test(c)))
      bad('currencies are ISO 4217 codes');
    if (currencies.includes(baseCurrency)) bad('the base currency is not an accepted foreign currency');
    const retentionYears = num(b, 'retentionYears') ?? old.retentionYears;
    if (!Number.isInteger(retentionYears) || retentionYears < 1 || retentionYears > 30)
      bad('retention is 1 to 30 years');
    const ai = bool(reading, 'ai') ?? old.receiptReading.ai;
    if (ai && !this.apps.isEnabled('ai')) fail(422, 'ai-not-enabled');
    const next: AdminSettings = {
      policy: {
        receiptRequired: bool(policy, 'receiptRequired') ?? old.policy.receiptRequired,
        capReasonRequired: bool(policy, 'capReasonRequired') ?? old.policy.capReasonRequired,
        warnBeforeSubmit: bool(policy, 'warnBeforeSubmit') ?? old.policy.warnBeforeSubmit,
      },
      reimbursement: { day: day as Reimbursement['day'], monthsAfter },
      baseCurrency,
      currencies: [...new Set(currencies as string[])],
      fxSource: oneOf(b, 'fxSource', ['manual', 'ecb']) ?? old.fxSource,
      receiptReading: { local: true, ai },
      defaultApproverId:
        'defaultApproverId' in b ? ((b.defaultApproverId as string | null) ?? null) : old.defaultApproverId,
      retentionYears,
      csv: {
        delimiter: oneOf(csv as Body, 'delimiter', [';', ',']) ?? old.csv.delimiter,
        decimalSeparator: oneOf(csv as Body, 'decimalSeparator', [',', '.']) ?? old.csv.decimalSeparator,
      },
    };
    await this.db.tx(async (tx) => {
      await tx.query('UPDATE settings SET data = $1, updated_at = now() WHERE id = 1', [
        JSON.stringify(next),
      ]);
      await this.audit.log(tx, 'settings.changed', actorId, null, { old, new: next });
    });
    return next;
  }
}
