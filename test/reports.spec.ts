import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG, receiptForm, startExpenses, type TestExpenses } from './helpers';

let t: TestExpenses;
let repas: any;
let hotel: any;

beforeAll(async () => {
  t = await startExpenses();
  await t.hire('sofia', 'Sofia Lambert');
  await t.hire('camille', 'Camille Roux', { manager: 'sofia' });
  await t.hire('thomas', 'Thomas Girard', { manager: 'sofia' });
  await t.seedOrg([], { accountant: ['marion'] });
  t.clock.freeze('2026-12-12T10:00:00Z');
  const cats = (await t.get('camille', '/api/categories')).body as any[];
  repas = cats.find((c) => c.name === 'Repas');
  hotel = cats.find((c) => c.name === 'Hébergement');
  await t.patch('marion', `/api/admin/categories/${repas.id}`, { cap: { amount: 25, unit: 'expense' } });
  await t.patch('marion', `/api/admin/categories/${hotel.id}`, { cap: { amount: 110, unit: 'night' } });
});
afterAll(async () => t.stop());

async function expense(user: string, o: Record<string, unknown> = {}, withReceipt = true) {
  const receiptIds: string[] = [];
  if (withReceipt)
    receiptIds.push((await t.call(user, 'POST', '/api/receipts', receiptForm(PNG, 'r.png'))).body.id);
  const r = await t.post(user, '/api/expenses', {
    date: '2026-12-08',
    merchant: `Resto ${Math.random().toString(36).slice(2, 7)}`,
    categoryId: repas.id,
    amount: { amount: 20, currency: 'EUR' },
    paymentMeans: 'employee_advance',
    receiptIds,
    ...o,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

describe('the life of a report', () => {
  let report: any;
  let over: any;

  it('creates a draft with the approver of the manager and the default title', async () => {
    const a = await expense('camille');
    over = await expense('camille', { amount: { amount: 28.5, currency: 'EUR' } });
    const r = await t.post('camille', '/api/reports', { expenseIds: [a.id, over.id] });
    expect(r.status).toBe(201);
    report = r.body;
    expect(report).toMatchObject({
      title: 'Frais de décembre 2026',
      state: 'draft',
      period: '2026-12',
      approverId: 'sofia',
      approverName: 'Sofia Lambert',
      expenseCount: 2,
      capExceededCount: 1,
    });
    expect(report.totals).toMatchObject({ total: 48.5, toReimburse: 48.5, companyPaid: 0, currency: 'EUR' });
    expect((await t.get('thomas', `/api/reports/${report.id}`)).status).toBe(403);
    expect((await t.get('sofia', `/api/reports/${report.id}`)).status).toBe(200);
  });

  it('checks before sending: a cap needs a reason, and submit applies the same rule', async () => {
    const c = (await t.get('camille', `/api/reports/${report.id}/checks`)).body;
    expect(c.canSubmit).toBe(false);
    expect(c.checks.find((x: any) => x.code === 'caps')).toMatchObject({
      status: 'blocking',
      expenseIds: [over.id],
    });
    const refused = await t.post('camille', `/api/reports/${report.id}/submit`);
    expect(refused.status).toBe(409);
    expect(refused.body.checks.find((x: any) => x.code === 'caps').status).toBe('blocking');
    expect((await t.get('camille', `/api/reports/${report.id}`)).body.state).toBe('draft');
  });

  it('blocks a missing receipt when the policy requires it, and only warns when it does not', async () => {
    const bare = await expense('thomas', {}, false);
    const r = (await t.post('thomas', '/api/reports', { expenseIds: [bare.id] })).body;
    expect((await t.post('thomas', `/api/reports/${r.id}/submit`)).status).toBe(409);
    const s = (await t.get('marion', '/api/admin/settings')).body;
    await t.put('marion', '/api/admin/settings', { ...s, policy: { ...s.policy, receiptRequired: false } });
    const c = (await t.get('thomas', `/api/reports/${r.id}/checks`)).body;
    expect(c.canSubmit).toBe(true);
    expect(c.checks.find((x: any) => x.code === 'receipts').status).toBe('warning');
    await t.put('marion', '/api/admin/settings', s);
    await t.del('thomas', `/api/reports/${r.id}`);
  });

  it('submits with the reason, tells the approver, and is idempotent', async () => {
    const r = await t.post('camille', `/api/reports/${report.id}/submit`, {
      capReasons: [{ expenseId: over.id, reason: 'Seul restaurant ouvert' }],
    });
    expect(r.status).toBe(200);
    expect(r.body.state).toBe('submitted');
    expect((await t.get('camille', `/api/expenses/${over.id}`)).body.capReason).toBe(
      'Seul restaurant ouvert',
    );
    expect((await t.post('camille', `/api/reports/${report.id}/submit`)).status).toBe(200);
    const ev = await t.outbox('app.tunako.expenses.report.submitted');
    expect(ev).toHaveLength(1);
    expect(ev[0].data).toMatchObject({
      approverId: 'sofia',
      employeeId: 'camille',
      total: 48.5,
      expenseCount: 2,
      capExceeded: true,
      resubmission: false,
      period: '2026-12',
    });
    // the approver has read access to the receipts in Drive
    await new Promise((r) => setTimeout(r, 200));
    // Read access for the approver, given as the owner of the receipt (only the owner shares).
    expect(t.drive.shares.some((s) => s.userId === 'sofia' && s.actAs === 'camille')).toBe(true);
    // submitted: no change any more
    expect((await t.patch('camille', `/api/expenses/${over.id}`, { comment: 'x' })).status).toBe(409);
    expect((await t.del('camille', `/api/expenses/${over.id}`)).status).toBe(409);
  });

  it('shows it in the approver To do list with an Approve action, and in the list "to-approve"', async () => {
    const todo = (await t.get('sofia', '/api/todo')).body;
    expect(todo.count).toBe(1);
    expect(todo.items[0]).toMatchObject({
      urn: report.urn,
      actions: [{ id: 'approve', method: 'POST', path: `/api/reports/${report.id}/approve` }],
    });
    expect((await t.get('camille', '/api/todo')).body.count).toBe(0);
    const list = (await t.get('sofia', '/api/reports?scope=to-approve')).body;
    expect(list.items.map((x: any) => x.id)).toEqual([report.id]);
    expect(list.counts.submitted).toBe(1);
  });

  it('asks for a complement, which comes back editable and is submitted again to the same approver', async () => {
    expect(
      (await t.post('thomas', `/api/reports/${report.id}/request-changes`, { reason: 'x' })).status,
    ).toBe(403);
    expect((await t.post('sofia', `/api/reports/${report.id}/request-changes`, {})).status).toBe(400);
    const r = await t.post('sofia', `/api/reports/${report.id}/request-changes`, {
      reason: 'Ajoutez le ticket détaillé',
    });
    expect(r.body).toMatchObject({ state: 'changes_requested', reason: 'Ajoutez le ticket détaillé' });
    expect((await t.get('camille', '/api/todo')).body.items[0].title).toContain('Compléter');
    expect((await t.patch('camille', `/api/expenses/${over.id}`, { comment: 'ticket joint' })).status).toBe(
      200,
    );
    const again = await t.post('camille', `/api/reports/${report.id}/submit`);
    expect(again.body.state).toBe('submitted');
    expect((await t.outbox('app.tunako.expenses.report.submitted')).at(-1)?.data.resubmission).toBe(true);
    expect((await t.outbox('app.tunako.expenses.report.changes.requested'))[0].data).toMatchObject({
      decision: 'changes_requested',
      reason: 'Ajoutez le ticket détaillé',
    });
  });

  it('approves: planned day from the calendar, event, mail queued, and only by the approver', async () => {
    expect((await t.post('thomas', `/api/reports/${report.id}/approve`)).status).toBe(403);
    expect((await t.post('camille', `/api/reports/${report.id}/approve`)).status).toBe(403);
    const r = await t.post('sofia', `/api/reports/${report.id}/approve`, { comment: 'Merci' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      state: 'approved',
      plannedReimbursementOn: '2027-01-15',
      decidedBy: 'sofia',
    });
    expect((await t.post('sofia', `/api/reports/${report.id}/approve`)).status).toBe(200);
    const ev = (await t.outbox('app.tunako.expenses.report.approved')).at(-1);
    expect(ev?.data).toMatchObject({
      decision: 'approved',
      reimbursementOn: '2027-01-15',
      total: 48.5,
      employeeId: 'camille',
    });
    const queued = (await t.db.query('SELECT payload FROM mail_queue')).rows.map((x: any) => x.payload);
    expect(queued.at(-1)).toMatchObject({ to: 'camille', subject: 'Note de frais approuvée' });
    expect(queued.at(-1).text).toContain('15/01/2027');
    const hist = (await t.get('camille', `/api/reports/${report.id}/history`)).body.map((h: any) => h.type);
    expect(hist).toEqual(['created', 'submitted', 'changes_requested', 'submitted', 'approved']);
    expect((await t.get('camille', `/api/reports/${report.id}/comments`)).body[0].text).toBe('Merci');
  });

  it('lets the accountant check receipts, then mark it reimbursed (a day in the future is refused)', async () => {
    expect((await t.post('camille', `/api/reports/${report.id}/reimburse`)).status).toBe(403);
    const tc = (
      await t.put('marion', `/api/expenses/${over.id}/receipt-check`, {
        status: 'to_review',
        note: 'Ticket de carte sans détail de TVA',
      })
    ).body;
    expect(tc.receiptCheck).toMatchObject({ status: 'to_review', by: 'marion' });
    expect(
      (await t.put('marion', `/api/expenses/${over.id}/receipt-check`, { status: 'returned' })).status,
    ).toBe(400);
    expect((await t.post('marion', `/api/reports/${report.id}/validate-receipts`)).status).toBe(409);
    await t.put('marion', `/api/expenses/${over.id}/receipt-check`, { status: 'ok' });
    const v = await t.post('marion', `/api/reports/${report.id}/validate-receipts`);
    expect(v.body.receiptsCheckedAt).toBeTruthy();
    expect(
      (await t.post('marion', `/api/reports/${report.id}/reimburse`, { reimbursedOn: '2026-12-20' })).status,
    ).toBe(400);
    const r = await t.post('marion', `/api/reports/${report.id}/reimburse`, { reimbursedOn: '2026-12-11' });
    expect(r.body).toMatchObject({ state: 'reimbursed', reimbursedOn: '2026-12-11', reimbursedBy: 'marion' });
    expect((await t.post('marion', `/api/reports/${report.id}/reimburse`)).status).toBe(200);
    expect((await t.outbox('app.tunako.expenses.report.reimbursed'))[0].data).toMatchObject({
      amount: 48.5,
      reimbursedOn: '2026-12-11',
      markedBy: 'marion',
    });
  });

  it('modifies an approved report as the accountant, journaled, never as the employee', async () => {
    const a = await expense('camille', {
      merchant: 'Hôtel',
      categoryId: hotel.id,
      amount: { amount: 96, currency: 'EUR' },
      units: 1,
    });
    const r = (await t.post('camille', '/api/reports', { expenseIds: [a.id], title: 'Grenoble' })).body;
    await t.post('camille', `/api/reports/${r.id}/submit`);
    await t.post('sofia', `/api/reports/${r.id}/approve`);
    expect((await t.patch('camille', `/api/expenses/${a.id}`, { comment: 'z' })).status).toBe(403);
    const patched = await t.patch('marion', `/api/expenses/${a.id}`, { accountCode: '6257' });
    expect(patched.status).toBe(200);
    expect(patched.body.accountCode).toBe('6257');
    const h = (await t.get('camille', `/api/reports/${r.id}/history`)).body.find(
      (x: any) => x.type === 'modified-after-approval',
    );
    expect(h.detail.old.accountCode).toBe('6256');
    expect(
      (await t.get('marion', '/api/admin/audit?type=report.modified-after-approval')).body.items,
    ).toHaveLength(1);
    expect((await t.patch('marion', `/api/expenses/${a.id}`, { merchant: 'Autre' })).status).toBe(400);
  });

  it('refuses with a reason: final, and the expenses become unattached again', async () => {
    const a = await expense('thomas');
    const r = (await t.post('thomas', '/api/reports', { expenseIds: [a.id] })).body;
    await t.post('thomas', `/api/reports/${r.id}/submit`);
    expect((await t.post('sofia', `/api/reports/${r.id}/refuse`, {})).status).toBe(400);
    const refused = (await t.post('sofia', `/api/reports/${r.id}/refuse`, { reason: 'Hors politique' })).body;
    expect(refused).toMatchObject({ state: 'refused', reason: 'Hors politique', expenseCount: 1 });
    expect(refused.totals.total).toBe(20);
    expect((await t.get('thomas', `/api/expenses/${a.id}`)).body.state).toBe('unattached');
    expect((await t.post('sofia', `/api/reports/${r.id}/approve`)).status).toBe(409);
    expect((await t.outbox('app.tunako.expenses.report.refused'))[0].data).toMatchObject({
      decision: 'refused',
      reason: 'Hors politique',
    });
  });

  it('approves several at once, reporting the ones it cannot', async () => {
    const a = await expense('thomas');
    const r = (await t.post('thomas', '/api/reports', { expenseIds: [a.id] })).body;
    await t.post('thomas', `/api/reports/${r.id}/submit`);
    const out = (
      await t.post('sofia', '/api/reports/approve', {
        reportIds: [r.id, report.id, '00000000-0000-0000-0000-000000000000'],
      })
    ).body;
    expect(out.map((x: any) => x.status)).toEqual(['approved', 'not-submitted', 'not-found']);
    expect((await t.post('marion', '/api/reports/approve', { reportIds: [r.id] })).body[0].status).toBe(
      'not-approver',
    );
  });

  it('puts company paid expenses out of the reimbursement', async () => {
    const a = await expense('camille', { paymentMeans: 'company_paid' });
    const r = (await t.post('camille', '/api/reports', { expenseIds: [a.id] })).body;
    await t.post('camille', `/api/reports/${r.id}/submit`);
    const ok = (await t.post('sofia', `/api/reports/${r.id}/approve`)).body;
    expect(ok).toMatchObject({ plannedReimbursementOn: null, totals: { toReimburse: 0, companyPaid: 20 } });
    expect((await t.post('marion', `/api/reports/${r.id}/reimburse`)).status).toBe(409);
  });

  it('lets a draft be recomposed, retitled and deleted with an announcement', async () => {
    const a = await expense('camille');
    const b = await expense('camille');
    const r = (await t.post('camille', '/api/reports', { title: 'Mission' })).body;
    const set = await t.put('camille', `/api/reports/${r.id}/expenses`, { expenseIds: [a.id, b.id] });
    expect(set.body.expenseCount).toBe(2);
    expect(set.body.unattached.map((x: any) => x.id)).not.toContain(a.id);
    const one = await t.put('camille', `/api/reports/${r.id}/expenses`, { expenseIds: [b.id] });
    expect(one.body.expenseCount).toBe(1);
    expect((await t.get('camille', `/api/expenses/${a.id}`)).body.state).toBe('unattached');
    expect((await t.put('thomas', `/api/reports/${r.id}/expenses`, { expenseIds: [] })).status).toBe(403);
    expect(
      (await t.patch('camille', `/api/reports/${r.id}`, { title: 'Mission Lyon', period: '2026-11' })).body,
    ).toMatchObject({ title: 'Mission Lyon', period: '2026-11' });
    expect((await t.del('camille', `/api/reports/${r.id}`)).status).toBe(204);
    expect((await t.outbox('app.tunako.expenses.report.deleted')).map((e) => e.subject)).toContain(r.urn);
  });

  it('answers a report card, and 403 without telling whether it exists', async () => {
    const card = await t.get('camille', `/api/refs/describe?urn=${encodeURIComponent(report.urn)}`);
    expect(card.body).toMatchObject({
      app: 'expenses',
      type: 'report',
      title: 'Frais de décembre 2026',
      state: 'reimbursed',
    });
    expect(card.body.subtitle).toContain('48,50');
    const other = await t.get('thomas', `/api/refs/describe?urn=${encodeURIComponent(report.urn)}`);
    expect(other.status).toBe(403);
    expect(other.body).toEqual({ urn: report.urn, restricted: true });
    expect(
      (await t.get('thomas', `/api/refs/describe?urn=${encodeURIComponent(report.urn.replace(/.$/, '0'))}`))
        .status,
    ).toBe(403);
  });
});
