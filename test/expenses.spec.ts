import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG, receiptForm, startExpenses, type TestExpenses, waitFor } from './helpers';

let t: TestExpenses;
let repas: any;
let transport: any;

beforeAll(async () => {
  t = await startExpenses();
  await t.hire('sofia', 'Sofia Lambert');
  await t.hire('camille', 'Camille Roux', { manager: 'sofia' });
  await t.seedOrg([], { accountant: ['marion'], finance: ['fin'] });
  t.clock.freeze('2026-12-12T10:00:00Z');
  const cats = (await t.get('camille', '/api/categories')).body as any[];
  repas = cats.find((c) => c.name === 'Repas');
  transport = cats.find((c) => c.name === 'Transport');
  // a cap on meals, per expense
  const r = await t.patch('marion', `/api/admin/categories/${repas.id}`, {
    cap: { amount: 25, unit: 'expense' },
  });
  expect(r.status).toBe(200);
  repas = r.body;
});
afterAll(async () => t.stop());

const input = (o: Record<string, unknown> = {}) => ({
  date: '2026-12-08',
  merchant: 'Le Bistrot de la Gare',
  categoryId: repas.id,
  amount: { amount: 28.5, currency: 'EUR' },
  paymentMeans: 'employee_advance',
  ...o,
});

describe('profiles from People', () => {
  it('made the profile and found the approver from the manager', async () => {
    const cfg = (await t.get('camille', '/api/config')).body;
    expect(cfg.profile.name).toBe('Camille Roux');
    expect(cfg.profile.approver).toMatchObject({ userId: 'sofia', source: 'people' });
    expect(cfg.roles.approver).toBe(false);
    expect((await t.get('sofia', '/api/config')).body.roles.approver).toBe(true);
    expect((await t.get('marion', '/api/config')).body.roles.accountant).toBe(true);
    expect(
      (await t.outbox('app.tunako.expenses.lifecycle.reported')).filter((e) => e.data.phase === 'arrival'),
    ).toHaveLength(2);
  });

  it('refuses an expense to somebody with no profile', async () => {
    expect((await t.post('stranger', '/api/expenses', input())).status).toBe(403);
  });
});

describe('expenses', () => {
  it('creates an expense with the category VAT and a cap warning that does not block', async () => {
    const r = await t.post('camille', '/api/expenses', input());
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      state: 'unattached',
      amountBase: 28.5,
      accountCode: '6256',
      tax: { ratePercent: 10, amount: 2.59, recoverable: true },
      amountExclTaxBase: 25.91,
    });
    const cap = r.body.warnings.find((w: any) => w.kind === 'cap');
    expect(cap.cap).toMatchObject({ limit: 25, unit: 'expense', excess: 3.5, reasonRequired: true });
    expect(r.body.warnings.map((w: any) => w.kind)).toContain('no-receipt');
  });

  it('answers a duplicate with 409 and the first expense, and saves it after ackDuplicate', async () => {
    const dup = await t.post('camille', '/api/expenses', input({ merchant: 'LE BISTROT de la gare' }));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('duplicate');
    expect(dup.body.duplicate.merchant).toBe('Le Bistrot de la Gare');
    const checked = (
      await t.post('camille', '/api/expenses/check', {
        date: '2026-12-08',
        merchant: 'Le bistrot de la gare',
        amount: { amount: 28.5, currency: 'EUR' },
        categoryId: repas.id,
      })
    ).body;
    expect(checked.warnings.map((w: any) => w.kind).sort()).toEqual(['cap', 'duplicate']);
    expect(checked.suggestedTax).toEqual({ ratePercent: 10, recoverable: true });
    const ok = await t.post(
      'camille',
      '/api/expenses',
      input({ merchant: 'Le Bistrot de la Gare', ackDuplicate: true }),
    );
    expect(ok.status).toBe(201);
    await t.del('camille', `/api/expenses/${ok.body.id}`);
  });

  it('rejects bad input: future date, negative amount, VAT over the total, unknown category', async () => {
    expect((await t.post('camille', '/api/expenses', input({ date: '2026-12-13' }))).status).toBe(400);
    expect(
      (await t.post('camille', '/api/expenses', input({ amount: { amount: -1, currency: 'EUR' } }))).status,
    ).toBe(400);
    expect(
      (
        await t.post(
          'camille',
          '/api/expenses',
          input({ merchant: 'X', tax: { ratePercent: 10, amount: 99, recoverable: true } }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await t.post(
          'camille',
          '/api/expenses',
          input({ merchant: 'Y', categoryId: '00000000-0000-0000-0000-000000000000' }),
        )
      ).status,
    ).toBe(400);
  });

  it('converts a foreign currency at the rate of the day and keeps it', async () => {
    expect((await t.get('camille', '/api/fx-rates?currency=CHF&date=2026-11-18')).status).toBe(404);
    const s = (await t.get('marion', '/api/admin/settings')).body;
    expect((await t.put('marion', '/api/admin/settings', { ...s, currencies: ['CHF'] })).status).toBe(200);
    expect(
      (await t.put('marion', '/api/admin/fx-rates', [{ currency: 'CHF', date: '2026-11-18', rate: 1.07 }]))
        .status,
    ).toBe(200);
    const rate = (await t.get('camille', '/api/fx-rates?currency=CHF&date=2026-11-20')).body;
    expect(rate).toMatchObject({ rate: 1.07, rateDate: '2026-11-18', base: 'EUR' });
    const e = await t.post(
      'camille',
      '/api/expenses',
      input({
        date: '2026-11-18',
        merchant: 'Parking Cornavin',
        categoryId: transport.id,
        amount: { amount: 24, currency: 'CHF' },
      }),
    );
    expect(e.status).toBe(201);
    expect(e.body.amountBase).toBe(25.68);
    expect(e.body.fx).toMatchObject({
      rate: 1.07,
      rateDate: '2026-11-18',
      source: 'manual',
      originalAmount: 24,
      originalCurrency: 'CHF',
    });
    expect(e.body.tax).toMatchObject({ amount: 0, recoverable: false });
    // changing the rate table never changes the expense
    await t.put('marion', '/api/admin/fx-rates', [{ currency: 'CHF', date: '2026-11-18', rate: 2 }]);
    expect((await t.get('camille', `/api/expenses/${e.body.id}`)).body.amountBase).toBe(25.68);
    expect(
      (
        await t.post(
          'camille',
          '/api/expenses',
          input({ merchant: 'Z', amount: { amount: 5, currency: 'USD' } }),
        )
      ).status,
    ).toBe(404);
  });

  it('keeps expenses private to their owner', async () => {
    const mine = (await t.get('camille', '/api/expenses?scope=mine')).body;
    expect(mine.items.length).toBeGreaterThan(1);
    expect(mine.totals.notYetSubmittedCount).toBe(mine.items.length);
    expect((await t.get('sofia', `/api/expenses/${mine.items[0].id}`)).status).toBe(403);
    expect((await t.get('camille', '/api/expenses?scope=team')).status).toBe(403);
    expect((await t.get('camille', '/api/expenses?scope=accounting')).status).toBe(403);
    expect((await t.get('fin', '/api/expenses?scope=accounting')).body.items.length).toBe(mine.items.length);
  });
});

describe('receipts and the reader', () => {
  it('stores the receipt in Drive under Notes de frais / name / month, once per clientId, and reads the text Drive extracts', async () => {
    const up = await t.call(
      'camille',
      'POST',
      '/api/receipts',
      receiptForm(PNG, 'Ticket Bistrot.png', 'image/png', { clientId: 'phone-1' }),
    );
    expect(up.status).toBe(201);
    expect(up.body.reading.status).toBe('pending');
    const again = await t.call(
      'camille',
      'POST',
      '/api/receipts',
      receiptForm(PNG, 'Ticket Bistrot.png', 'image/png', { clientId: 'phone-1' }),
    );
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(up.body.id);
    const folder = [...t.drive.folders.values()];
    expect(folder.map((f) => f.name)).toEqual(['Notes de frais', 'Camille Roux', '2026-12']);
    const file = [...t.drive.files.values()].find((f) => f.urn === up.body.fileUrn);
    expect(file?.name).toBe('2026-12-12-ticket-bistrot.png');
    expect(file?.actAs).toBe('camille');

    await t.publish('app.tunako.drive.file.text.extracted', up.body.fileUrn, {
      fileUrn: up.body.fileUrn,
      source: 'ocr',
      textContent: `LE BISTROT DE LA GARE\n14 rue Félix Poulat\n08/12/2026 22:05\nTOTAL TTC 28,50 €\ndont TVA 10 % 2,59`,
      refs: [],
    });
    await t.drained();
    const read = (await t.get('camille', `/api/receipts/${up.body.id}`)).body;
    expect(read.reading).toMatchObject({
      status: 'read',
      engine: 'local',
      fields: {
        date: '2026-12-08',
        merchant: 'Le Bistrot de la Gare',
        amount: 28.5,
        currency: 'EUR',
        vatAmount: 2.59,
        vatRatePercent: 10,
      },
    });

    // an expense made from what was read: the fields it still holds are "Lu sur le reçu"
    const e = await t.post(
      'camille',
      '/api/expenses',
      input({
        merchant: 'Le Bistrot de la Gare',
        ackDuplicate: true,
        receiptIds: [up.body.id],
        tax: { ratePercent: 10, amount: 2.59, recoverable: true },
      }),
    );
    expect(e.status).toBe(201);
    expect(e.body.readFields.sort()).toEqual(['amount', 'currency', 'date', 'merchant', 'vat']);
    expect(e.body.receipts).toHaveLength(1);
    const changed = (await t.patch('camille', `/api/expenses/${e.body.id}`, { merchant: 'Bistrot' })).body;
    expect(changed.readFields).not.toContain('merchant');
    expect(changed.readFields).toContain('amount');
    expect((await t.get('sofia', `/api/receipts/${up.body.id}`)).status).toBe(403);
  });

  it('reads the text layer of a PDF at once, and tells the employee when a receipt is unreadable', async () => {
    const pdf = textPdf('HOTEL DES CIMES\nFacture du 1 decembre 2026\nTOTAL TTC 124,00 EUR\nTVA 10 % 11,27');
    const up = await t.call(
      'camille',
      'POST',
      '/api/receipts',
      receiptForm(pdf, 'facture.pdf', 'application/pdf'),
    );
    expect(up.status).toBe(201);
    expect(up.body.reading).toMatchObject({
      status: 'read',
      fields: { amount: 124, date: '2026-12-01', vatAmount: 11.27 },
    });

    const blur = await t.call('camille', 'POST', '/api/receipts', receiptForm(PNG, 'flou.png'));
    await t.publish('app.tunako.drive.file.text.extracted', blur.body.fileUrn, {
      fileUrn: blur.body.fileUrn,
      source: 'ocr',
      textContent: '~~ , l1 |',
      refs: [],
    });
    await t.drained();
    expect((await t.get('camille', `/api/receipts/${blur.body.id}`)).body.reading.status).toBe('unreadable');
    // the event names the expense: it is published when the receipt is attached to one
    const e = await t.post(
      'camille',
      '/api/expenses',
      input({
        merchant: 'Inconnu',
        date: '2026-12-11',
        amount: { amount: 10, currency: 'EUR' },
        receiptIds: [blur.body.id],
      }),
    );
    expect(e.body.warnings.map((w: any) => w.kind)).toContain('receipt-unreadable');
    const ev = (await t.outbox('app.tunako.expenses.receipt.requested')).at(-1);
    expect(ev?.data).toMatchObject({
      reason: 'unreadable',
      employeeId: 'camille',
      receiptFileUrn: blur.body.fileUrn,
    });
    expect(
      (await t.get('camille', '/api/expenses?state=unreadable')).body.items.map((x: any) => x.id),
    ).toContain(e.body.id);
  });

  it('refuses a wrong type, answers 423 when Drive is down, and removes a receipt (to the Drive trash)', async () => {
    const text = await t.call(
      'camille',
      'POST',
      '/api/receipts',
      receiptForm(Buffer.from('hello'), 'a.txt', 'text/plain'),
    );
    expect(text.status).toBe(415);
    t.drive.fake.offline = true;
    const down = await t.call('camille', 'POST', '/api/receipts', receiptForm());
    t.drive.fake.offline = false;
    expect(down.status).toBe(423);
    expect(down.body.code).toBe('drive-unavailable');
    const ok = await t.call('camille', 'POST', '/api/receipts', receiptForm(PNG, 'x.png'));
    expect((await t.del('camille', `/api/receipts/${ok.body.id}`)).status).toBe(204);
    await waitFor(() => t.drive.trashed.length > 0);
  });
});

/** A one-page PDF with a text layer, built by hand (one font, one text object). */
function textPdf(text: string): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, '\\$&');
  const stream = `BT /F1 12 Tf 14 TL 40 780 Td ${text
    .split('\n')
    .map((l) => `(${esc(l)}) Tj T*`)
    .join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
