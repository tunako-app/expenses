import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG, receiptForm, startExpenses, type TestExpenses } from './helpers';

let t: TestExpenses;
let cat: any;

beforeAll(async () => {
  t = await startExpenses();
  await t.hire('sofia', 'Sofia Lambert');
  await t.hire('thomas', 'Thomas Girard', { manager: 'sofia' });
  await t.seedOrg([], { accountant: ['marion'], admin: ['root'] });
  t.clock.freeze('2026-12-12T10:00:00Z');
  cat = ((await t.get('thomas', '/api/categories')).body as any[])[0];
});
afterAll(async () => t.stop());

describe('the Invoicerr connector', () => {
  it('hides the field until the connector is set, and refuses a plain http URL or a Vault reference', async () => {
    expect((await t.get('thomas', '/api/config')).body.apps.invoicerr).toBe(false);
    expect((await t.get('thomas', '/api/invoicerr/customers?q=ver')).status).toBe(422);
    const base = { enabled: true, baseUrl: t.invoicerr.url, apiKey: t.invoicerr.key };
    expect((await t.put('marion', '/api/admin/connectors/invoicerr', base)).status).toBe(403);
    expect(
      (
        await t.put('root', '/api/admin/connectors/invoicerr', {
          ...base,
          baseUrl: 'http://invoicerr.example.com',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await t.put('root', '/api/admin/connectors/invoicerr', {
          ...base,
          secretRef: 'urn:tunako:acme:vault:secret:abc',
        })
      ).status,
    ).toBe(422);
    const ok = await t.put('root', '/api/admin/connectors/invoicerr', base);
    expect(ok.body).toEqual({ enabled: true, baseUrl: t.invoicerr.url, secretRef: null, apiKeySet: true });
    expect(JSON.stringify((await t.get('marion', '/api/admin/connectors/invoicerr')).body)).not.toContain(
      'sk_live',
    );
    // stored encrypted
    const { rows } = await t.db.query('SELECT api_key_enc FROM connector');
    expect(rows[0].api_key_enc).not.toContain('sk_live');
    expect((await t.post('root', '/api/admin/connectors/invoicerr/test')).body).toMatchObject({
      ok: true,
      status: 200,
    });
    expect((await t.get('thomas', '/api/config')).body.apps.invoicerr).toBe(true);
  });

  it('reports a rejected key', async () => {
    await t.put('root', '/api/admin/connectors/invoicerr', {
      enabled: true,
      baseUrl: t.invoicerr.url,
      apiKey: 'wrong',
    });
    expect((await t.post('root', '/api/admin/connectors/invoicerr/test')).body).toMatchObject({
      ok: false,
      status: 401,
    });
    await t.put('root', '/api/admin/connectors/invoicerr', {
      enabled: true,
      baseUrl: t.invoicerr.url,
      apiKey: t.invoicerr.key,
    });
  });

  it('looks up customers, adds a rebillable expense as a line of a draft invoice, once', async () => {
    expect((await t.get('thomas', '/api/invoicerr/customers?q=VERD')).body).toEqual([
      { ref: 'cl1', name: 'Verdier Menuiseries' },
    ]);
    const rc = (await t.call('thomas', 'POST', '/api/receipts', receiptForm(PNG, 'nacelle.png'))).body;
    const mk = async (merchant: string, amount: number) =>
      (
        await t.post('thomas', '/api/expenses', {
          date: '2026-12-10',
          merchant,
          categoryId: cat.id,
          amount: { amount, currency: 'EUR' },
          tax: {
            ratePercent: 20,
            amount: cat.vatRatePercent ? +(amount / 6).toFixed(2) : 0,
            recoverable: true,
          },
          paymentMeans: 'employee_advance',
          receiptIds: [
            merchant === 'Nacelle'
              ? rc.id
              : (
                  await t.call('thomas', 'POST', '/api/receipts', receiptForm(PNG, 'c.png'))
                ).body.id,
          ],
          rebill: { rebillable: true, customerRef: 'cl1', customerName: 'Verdier Menuiseries' },
        })
      ).body;
    const a = await mk('Nacelle', 180);
    const b = await mk('Cales', 60);
    expect(a.rebill).toMatchObject({
      rebillable: true,
      status: 'pending',
      customer: { ref: 'cl1', name: 'Verdier Menuiseries' },
    });
    const r = (await t.post('thomas', '/api/reports', { expenseIds: [a.id, b.id] })).body;
    expect(r.rebillable).toEqual({ count: 2, customers: ['Verdier Menuiseries'] });
    expect((await t.post('marion', `/api/expenses/${a.id}/rebill`)).status).toBe(409); // not approved yet
    await t.post('thomas', `/api/reports/${r.id}/submit`);
    await t.post('sofia', `/api/reports/${r.id}/approve`);
    expect((await t.get('marion', '/api/expenses?scope=accounting&rebill=pending')).body.items).toHaveLength(
      2,
    );
    expect((await t.post('thomas', `/api/expenses/${a.id}/rebill`)).status).toBe(403);
    const done = await t.post('marion', `/api/expenses/${a.id}/rebill`);
    expect(done.status).toBe(200);
    expect(done.body.rebill).toMatchObject({ status: 'billed', invoiceRef: 'inv1' });
    expect(done.body.rebill.invoiceUrl).toBe(`${t.invoicerr.url}/documents/invoice/inv1`);
    expect((await t.post('marion', `/api/expenses/${a.id}/rebill`)).status).toBe(409); // never twice
    // the second expense joins the SAME draft
    await t.post('marion', `/api/expenses/${b.id}/rebill`);
    const draft = t.invoicerr.drafts.get('inv1');
    expect(t.invoicerr.drafts.size).toBe(1);
    expect(draft?.data.lines).toEqual([
      { description: 'Nacelle, 2026-12-10', quantity: 1, unitPrice: 150, vatRate: '20' },
      { description: 'Cales, 2026-12-10', quantity: 1, unitPrice: 50, vatRate: '20' },
    ]);
    expect(draft?.data.client).toBe('cl1');
    expect(draft?.data.notes).toContain('drive'); // the receipt link
    expect((await t.get('marion', '/api/expenses?scope=accounting&rebill=pending')).body.items).toHaveLength(
      0,
    );
  });

  it('answers 502 when Invoicerr is down and 422 when it does not know the customer', async () => {
    const e = (
      await t.post('thomas', '/api/expenses', {
        date: '2026-12-10',
        merchant: 'Inconnu',
        categoryId: cat.id,
        amount: { amount: 10, currency: 'EUR' },
        paymentMeans: 'company_paid',
        receiptIds: [(await t.call('thomas', 'POST', '/api/receipts', receiptForm(PNG, 'u.png'))).body.id],
        rebill: { rebillable: true, customerRef: 'nope', customerName: 'Nobody' },
      })
    ).body;
    const r = (await t.post('thomas', '/api/reports', { expenseIds: [e.id] })).body;
    await t.post('thomas', `/api/reports/${r.id}/submit`);
    await t.post('sofia', `/api/reports/${r.id}/approve`);
    expect((await t.post('marion', `/api/expenses/${e.id}/rebill`)).status).toBe(422);
    await t
      .patch('thomas', `/api/expenses/${e.id}`, { rebill: { customerRef: 'cl2' } })
      .catch(() => undefined);
    t.invoicerr.fake.offline = true;
    expect((await t.get('thomas', '/api/invoicerr/customers?q=a')).status).toBe(502);
    t.invoicerr.fake.offline = false;
  });
});
