import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Departures } from '../src/departures';
import { PNG, receiptForm, startExpenses, type TestExpenses, waitFor } from './helpers';

let t: TestExpenses;
let cat: any;

beforeAll(async () => {
  t = await startExpenses();
  await t.hire('sofia', 'Sofia Lambert');
  await t.hire('paul', 'Paul Nouveau');
  await t.hire('camille', 'Camille Roux', { manager: 'sofia' });
  t.clock.freeze('2026-12-12T10:00:00Z');
  cat = ((await t.get('camille', '/api/categories')).body as any[])[0];
});
afterAll(async () => t.stop());

async function draft(user: string, title: string, submit = false) {
  const rc = (await t.call(user, 'POST', '/api/receipts', receiptForm(PNG, 'r.png'))).body.id;
  const e = (
    await t.post(user, '/api/expenses', {
      date: '2026-12-08',
      merchant: `M ${title}`,
      categoryId: cat.id,
      amount: { amount: 20, currency: 'EUR' },
      paymentMeans: 'employee_advance',
      receiptIds: [rc],
    })
  ).body;
  const r = (await t.post(user, '/api/reports', { expenseIds: [e.id], title })).body;
  if (submit) await t.post(user, `/api/reports/${r.id}/submit`);
  return r;
}

describe('roles from ID groups', () => {
  it('gives the accountant role to the members of a group, and takes it away when they leave', async () => {
    const team = 'urn:tunako:acme:id:team:compta';
    t.id.teams.set('compta', [{ id: 'marion', name: 'Marion Petit' }]);
    t.id.accounts.set('marion', { id: 'marion', name: 'Marion Petit', email: 'm@acme.test' });
    await t.publish('app.tunako.id.team.approles.changed', team, {
      teamUrn: team,
      appRoles: [
        { app: 'expenses', role: 'accountant' },
        { app: 'crm', role: 'admin' },
      ],
      refs: [],
    });
    await t.drained();
    await waitFor(async () => (await t.get('marion', '/api/config')).body.roles?.accountant === true);
    expect((await t.get('camille', '/api/admin/roles')).status).toBe(403);
    // a second member joins: the new one gets the right too
    t.id.teams.get('compta')?.push({ id: 'luc', name: 'Luc' });
    await t.publish('app.tunako.id.team.member.added', team, { teamUrn: team, userId: 'luc', refs: [] });
    await t.drained();
    expect((await t.get('luc', '/api/periods')).status).toBe(200);
    await t.publish('app.tunako.id.team.member.removed', team, { teamUrn: team, userId: 'luc', refs: [] });
    await t.drained();
    expect((await t.get('luc', '/api/periods')).status).toBe(403);
    const roles = (await t.get('marion', '/api/accounting/summary')).status;
    expect(roles).toBe(200);
    await t.seedOrg([], { admin: ['root2'] });
    const list = (await t.get('root2', '/api/admin/roles')).body;
    expect(list.find((r: any) => r.role === 'accountant').members.map((m: any) => m.userId)).toEqual([
      'marion',
    ]);
    // the group loses the role: its members lose the right
    await t.publish('app.tunako.id.team.approles.changed', team, { teamUrn: team, appRoles: [], refs: [] });
    await t.drained();
    expect((await t.get('marion', '/api/periods')).status).toBe(403);
  });
});

describe('a manager change in People', () => {
  it('moves the waiting reports to the new approver at once', async () => {
    const r = await draft('camille', 'En attente', true);
    expect((await t.get('sofia', `/api/reports/${r.id}`)).status).toBe(200);
    t.people.employees.set('e-camille', { ...t.people.employees.get('e-camille'), managerId: 'e-paul' });
    await t.publish('app.tunako.people.employee.updated', 'urn:tunako:acme:people:employee:e-camille', {
      employeeUrn: 'urn:tunako:acme:people:employee:e-camille',
      changed: ['managerId'],
      refs: [],
    });
    await t.drained();
    await waitFor(async () => (await t.get('paul', `/api/reports/${r.id}`)).status === 200);
    expect((await t.get('paul', `/api/reports/${r.id}`)).body).toMatchObject({
      approverId: 'paul',
      state: 'submitted',
    });
    expect((await t.get('sofia', `/api/reports/${r.id}`)).status).toBe(403);
    expect((await t.get('paul', '/api/todo')).body.count).toBe(1);
    expect((await t.post('sofia', `/api/reports/${r.id}/approve`)).status).toBe(403);
    expect((await t.post('paul', `/api/reports/${r.id}/approve`)).status).toBe(200);
    // and the next report goes to the new approver
    const next = await draft('camille', 'Suivante');
    expect(next.approverId).toBe('paul');
  });
});

describe('an immediate departure', () => {
  it('settles by itself once the event is committed: the draft is submitted and People is told', async () => {
    await t.hire('nadia', 'Nadia Roux', { manager: 'sofia' });
    const open = await draft('nadia', 'Brouillon du dernier jour');
    await t.call('nadia', 'POST', '/api/expenses', {
      date: '2026-12-09',
      merchant: 'Parking',
      categoryId: cat.id,
      amount: { amount: 4, currency: 'EUR' },
      paymentMeans: 'company_paid',
      reportId: open.id,
      receiptIds: [(await t.call('nadia', 'POST', '/api/receipts', receiptForm(PNG, 'p.png'))).body.id],
    });
    await t.publish('app.tunako.people.employee.left', 'urn:tunako:acme:people:employee:e-nadia', {
      employeeUrn: 'urn:tunako:acme:people:employee:e-nadia',
      userId: 'nadia',
      endDate: t.clock.today(),
      refs: [],
    });
    await waitFor(
      async () => (await t.get('nadia', `/api/reports/${open.id}`)).body.state === 'submitted',
      15_000,
    );
    // The report to People is written in its own transaction, after the drafts are submitted: wait for it too.
    const reported = async () =>
      (await t.outbox('app.tunako.expenses.lifecycle.reported')).filter(
        (e) => e.data.phase === 'departure' && e.data.employeeUrn.endsWith('e-nadia'),
      );
    await waitFor(async () => (await reported()).length > 0, 15_000);
    expect(await reported()).toHaveLength(1);
  });
});

describe('a departure', () => {
  it('blocks new expenses after the last day, submits the drafts with the mention départ and reports to People', async () => {
    await t.hire('julien', 'Julien Moreau', { manager: 'sofia' });
    const open = await draft('julien', 'Brouillon de départ');
    const loose = (
      await t.post('julien', '/api/expenses', {
        date: '2026-12-09',
        merchant: 'Café',
        categoryId: cat.id,
        amount: { amount: 3, currency: 'EUR' },
        paymentMeans: 'company_paid',
        receiptIds: [(await t.call('julien', 'POST', '/api/receipts', receiptForm(PNG, 'c.png'))).body.id],
      })
    ).body;
    // scheduled for the 31st: still active, shown as "leaving"
    await t.publish('app.tunako.people.employee.left', 'urn:tunako:acme:people:employee:e-julien', {
      employeeUrn: 'urn:tunako:acme:people:employee:e-julien',
      userId: 'julien',
      endDate: '2026-12-31',
      refs: [],
    });
    await t.drained();
    await t.seedOrg([], { admin: ['root2'], accountant: ['marion'] });
    const prof = (await t.get('marion', '/api/admin/profiles/julien')).body;
    expect(prof).toMatchObject({
      situation: 'leaving',
      endsOn: '2026-12-31',
      balance: { amount: 0, reports: 0 },
    });
    expect(
      (
        await t.post('julien', '/api/expenses', {
          date: '2026-12-09',
          merchant: 'Encore',
          categoryId: cat.id,
          amount: { amount: 3, currency: 'EUR' },
          paymentMeans: 'company_paid',
          receiptIds: [(await t.call('julien', 'POST', '/api/receipts', receiptForm(PNG, 'e.png'))).body.id],
        })
      ).status,
    ).toBe(201);

    // the day comes: the settlement runs
    t.clock.freeze('2026-12-31T08:00:00Z');
    expect(await t.app.get(Departures).run()).toBe(1);
    const rep = (await t.get('julien', `/api/reports/${open.id}`)).body;
    expect(rep.state).toBe('submitted');
    const hist = (await t.get('julien', `/api/reports/${open.id}/history`)).body.find(
      (h: any) => h.type === 'submitted',
    );
    expect(hist.detail.mention).toBe('départ');
    const loosest = (await t.get('julien', `/api/expenses/${loose.id}`)).body;
    expect(loosest.state).toBe('submitted');
    const lc = (await t.outbox('app.tunako.expenses.lifecycle.reported')).filter(
      (e) => e.data.phase === 'departure' && e.data.employeeUrn.endsWith('e-julien'),
    );
    expect(lc).toHaveLength(1);
    expect(lc[0].data).toMatchObject({
      status: 'done',
      reason: null,
      employeeUrn: 'urn:tunako:acme:people:employee:e-julien',
    });
    const balance = (await t.get('marion', '/api/admin/profiles/julien')).body;
    expect(balance.balance.amount).toBe(20);
    t.clock.freeze('2027-01-02T08:00:00Z');
    const after = await t.post('julien', '/api/expenses', {
      date: '2027-01-02',
      merchant: 'Trop tard',
      categoryId: cat.id,
      amount: { amount: 3, currency: 'EUR' },
      paymentMeans: 'company_paid',
    });
    expect(after.status).toBe(409);
    expect(after.body.code).toBe('employee-left');
    expect((await t.post('julien', '/api/reports', {})).status).toBe(409);
    expect((await t.get('marion', '/api/admin/profiles/julien')).body.situation).toBe('left');
    t.clock.freeze('2026-12-12T10:00:00Z');
  });
});

describe('profiles', () => {
  it('overrides the approver and the caps of a person, refusing self-approval', async () => {
    await t.seedOrg([], { accountant: ['marion'] });
    const p = await t.put('marion', '/api/admin/profiles/camille', {
      approverId: 'sofia',
      capOverrides: [{ categoryId: cat.id, cap: { amount: 30, unit: 'expense' } }],
    });
    expect(p.body).toMatchObject({
      approver: { userId: 'sofia', source: 'override' },
      capOverrides: [{ categoryId: cat.id, cap: { amount: 30, unit: 'expense' } }],
    });
    expect((await t.put('marion', '/api/admin/profiles/camille', { approverId: 'camille' })).status).toBe(
      400,
    );
    const e = (
      await t.post('camille', '/api/expenses', {
        date: '2026-12-07',
        merchant: 'Gros',
        categoryId: cat.id,
        amount: { amount: 31, currency: 'EUR' },
        paymentMeans: 'employee_advance',
      })
    ).body;
    expect(e.warnings.find((w: any) => w.kind === 'cap').cap).toMatchObject({ limit: 30, excess: 1 });
    expect(
      (await t.put('marion', '/api/admin/profiles/camille', { approverId: null })).body.approver.source,
    ).toBe('people');
    expect((await t.get('marion', '/api/admin/profiles?q=cam')).body.items.map((x: any) => x.name)).toEqual([
      'Camille Roux',
    ]);
    expect((await t.get('camille', '/api/admin/profiles')).status).toBe(403);
  });

  it('creates no report when nobody can approve', async () => {
    await t.hire('solo', 'Solo Seul');
    const e = (
      await t.post('solo', '/api/expenses', {
        date: '2026-12-07',
        merchant: 'X',
        categoryId: cat.id,
        amount: { amount: 3, currency: 'EUR' },
        paymentMeans: 'company_paid',
      })
    ).body;
    const r = await t.post('solo', '/api/reports', { expenseIds: [e.id] });
    expect(r.status).toBe(422);
    await t.seedOrg([], { admin: ['root3'] });
    const s = (await t.get('root3', '/api/admin/settings')).body;
    await t.put('root3', '/api/admin/settings', { ...s, defaultApproverId: 'sofia' });
    expect((await t.post('solo', '/api/reports', { expenseIds: [e.id] })).body.approverId).toBe('sofia');
  });
});
