import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access } from './access';
import { Drive } from './clients/drive';
import { UpstreamError } from './clients/http';
import { Clock } from './clock';
import { type ReceiptRow, receiptView } from './expenses';
import { Profiles } from './profiles';
import { Reader } from './reader/reader.service';
import { bad, conflict, fail, forbidden, isDay, MB, missing, newId, periodOf } from './util';

const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const MAX_IMAGE = 15 * MB;
const MAX_PDF = 20 * MB;
const MAX_PAGES = 20;
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf',
};
// A reading still pending after this is called unreadable when somebody looks: Drive's OCR did not answer.
const PENDING_TOO_LONG_MS = 10 * 60_000;

/** `<YYYY-MM-DD>-<name>.<ext>`: what the file is called in Drive, readable and sortable. */
function driveName(day: string, original: string, mime: string): string {
  const stem =
    original
      .replace(/\.[^.]+$/, '')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'recu';
  return `${day}-${stem.toLowerCase()}.${EXT[mime] ?? 'bin'}`;
}

@Injectable()
export class Receipts {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly drive: Drive,
    private readonly profiles: Profiles,
    private readonly reader: Reader,
    private readonly clock: Clock,
  ) {}

  async upload(
    userId: string,
    file: { buffer: Buffer; originalname: string; mimetype: string; size: number } | undefined,
    o: { clientId?: string; expenseId?: string; page?: number },
  ) {
    const p = await this.profiles.require(userId);
    if (!file) bad('file is required');
    const mime = file.mimetype;
    const isPdf = mime === 'application/pdf' && file.buffer.subarray(0, 4).toString() === '%PDF';
    if (!isPdf && !IMAGE_MIMES.includes(mime)) fail(415, 'unsupported-type');
    if (file.size > (isPdf ? MAX_PDF : MAX_IMAGE)) fail(413, 'too-large');
    if (o.clientId) {
      const first = (
        await this.db.query<ReceiptRow>('SELECT * FROM receipts WHERE owner_id = $1 AND client_id = $2', [
          userId,
          o.clientId,
        ])
      ).rows[0];
      if (first) return { status: 200, receipt: receiptView(first) };
    }
    let expense: { id: string; date: string; state: string | null } | null = null;
    if (o.expenseId) {
      expense =
        (
          await this.db.query<{ id: string; date: string; state: string | null; owner_id: string }>(
            'SELECT e.id, e.date, e.owner_id, r.state FROM expenses e LEFT JOIN reports r ON r.id = e.report_id WHERE e.id = $1',
            [o.expenseId],
          )
        ).rows[0] ?? null;
      if (!expense || (expense as unknown as { owner_id: string }).owner_id !== userId)
        forbidden('the expense is not yours');
      if (expense.state && !['draft', 'changes_requested'].includes(expense.state))
        conflict('the expense is in a submitted, approved or closed report');
      const count = (
        await this.db.query<{ c: number }>('SELECT count(*)::int AS c FROM receipts WHERE expense_id = $1', [
          expense.id,
        ])
      ).rows[0].c;
      if (count >= MAX_PAGES) bad('20 pages per expense');
    }
    const day = expense && isDay(expense.date) ? expense.date : this.clock.today();
    let uploaded: Awaited<ReturnType<Drive['upload']>>;
    let folder: Awaited<ReturnType<Drive['ensurePath']>>;
    try {
      folder = await this.drive.ensurePath(userId, 'personal', ['Notes de frais', p.name, periodOf(day)]);
      uploaded = await this.drive.upload(
        userId,
        folder.id,
        driveName(day, file.originalname, mime),
        mime,
        file.buffer,
      );
    } catch (err) {
      if (
        err instanceof UpstreamError ||
        (err instanceof Error && /no (personal|company) space/.test(err.message))
      )
        return fail(423, 'drive-unavailable');
      throw err;
    }
    const id = newId();
    const page =
      o.page ??
      (expense
        ? (
            await this.db.query<{ c: number }>(
              'SELECT count(*)::int + 1 AS c FROM receipts WHERE expense_id = $1',
              [expense.id],
            )
          ).rows[0].c
        : 1);
    await this.db.query(
      `INSERT INTO receipts (id, owner_id, expense_id, file_id, file_urn, name, mime_type, size, page, client_id, drive_folder_urn)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        id,
        userId,
        expense?.id ?? null,
        uploaded.id,
        uploaded.urn,
        uploaded.name,
        mime,
        file.size,
        page,
        o.clientId ?? null,
        folder.urn,
      ],
    );
    // A PDF with a text layer is read now; an image waits for Drive's OCR (the event).
    if (isPdf) {
      const text = await this.reader.pdfText(file.buffer);
      if (text) await this.reader.apply(id, text);
    }
    return { status: 201, receipt: receiptView(await this.row(id)) };
  }

  private async row(id: string): Promise<ReceiptRow> {
    const r = (await this.db.query<ReceiptRow>('SELECT * FROM receipts WHERE id = $1', [id])).rows[0];
    return r ?? missing('unknown receipt');
  }

  async get(userId: string, id: string) {
    const r = /^[0-9a-f-]{36}$/.test(id)
      ? (await this.db.query<ReceiptRow>('SELECT * FROM receipts WHERE id = $1', [id])).rows[0]
      : undefined;
    if (!r) return forbidden();
    const allowed =
      r.owner_id === userId || (r.expense_id ? await this.access.viewExpense(userId, r.expense_id) : false);
    if (!allowed) return forbidden();
    if (r.reading.status === 'pending' && Date.now() - r.created_at.getTime() > PENDING_TOO_LONG_MS) {
      await this.db.query(
        `UPDATE receipts SET reading = '{"status":"unreadable","engine":"local"}' WHERE id = $1 AND reading->>'status' = 'pending'`,
        [id],
      );
      return receiptView(await this.row(id));
    }
    return receiptView(r);
  }

  async remove(userId: string, id: string): Promise<void> {
    const r = /^[0-9a-f-]{36}$/.test(id)
      ? (await this.db.query<ReceiptRow>('SELECT * FROM receipts WHERE id = $1', [id])).rows[0]
      : undefined;
    if (!r || r.owner_id !== userId) return forbidden();
    if (r.expense_id) {
      const st = (
        await this.db.query<{ state: string | null }>(
          'SELECT r.state FROM expenses e LEFT JOIN reports r ON r.id = e.report_id WHERE e.id = $1',
          [r.expense_id],
        )
      ).rows[0]?.state;
      if (st && !['draft', 'changes_requested'].includes(st))
        conflict('the expense is in a submitted, approved or closed report');
    }
    await this.db.query('DELETE FROM receipts WHERE id = $1', [id]);
    await this.drive.trash(r.file_id).catch(() => undefined);
  }
}
