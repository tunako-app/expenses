import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG, receiptForm, startExpenses, type TestExpenses } from './helpers';

let t: TestExpenses;
let cat: any;

beforeAll(async () => {
  t = await startExpenses();
  await t.hire('sofia', 'Sofia Lambert');
  await t.hire('camille', 'Camille Roux', { manager: 'sofia' });
  await t.hire('thomas', 'Thomas Girard', { manager: 'sofia' });
  await t.seedOrg([], { accountant: ['marion'], finance: ['fin'] });
  t.clock.freeze('2026-12-12T10:00:00Z');
  cat = ((await t.get('camille', '/api/categories')).body as any[]).find((c) => c.name === 'Transport');
});
afterAll(async () => t.stop());

async function report(
  user: string,
  date: string,
  amount = 40,
  o: { submit?: boolean; approve?: boolean; title?: string; rebill?: object } = {},
) {
  const rc = (await t.call(user, 'POST', '/api/receipts', receiptForm(PNG, `${date}.png`))).body.id;
  const e = (
    await t.post(user, '/api/expenses', {
      date,
      merchant: `SNCF ${date}`,
      categoryId: cat.id,
      amount: { amount, currency: 'EUR' },
      paymentMeans: 'employee_advance',
      receiptIds: [rc],
      ...(o.rebill ? { rebill: o.rebill } : {}),
    })
  ).body;
  const r = (await t.post(user, '/api/reports', { expenseIds: [e.id], title: o.title })).body;
  if (o.submit !== false) await t.post(user, `/api/reports/${r.id}/submit`);
  if (o.approve) await t.post('sofia', `/api/reports/${r.id}/approve`);
  return { ...r, expense: e };
}

describe('periods, closing and exports', () => {
  let nov: any;
  let novPending: any;
  let octDraft: any;

  it('lists the periods with their state and what blocks the closing', async () => {
    nov = await report('camille', '2026-11-05', 48.2, { approve: true, title: 'Frais de novembre' });
    novPending = await report('thomas', '2026-11-20', 76.4, { title: 'Frais de novembre T' });
    octDraft = await report('camille', '2026-10-10', 10, { submit: false, title: 'Brouillon octobre' });
    const periods = (await t.get('marion', '/api/periods')).body;
    expect(periods.map((p: any) => [p.period, p.state])).toEqual([
      ['2026-12', 'open'],
      ['2026-11', 'to_close'],
      ['2026-10', 'to_close'],
    ]);
    const p = periods.find((x: any) => x.period === '2026-11');
    expect(p).toMatchObject({
      closable: false,
      blockedBy: { submittedReports: 1 },
      expenseCount: 2,
      total: 124.6,
    });
    expect(p.reports).toMatchObject({ total: 2, submitted: 1, approved: 1 });
    expect(periods.find((x: any) => x.period === '2026-12').vatRecoverable).toBeNull();
    expect((await t.get('camille', '/api/periods')).status).toBe(403);
    expect((await t.get('fin', '/api/periods')).status).toBe(200);
    expect((await t.get('marion', '/api/periods/2026-09')).status).toBe(404);
    const detail = (await t.get('marion', '/api/periods/2026-11')).body;
    expect(detail.items.map((r: any) => r.ownerName).sort()).toEqual(['Camille Roux', 'Thomas Girard']);
    expect((await t.get('marion', '/api/accounting/summary')).body).toMatchObject({
      toCheck: 1,
      toReimburse: { count: 1, total: 48.2 },
      periods: { open: 1, toClose: 2, closed: 0 },
    });
  });

  it('refuses to close a period while one of its reports is still submitted, and says which', async () => {
    const r = await t.post('marion', '/api/periods/2026-11/close');
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      code: 'submitted-reports',
      reports: [{ id: novPending.id, title: 'Frais de novembre T', ownerName: 'Thomas Girard', total: 76.4 }],
    });
    expect((await t.post('camille', '/api/periods/2026-11/close')).status).toBe(403);
    expect((await t.get('marion', '/api/periods')).body.find((p: any) => p.period === '2026-11').state).toBe(
      'to_close',
    );
  });

  it('exports a provisional CSV in Drive: one line per expense, a BOM, the delimiter and decimal of the settings', async () => {
    const pre = (await t.get('marion', '/api/exports/preview?period=2026-11')).body;
    expect(pre).toMatchObject({
      provisional: true,
      lineCount: 2,
      total: 124.6,
      currency: 'EUR',
      destination: 'Comptabilité / Exports / 2026-11',
    });
    expect(pre.lines[0]).toMatchObject({
      date: '2026-11-05',
      employee: 'Camille Roux',
      merchant: 'SNCF 2026-11-05',
      category: 'Transport',
      accountCode: '6251',
      amountInclTax: 48.2,
      vat: 4.38,
      amountExclTax: 43.82,
      paymentMeans: 'employee_advance',
      rebillable: false,
    });
    expect((await t.post('fin', '/api/exports', { period: '2026-11' })).status).toBe(403);
    const ex = await t.post('marion', '/api/exports', { period: '2026-11' });
    expect(ex.status).toBe(201);
    expect(ex.body).toMatchObject({
      period: '2026-11',
      format: 'csv',
      lineCount: 2,
      provisional: true,
      fileName: 'comptabilite-2026-11.csv',
      createdBy: 'marion',
    });
    const file = [...t.drive.files.values()].find((f) => f.urn === ex.body.fileUrn);
    expect(file?.actAs).toBe('marion');
    const csv = file?.bytes.toString('utf8') ?? '';
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(
      'Date;Salarié;Fournisseur;Catégorie;Compte;HT;TVA;TTC;Moyen de paiement;Refacturable;Justificatif',
    );
    expect(lines[1]).toMatch(
      /^2026-11-05;Camille Roux;SNCF 2026-11-05;Transport;6251;43,82;4,38;48,20;Avance du salarié;Non;http/,
    );
    const folders = [...t.drive.folders.values()].map((f) => f.name);
    expect(folders).toContain('Comptabilité');
    expect(folders).toContain('Exports');
    const second = (await t.post('marion', '/api/exports', { period: '2026-11' })).body;
    expect(second.fileName).toBe('comptabilite-2026-11-2.csv');
    expect((await t.get('fin', '/api/exports')).body.items).toHaveLength(2);
    expect((await t.post('marion', '/api/exports', { period: '2026-05' })).status).toBe(404);
    t.drive.fake.offline = true;
    expect((await t.post('marion', '/api/exports', { period: '2026-11' })).status).toBe(423);
    t.drive.fake.offline = false;
  });

  it('closes once the report is decided: reimbursed ones close, approved stay, drafts move to the next open period', async () => {
    await t.post('sofia', `/api/reports/${novPending.id}/refuse`, { reason: 'Non' });
    await t.post('marion', `/api/reports/${nov.id}/validate-receipts`);
    // a report reimbursed before the close becomes closed with the period
    const reimbursed = await report('thomas', '2026-11-25', 30, { approve: true, title: 'Remboursée' });
    await t.post('marion', `/api/reports/${reimbursed.id}/reimburse`, { reimbursedOn: '2026-12-01' });
    const draftNov = await report('thomas', '2026-11-28', 12, { submit: false, title: 'Brouillon novembre' });
    const back = await report('camille', '2026-11-29', 14, { title: 'À compléter' });
    await t.post('sofia', `/api/reports/${back.id}/request-changes`, { reason: 'Reçu' });

    const closed = await t.post('marion', '/api/periods/2026-11/close');
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({
      period: '2026-11',
      state: 'closed',
      closedBy: 'marion',
      movedToNext: 2,
    });
    const state = async (id: string) => (await t.get('marion', `/api/reports/${id}`)).body;
    expect(await state(reimbursed.id)).toMatchObject({ state: 'closed', locked: true });
    expect(await state(nov.id)).toMatchObject({ state: 'approved', locked: true });
    expect(await state(draftNov.id)).toMatchObject({ state: 'draft', period: '2026-12', locked: false });
    expect(await state(back.id)).toMatchObject({ state: 'changes_requested', period: '2026-12' });
    expect((await t.post('marion', '/api/periods/2026-11/close')).status).toBe(200);
    expect(
      (await t.get('marion', `/api/reports/${draftNov.id}/history`)).body.map((h: any) => h.type),
    ).toContain('moved-to-period');
    expect((await t.outbox()).some((e) => e.type === 'app.tunako.expenses.report.reimbursed')).toBe(true);
    // the final export of the closed period is not provisional
    expect((await t.post('marion', '/api/exports', { period: '2026-11' })).body.provisional).toBe(false);
  });

  it('locks a closed period: no change of a category, no new rate, still reimbursable (then closed)', async () => {
    expect(
      (await t.patch('marion', `/api/expenses/${nov.expense.id}`, { accountCode: '9999' })).body.code,
    ).toBe('period-closed');
    expect((await t.patch('camille', `/api/expenses/${nov.expense.id}`, { comment: 'x' })).status).toBe(409);
    expect(
      (await t.put('marion', '/api/admin/fx-rates', [{ currency: 'CHF', date: '2026-11-18', rate: 1.1 }]))
        .status,
    ).toBe(400);
    expect(
      (await t.put('marion', `/api/expenses/${nov.expense.id}/receipt-check`, { status: 'ok' })).status,
    ).toBe(409);
    const r = await t.post('marion', `/api/reports/${nov.id}/reimburse`, { reimbursedOn: '2026-12-10' });
    expect(r.body.state).toBe('closed');
    expect(r.body.reimbursedOn).toBe('2026-12-10');
    // a new report cannot land in the closed month
    const e = (
      await t.post('camille', '/api/expenses', {
        date: '2026-11-30',
        merchant: 'Tard',
        categoryId: cat.id,
        amount: { amount: 5, currency: 'EUR' },
        paymentMeans: 'employee_advance',
      })
    ).body;
    expect((await t.post('camille', '/api/reports', { expenseIds: [e.id], period: '2026-11' })).status).toBe(
      400,
    );
    expect((await t.post('camille', '/api/reports', { expenseIds: [e.id] })).body.period).toBe('2026-12');
    expect(octDraft.state).toBe('draft');
  });

  it('keeps a journal of it all, and refuses a future period', async () => {
    const types = (await t.get('marion', '/api/admin/audit?limit=200')).body.items.map((a: any) => a.type);
    for (const x of [
      'report.submitted',
      'report.approved',
      'report.refused',
      'period.closed',
      'export.created',
      'report.reimbursed',
    ])
      expect(types).toContain(x);
    expect((await t.get('camille', '/api/admin/audit')).status).toBe(403);
    expect((await t.post('marion', '/api/periods/2027-03/close')).status).toBe(400);
  });
});
