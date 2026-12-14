import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, useApi, useConfig, useUser } from '@tunako/react';
import { type ReactNode, useMemo } from 'react';

// ---- types: what the pages read from the API (openapi/expenses.yaml) ----

export type ReportState =
  | 'draft'
  | 'submitted'
  | 'changes_requested'
  | 'approved'
  | 'refused'
  | 'reimbursed'
  | 'closed';
export interface Cap {
  amount: number;
  unit: 'expense' | 'night' | 'guest' | 'day';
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
export interface Warning {
  kind: 'duplicate' | 'cap' | 'no-receipt' | 'receipt-unreadable';
  message: string;
  duplicateOf?: string | null;
  cap?: {
    limit: number;
    unit: Cap['unit'];
    excess: number;
    reasonRequired: boolean;
    reason: string | null;
  } | null;
}
export interface Reading {
  status: 'pending' | 'read' | 'unreadable' | 'skipped';
  engine?: 'local' | 'ai';
  fields?: {
    date?: string;
    merchant?: string;
    amount?: number;
    currency?: string;
    vatAmount?: number;
    vatRatePercent?: number;
  };
}
export interface Receipt {
  id: string;
  fileUrn: string;
  name: string;
  mimeType: string;
  page: number;
  expenseId?: string | null;
  reading: Reading;
  driveFolderUrn?: string;
}
export interface Expense {
  id: string;
  urn: string;
  ownerId: string;
  ownerName?: string;
  date: string;
  merchant: string;
  description?: string | null;
  categoryId: string;
  categoryName?: string;
  accountCode?: string;
  amount: { amount: number; currency: string };
  amountBase: number;
  fx?: {
    rate: number;
    rateDate: string;
    source: string;
    originalAmount: number;
    originalCurrency: string;
  } | null;
  tax: { ratePercent: number; amount: number; recoverable: boolean };
  amountExclTaxBase?: number;
  paymentMeans: 'employee_advance' | 'company_paid';
  units?: number | null;
  comment?: string | null;
  state: ReportState | 'unattached';
  reportId?: string | null;
  reportTitle?: string | null;
  receipts: Receipt[];
  readFields: string[];
  warnings: Warning[];
  capReason?: string | null;
  rebill?: {
    rebillable: boolean;
    customer?: { ref?: string | null; name: string } | null;
    status?: 'none' | 'pending' | 'billed';
    invoiceRef?: string | null;
    invoiceUrl?: string | null;
  };
  receiptCheck?: { status: 'pending' | 'ok' | 'to_review' | 'returned'; note?: string | null };
  locked?: boolean;
}
export interface Report {
  id: string;
  urn: string;
  title: string;
  ownerId: string;
  ownerName?: string;
  state: ReportState;
  period: string;
  from?: string | null;
  to?: string | null;
  approverId?: string | null;
  approverName?: string | null;
  totals: {
    total: number;
    currency: string;
    vatRecoverable: number;
    toReimburse: number;
    companyPaid: number;
  };
  expenseCount: number;
  capExceededCount?: number;
  rebillable?: { count: number; customers: string[] } | null;
  reason?: string | null;
  submittedAt?: string | null;
  decidedAt?: string | null;
  decidedBy?: string | null;
  plannedReimbursementOn?: string | null;
  reimbursedOn?: string | null;
  receiptsCheckedAt?: string | null;
  receiptsToReview?: number;
  closedAt?: string | null;
  locked?: boolean;
  createdAt: string;
}
export interface ReportDetail extends Report {
  expenses: Expense[];
  unattached?: Expense[];
  drive?: { folderUrn: string };
}
export interface ReportCheck {
  code: string;
  status: 'ok' | 'warning' | 'blocking';
  message: string;
  expenseIds?: string[];
}
export interface ExpensesConfig {
  roles: { approver: boolean; accountant: boolean; finance: boolean; admin?: boolean };
  profile: {
    userId: string;
    name: string;
    approver: { userId: string | null; name: string | null; source: string };
    situation: string;
    endsOn?: string | null;
  } | null;
  categories: Category[];
  baseCurrency: string;
  currencies: string[];
  policy: { receiptRequired: boolean; capReasonRequired: boolean; warnBeforeSubmit: boolean };
  reimbursementIfApprovedToday: string;
  apps: { chat: boolean; mail: boolean; ai: boolean; people: boolean; invoicerr: boolean };
}
export interface Period {
  period: string;
  state: 'open' | 'to_close' | 'closed';
  reports: Record<string, number>;
  expenseCount: number;
  total?: number;
  vatRecoverable: number | null;
  notYetReimbursed?: number;
  closable: boolean;
  blockedBy?: { submittedReports: number } | null;
  closedAt?: string | null;
  exportedAt?: string | null;
}

// ---- the API ----

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function useExpensesApi() {
  const api = useApi('expenses');
  return useMemo(() => {
    async function send<T>(method: Method, path: string, body?: unknown): Promise<T> {
      if (method === 'GET') return api.get<T>(path);
      if (method === 'POST') return api.post<T>(path, body);
      if (method === 'PUT') return api.put<T>(path, body);
      if (method === 'PATCH') return api.patch<T>(path, body);
      return api.del<T>(path);
    }
    return { send };
  }, [api]);
}

export function useGet<T>(path: string | null, options: { enabled?: boolean; refetchMs?: number } = {}) {
  const api = useExpensesApi();
  return useQuery({
    queryKey: ['expenses', path],
    queryFn: () => api.send<T>('GET', path as string),
    enabled: path !== null && options.enabled !== false,
    refetchInterval: options.refetchMs,
  });
}

/** A write, then every `expenses` query is read again. */
export function useAct<T = unknown, V = unknown>(
  method: Method,
  path: string | ((v: V) => string),
  body?: (v: V) => unknown,
) {
  const api = useExpensesApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) =>
      api.send<T>(method, typeof path === 'function' ? path(v) : path, body ? body(v) : v),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['expenses'] }),
  });
}

/**
 * LOCAL WORKAROUND, a candidate for @tunako/react: `Api.request` always sets a JSON content type when there is a
 * body, which breaks a multipart upload (no boundary), and the session is not exported. So the access token is read
 * where the kit's own sign-in keeps it (`oidc.user:<issuer>:<clientId>` in localStorage). An `Api.upload` or an
 * exported `useSession` would replace this.
 */
function useTokenReader() {
  const config = useConfig() as unknown as { issuer: string; clientId: string };
  return () => {
    const raw = window.localStorage.getItem(`oidc.user:${config.issuer}:${config.clientId}`);
    const token = raw ? (JSON.parse(raw) as { access_token?: string }).access_token : undefined;
    if (!token) throw new Error('Session expirée : rechargez la page.');
    return token;
  };
}

/** An upload: multipart, so the token is added here. */
export function useUpload() {
  const api = useApi('expenses');
  const token = useTokenReader();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { file: File; clientId?: string; expenseId?: string; page?: number }) => {
      const form = new FormData();
      form.set('file', v.file);
      if (v.clientId) form.set('clientId', v.clientId);
      if (v.expenseId) form.set('expenseId', v.expenseId);
      if (v.page) form.set('page', String(v.page));
      const res = await fetch(`${api.baseUrl}/api/receipts`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token()}` },
        body: form,
      });
      const text = await res.text();
      const body = text ? JSON.parse(text) : undefined;
      if (!res.ok) throw new ApiError(res.status, body);
      return body as Receipt;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['expenses'] }),
  });
}

export function useExpensesConfig() {
  return useGet<ExpensesConfig>('/api/config');
}

const REASONS: Record<string, string> = {
  'period-closed': 'La période est clôturée : plus aucune modification.',
  'employee-left': 'Votre départ est enregistré : plus de nouvelle dépense.',
  'drive-unavailable': 'Drive ne répond pas : le justificatif ne peut pas être rangé pour le moment.',
  'no-approver': "Aucun approbateur : votre fiche People n'a pas de manager.",
  'submitted-reports': 'Une note de la période est encore soumise.',
  'no-rate': 'Aucun taux de change connu pour cette devise ce jour-là.',
  'no-connector': "Invoicerr n'est pas connecté.",
  'unsupported-type': 'Ce fichier n’est ni une image ni un PDF.',
  'too-large': 'Ce fichier est trop volumineux.',
};

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const b = err.body as { message?: string | string[]; code?: string } | string | undefined;
    if (typeof b === 'object' && b?.code && REASONS[b.code]) return REASONS[b.code];
    if (err.status === 413) return REASONS['too-large'];
    if (err.status === 415) return REASONS['unsupported-type'];
    const m = typeof b === 'string' ? b : b?.message;
    return `${Array.isArray(m) ? m.join(' ; ') : (m ?? 'Erreur')} (${err.status})`;
  }
  return err instanceof Error ? err.message : String(err);
}

export const errorCode = (err: unknown): string | undefined =>
  err instanceof ApiError && typeof err.body === 'object' && err.body
    ? (err.body as { code?: string }).code
    : undefined;

// ---- French formatting ----

export function eur(n: number, currency = 'EUR'): string {
  const v = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  return `${v.replace(/ /g, ' ')} ${currency === 'EUR' ? '€' : currency}`;
}
const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];
const SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
];
export const monthName = (period: string) => `${MONTHS[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const dayShort = (d: string) => `${Number(d.slice(8))} ${SHORT[Number(d.slice(5, 7)) - 1]}`;
export const dayLong = (d: string) =>
  `${Number(d.slice(8))} ${SHORT[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
export const stamp = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${SHORT[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')} h ${String(d.getMinutes()).padStart(2, '0')}`;
};
export const stampShort = (iso: string) => dayShort(iso.slice(0, 10));
export const today = () => new Date().toISOString().slice(0, 10);

export const STATE_LABEL: Record<ReportState | 'unattached', string> = {
  draft: 'Brouillon',
  submitted: 'Soumise',
  changes_requested: 'Complément demandé',
  approved: 'Approuvée',
  refused: 'Refusée',
  reimbursed: 'Remboursée',
  closed: 'Clôturée',
  unattached: 'Hors note',
};
const STATE_TONE: Record<string, string> = {
  submitted: 'info',
  changes_requested: 'warn',
  approved: 'ok',
  reimbursed: 'ok',
  refused: 'bad',
  closed: 'lock',
};
const STATE_MARK: Record<string, string> = { approved: '✓ ', reimbursed: '✓ ', closed: '🔒 ' };

export const CAP_UNIT: Record<Cap['unit'], string> = {
  expense: 'par dépense',
  night: 'par nuit',
  guest: 'par convive',
  day: 'par jour',
};
export const capText = (c: Cap | null | undefined, name?: string) =>
  c ? `${eur(c.amount)} ${name === 'Repas' ? 'par repas' : CAP_UNIT[c.unit]}` : 'Sans plafond';

// ---- small components ----

export function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'info' | 'ok' | 'warn' | 'bad' | 'lock';
  children: ReactNode;
}) {
  return <span className={`ex-pill ex-pill--${tone}`}>{children}</span>;
}

/** The state is a word (never a colour alone), with a mark for the states that matter. */
export function StatePill({ state }: { state: ReportState | 'unattached' }) {
  return (
    <Pill
      tone={(STATE_TONE[state] ?? 'neutral') as 'neutral'}
    >{`${STATE_MARK[state] ?? ''}${STATE_LABEL[state]}`}</Pill>
  );
}

export function Banner({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warn' | 'bad' | 'ok';
  children: ReactNode;
}) {
  return (
    <div className={`ex-banner ex-banner--${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Card({
  title,
  sub,
  children,
  aside,
  className = '',
}: {
  title?: string;
  sub?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`ex-card ${className}`}>
      {title && (
        <header className="ex-card__head">
          <div>
            <h2 className="ex-h2">{title}</h2>
            {sub && <p className="ex-sub">{sub}</p>}
          </div>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ex-pagehead">
      <div>
        <h1 className="ex-h1">{title}</h1>
        {sub && <p className="ex-sub">{sub}</p>}
      </div>
      {actions && <div className="ex-pagehead__actions">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="ex-empty">{children}</p>;
}

export function ErrorLine({ error }: { error: unknown }) {
  return error ? <Banner tone="bad">{errorText(error)}</Banner> : null;
}

export function Initials({ name }: { name: string }) {
  const i = name
    .split(/\s+/)
    .map((p) => p.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className="ex-avatar" aria-hidden="true">
      {i}
    </span>
  );
}

/** A link to the file in Drive: the receipt is Drive's, Expenses keeps only the reference. */
export function useDriveUrl() {
  const config = useConfig();
  const base = (config.apps.drive ?? '').replace(/\/$/, '');
  return (urn: string) => `${base}/r/${urn}`;
}

export function ReceiptLink({ expense, label = 'Voir le reçu' }: { expense: Expense; label?: string }) {
  const drive = useDriveUrl();
  const r = expense.receipts[0];
  if (!r) return <span className="ex-muted">Aucun reçu</span>;
  return (
    <a href={drive(r.fileUrn)} target="_blank" rel="noreferrer" className="ex-link">
      {label}
      <span className="tk-sr-only"> de {expense.merchant}</span>
    </a>
  );
}

export const Read = () => <span className="ex-read">Lu sur le reçu</span>;

export function useMe() {
  return useUser();
}
