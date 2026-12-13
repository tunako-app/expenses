import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Audit } from './audit';
import { asBody, bad, bool, fail, missing, str } from './util';

interface ConnectorRow {
  enabled: boolean;
  base_url: string;
  secret_ref: string | null;
  api_key_enc: string | null;
}

export interface RebillLine {
  description: string;
  amountExclTax: number;
  vatRatePercent: number;
  currency: string;
  date: string;
  receiptUrl: string | null;
}

/** What a draft invoice of Invoicerr looks like to us: its id and the `data` of the document instance. */
interface InvoicerrDraft {
  id: string;
  data: { lines?: unknown[]; notes?: string; currency?: string } & Record<string, unknown>;
}

export class InvoicerrError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---- the key, encrypted with a key from the environment (Vault is phase 4) ----

function secretKey(): Buffer {
  const raw = process.env.EXPENSES_SECRET_KEY;
  if (!raw)
    return fail(422, 'secret-key-missing', {
      message: 'EXPENSES_SECRET_KEY is not set: a typed key cannot be stored',
    });
  return createHash('sha256').update(raw).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secretKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decryptSecret(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = createDecipheriv('aes-256-gcm', secretKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

/**
 * The outbound connector to Invoicerr (the owner's invoicing product, outside the suite). It talks to Invoicerr's
 * REST routes with an API key in `x-api-key`:
 *   GET  /api/clients/search?query=      the customers
 *   GET  /api/documents?typeId=invoice&status=draft&clientId=...   the drafts of a customer, oldest first
 *   POST /api/documents/types/invoice/actions/save-draft            a new draft, or `documentId` to update one
 * A draft invoice is a document instance whose `data` carries `client`, `issueDate`, `dueDate`, `currency` and
 * `lines`. Expenses never sends the invoice: the accountant reads it in Invoicerr first.
 */
@Injectable()
export class Connector {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}

  private async row(): Promise<ConnectorRow | null> {
    return (await this.db.query<ConnectorRow>('SELECT * FROM connector WHERE id = 1')).rows[0] ?? null;
  }

  /** The connector is on and has a key: the rebill field is offered. */
  async isSet(): Promise<boolean> {
    const r = await this.row();
    return !!r && r.enabled && !!r.api_key_enc;
  }

  async view() {
    const r = await this.row();
    return {
      enabled: r?.enabled ?? false,
      baseUrl: r?.base_url ?? '',
      secretRef: r?.secret_ref ?? null,
      apiKeySet: !!r?.api_key_enc,
    };
  }

  async put(actorId: string, raw: unknown) {
    const b = asBody(raw);
    const baseUrl = (str(b, 'baseUrl', true) as string).replace(/\/$/, '');
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      return bad('baseUrl is not a URL');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
      bad('baseUrl must be https (http only for localhost)');
    // Vault is not built yet (phase 4): a reference to one of its secrets cannot be checked, so it is refused.
    if (typeof b.secretRef === 'string' && b.secretRef !== '')
      fail(422, 'vault-unavailable', { message: 'Vault is not available yet: send apiKey instead' });
    const old = await this.row();
    let enc = old?.api_key_enc ?? null;
    if (typeof b.apiKey === 'string' && b.apiKey) enc = encryptSecret(b.apiKey);
    await this.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO connector (id, enabled, base_url, secret_ref, api_key_enc) VALUES (1, $1, $2, NULL, $3)
         ON CONFLICT (id) DO UPDATE SET enabled = $1, base_url = $2, secret_ref = NULL, api_key_enc = $3`,
        [bool(b, 'enabled') ?? false, baseUrl, enc],
      );
      await this.audit.log(tx, 'settings.changed', actorId, null, {
        connector: 'invoicerr',
        baseUrl,
        keyChanged: enc !== old?.api_key_enc,
      });
    });
    return this.view();
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.row();
    if (!r?.enabled || !r.api_key_enc) return fail(422, 'no-connector');
    let res: Response;
    try {
      res = await fetch(`${r.base_url}${path}`, {
        method,
        headers: {
          'x-api-key': decryptSecret(r.api_key_enc),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new InvoicerrError(0, 'Invoicerr did not answer');
    }
    const text = await res.text();
    if (!res.ok) throw new InvoicerrError(res.status, text.slice(0, 300));
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** `POST /api/admin/connectors/invoicerr/test`: reachable, and the key is accepted. */
  async test(): Promise<{ ok: boolean; status?: number; message?: string }> {
    if (!(await this.row())) return fail(422, 'no-connector');
    try {
      await this.call('GET', '/api/clients?page=1');
      return { ok: true, status: 200 };
    } catch (err) {
      if (err instanceof InvoicerrError)
        return { ok: false, status: err.status || undefined, message: err.message };
      throw err;
    }
  }

  async customers(q: string): Promise<Array<{ ref: string; name: string }>> {
    const list = await this.call<Array<{ id: string; name: string }>>(
      'GET',
      `/api/clients/search?query=${encodeURIComponent(q)}`,
    );
    return list.slice(0, 20).map((c) => ({ ref: c.id, name: c.name }));
  }

  /**
   * Adds the line to the OLDEST draft invoice of the customer, or to a new draft. Returns Invoicerr's id of the
   * draft (kept on the expense: it protects the expense from being added twice) and where to open it.
   */
  async addLine(customerRef: string, line: RebillLine): Promise<{ invoiceRef: string; invoiceUrl: string }> {
    const r = await this.row();
    if (!r) return fail(422, 'no-connector');
    const list = await this.call<{ items?: InvoicerrDraft[] }>(
      'GET',
      `/api/documents?typeId=invoice&status=draft&clientId=${encodeURIComponent(customerRef)}&sort=createdAt&order=asc&pageSize=1`,
    );
    const draft = list?.items?.[0] ?? null;
    const l = {
      description: line.description,
      quantity: 1,
      unitPrice: line.amountExclTax,
      vatRate: String(line.vatRatePercent),
    };
    const note = line.receiptUrl ? `Justificatif de ${line.description} : ${line.receiptUrl}` : null;
    const data = draft
      ? {
          ...draft.data,
          lines: [...(Array.isArray(draft.data.lines) ? draft.data.lines : []), l],
          ...(note ? { notes: [draft.data.notes, note].filter(Boolean).join('\n') } : {}),
        }
      : {
          client: customerRef,
          issueDate: line.date,
          dueDate: line.date,
          currency: line.currency,
          lines: [l],
          ...(note ? { notes: note } : {}),
        };
    if (draft?.data.currency && draft.data.currency !== line.currency)
      return fail(422, 'currency-mismatch', { message: 'the draft invoice is in another currency' });
    const res = await this.call<{ document?: { id?: string } }>(
      'POST',
      '/api/documents/types/invoice/actions/save-draft',
      {
        ...(draft ? { documentId: draft.id } : {}),
        data,
      },
    );
    const id = res?.document?.id ?? draft?.id;
    if (!id) throw new InvoicerrError(502, 'Invoicerr did not return the draft');
    return { invoiceRef: id, invoiceUrl: `${r.base_url}/documents/invoice/${id}` };
  }

  missing = () => missing('no connector');
}
