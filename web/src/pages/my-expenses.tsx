import { type DragEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  Banner,
  cap1,
  dayLong,
  dayShort,
  Empty,
  ErrorLine,
  type Expense,
  eur,
  monthName,
  PageHead,
  Pill,
  Read,
  ReceiptLink,
  type Report,
  StatePill,
  useAct,
  useExpensesConfig,
  useGet,
  useUpload,
} from '../lib';

interface Page {
  items: Expense[];
  totals: {
    toReimburse: number;
    awaitingApproval: number;
    notYetSubmitted: number;
    notYetSubmittedCount: number;
    unattachedCount: number;
    nextReimbursementOn: string | null;
    currency: string;
  };
}

const STATES = [
  ['', 'Tous les états'],
  ['unattached', 'Hors note'],
  ['draft', 'Brouillon'],
  ['submitted', 'Soumise'],
  ['changes_requested', 'Complément demandé'],
  ['approved', 'Approuvée'],
  ['reimbursed', 'Remboursée'],
  ['closed', 'Clôturée'],
  ['unreadable', 'Reçu illisible'],
];

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="ex-tile">
      <div className="ex-tile__label">{label}</div>
      <div className="ex-tile__value">{value}</div>
      <div className="ex-tile__note">{note}</div>
    </div>
  );
}

function DropZone() {
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const [over, setOver] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function send(files: File[]) {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    try {
      // Several files are the pages of one receipt (a long ticket photographed in parts).
      const ids: string[] = [];
      for (const [i, file] of files.entries()) ids.push((await upload.mutateAsync({ file, page: i + 1 })).id);
      nav(`/depenses/nouvelle?receipts=${ids.join(',')}`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void send([...e.dataTransfer.files]);
  };
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the button inside is the keyboard path */}
      <div
        className={`ex-drop${over ? ' is-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <div className="ex-drop__text">
          <h2>Glissez vos reçus ici</h2>
          <p className="ex-sub">
            Photos et PDF. Chaque fichier est rangé dans Drive (Notes de frais) et lu automatiquement : date,
            fournisseur et montant sont préremplis, vous vérifiez avant d’enregistrer.
          </p>
        </div>
        <input
          ref={input}
          type="file"
          accept="image/*,application/pdf"
          multiple
          hidden
          aria-label="Choisir des fichiers"
          onChange={(e) => void send([...(e.target.files ?? [])])}
        />
        <button type="button" className="tk-btn" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? 'Envoi…' : 'Choisir des fichiers'}
        </button>
      </div>
      <ErrorLine error={error} />
    </>
  );
}

function AddToReport({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const nav = useNavigate();
  const drafts = useGet<{ items: Report[] }>('/api/reports?scope=mine&state=draft');
  const create = useAct<Report, string[]>('POST', '/api/reports', (v) => ({ expenseIds: v }));
  const [target, setTarget] = useState('new');
  const api = useAct<unknown, { id: string; ids: string[] }>(
    'PUT',
    (v) => `/api/reports/${v.id}/expenses`,
    (v) => ({ expenseIds: v.ids }),
  );
  const detail = useGet<{ expenses: Expense[] }>(target !== 'new' ? `/api/reports/${target}` : null);
  async function go() {
    if (target === 'new') {
      const r = await create.mutateAsync(ids);
      nav(`/notes/${r.id}`);
    } else {
      const keep = (detail.data?.expenses ?? []).map((e) => e.id);
      await api.mutateAsync({ id: target, ids: [...keep, ...ids] });
      nav(`/notes/${target}`);
    }
    onDone();
  }
  return (
    <div className="ex-row">
      <label className="tk-sr-only" htmlFor="addto">
        Note de destination
      </label>
      <select
        id="addto"
        className="ex-select"
        style={{ width: 'auto' }}
        value={target}
        onChange={(e) => setTarget(e.target.value)}
      >
        <option value="new">Nouvelle note</option>
        {drafts.data?.items.map((r) => (
          <option key={r.id} value={r.id}>
            {r.title}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="tk-btn tk-btn--primary"
        disabled={create.isPending || api.isPending || (target !== 'new' && !detail.data)}
        onClick={() => void go()}
      >
        + Ajouter à une note
      </button>
      <ErrorLine error={create.error ?? api.error} />
    </div>
  );
}

function Row({ e, selected, toggle }: { e: Expense; selected: boolean; toggle: (id: string) => void }) {
  const cap = e.warnings.find((w) => w.kind === 'cap');
  const unreadable = e.warnings.some((w) => w.kind === 'receipt-unreadable');
  const noReceipt = e.receipts.length === 0;
  return (
    <tr className={unreadable ? 'is-bad' : selected ? 'is-selected' : ''}>
      <td data-label="Sélection" className="no-label">
        {e.state === 'unattached' || e.state === 'draft' || e.state === 'changes_requested' ? (
          <input
            type="checkbox"
            checked={selected}
            onChange={() => toggle(e.id)}
            aria-label={`Sélectionner ${e.merchant}, ${eur(e.amountBase)}`}
          />
        ) : null}
      </td>
      <td data-label="Date" className="no-label">
        {dayShort(e.date)}
      </td>
      <td className="is-main">
        <Link to={`/depenses/${e.id}`} className="ex-link">
          {e.merchant}
        </Link>
        {e.description && <small>{e.description}</small>}
        {e.readFields.length > 0 && <Read />}
        {cap?.cap && <Pill tone="warn">{`⚠ Plafond dépassé de ${eur(cap.cap.excess)}`}</Pill>}
      </td>
      <td data-label="Catégorie">{e.categoryName}</td>
      <td className="num" data-label="Montant TTC">
        {eur(e.amountBase)}
        {e.fx && <small>{`${e.fx.originalAmount} ${e.fx.originalCurrency}`}</small>}
      </td>
      <td data-label="Note de frais">{e.reportTitle ?? 'Aucune'}</td>
      <td data-label="État">
        {unreadable ? <Pill tone="bad">⚠ Reçu illisible</Pill> : <StatePill state={e.state} />}
      </td>
      <td data-label="Reçu">
        {unreadable || noReceipt ? (
          <Link to={`/depenses/${e.id}`} className="tk-btn tk-btn--small">
            {unreadable ? 'Reprendre la photo' : 'Ajouter un reçu'}
          </Link>
        ) : (
          <ReceiptLink expense={e} />
        )}
      </td>
    </tr>
  );
}

export function MyExpenses() {
  const config = useExpensesConfig();
  const [q, setQ] = useState('');
  const [state, setState] = useState('');
  const [range, setRange] = useState('3');
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const path = `/api/expenses?scope=mine&limit=200${state ? `&state=${state}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const list = useGet<Page>(path);
  const t = list.data?.totals;
  const items = (list.data?.items ?? []).filter((e) => {
    if (range === 'all') return true;
    const from = new Date();
    from.setMonth(from.getMonth() - (Number(range) - 1), 1);
    return e.date >= `${from.toISOString().slice(0, 8)}01`;
  });
  const months = [...new Set(items.map((e) => e.date.slice(0, 7)))].sort().reverse();
  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const chosen = items.filter((e) => selected.includes(e.id));
  const base = config.data?.baseCurrency ?? 'EUR';

  return (
    <>
      <PageHead
        title="Mes dépenses"
        sub={`Vos reçus et vos dépenses, mois par mois. Aujourd’hui, ${dayLong(new Date().toISOString().slice(0, 10))}.`}
      />
      <div className="ex-tiles">
        <Tile
          label="À rembourser"
          value={eur(t?.toReimburse ?? 0, base)}
          note={t?.toReimburse ? 'Notes approuvées, avance du salarié' : 'Rien à rembourser'}
        />
        <Tile
          label="En attente d’approbation"
          value={eur(t?.awaitingApproval ?? 0, base)}
          note={t?.awaitingApproval ? 'Notes soumises' : 'Aucune note soumise'}
        />
        <Tile
          label="Pas encore soumis"
          value={eur(t?.notYetSubmitted ?? 0, base)}
          note={`${t?.notYetSubmittedCount ?? 0} dépenses, dont ${t?.unattachedCount ?? 0} hors note`}
        />
        <Tile
          label="Prochain remboursement"
          value={t?.nextReimbursementOn ? dayLong(t.nextReimbursementOn) : '—'}
          note={
            t?.nextReimbursementOn
              ? 'Date prévue'
              : `Prévu le ${dayLong(config.data?.reimbursementIfApprovedToday ?? '2000-01-01')} si approuvée aujourd’hui`
          }
        />
      </div>

      <DropZone />

      <div className="ex-cols" style={{ marginBottom: 24 }}>
        <div className="ex-field" style={{ margin: 0 }}>
          <label htmlFor="q">Rechercher une dépense</label>
          <input
            id="q"
            className="ex-input"
            type="search"
            value={q}
            placeholder="Fournisseur, catégorie ou montant"
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="ex-field" style={{ margin: 0 }}>
          <label htmlFor="state">État</label>
          <select id="state" className="ex-select" value={state} onChange={(e) => setState(e.target.value)}>
            {STATES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="ex-field" style={{ margin: 0 }}>
          <label htmlFor="range">Période</label>
          <select id="range" className="ex-select" value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="3">Les 3 derniers mois</option>
            <option value="12">Les 12 derniers mois</option>
            <option value="all">Tout</option>
          </select>
        </div>
      </div>

      <ErrorLine error={list.error} />
      {list.data && items.length === 0 && (
        <Empty>Aucune dépense. Glissez un reçu ci-dessus ou saisissez une dépense à la main.</Empty>
      )}

      {months.map((m, i) => {
        const rows = items.filter((e) => e.date.startsWith(m));
        const total = rows.reduce((s, e) => s + e.amountBase, 0);
        const unread = rows.filter((e) => e.warnings.some((w) => w.kind === 'receipt-unreadable')).length;
        const expanded = open[m] ?? i === 0;
        const reports = [...new Set(rows.map((r) => r.reportTitle).filter(Boolean))];
        return (
          <section key={m} aria-label={cap1(monthName(m))}>
            <div className="ex-section">
              <h2>{cap1(monthName(m))}</h2>
              <span
                className="ex-sub"
                style={{ margin: 0 }}
              >{`${rows.length} lignes : ${rows.length} dépenses, ${eur(total, base)}${unread ? `, et ${unread} reçu à reprendre` : ''}`}</span>
              <button
                type="button"
                className="ex-link"
                aria-expanded={expanded}
                onClick={() => setOpen({ ...open, [m]: !expanded })}
              >
                {expanded ? 'Réduire' : 'Afficher les lignes'}
              </button>
            </div>
            {expanded && (
              <>
                {chosen.length > 0 && i === 0 && (
                  <Banner tone="info">
                    <div className="ex-row ex-row--between">
                      <strong>{`${chosen.length} dépenses sélectionnées, ${eur(
                        chosen.reduce((s, e) => s + e.amountBase, 0),
                        base,
                      )}`}</strong>
                      <span className="ex-row">
                        <button type="button" className="ex-link" onClick={() => setSelected([])}>
                          Tout désélectionner
                        </button>
                        <AddToReport ids={selected} onDone={() => setSelected([])} />
                      </span>
                    </div>
                  </Banner>
                )}
                <div className="ex-tablewrap">
                  <table className="ex-table">
                    <thead>
                      <tr>
                        <th scope="col">
                          <span className="tk-sr-only">Sélection</span>
                        </th>
                        <th scope="col">Date</th>
                        <th scope="col">Fournisseur</th>
                        <th scope="col">Catégorie</th>
                        <th scope="col" className="num">
                          Montant TTC
                        </th>
                        <th scope="col">Note de frais</th>
                        <th scope="col">État</th>
                        <th scope="col">Reçu</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((e) => (
                        <Row key={e.id} e={e} selected={selected.includes(e.id)} toggle={toggle} />
                      ))}
                    </tbody>
                  </table>
                </div>
                {reports.length > 0 && (
                  <p className="ex-sub">
                    Dans{' '}
                    {reports.map((r, k) => (
                      <span key={r}>
                        {k > 0 && ', '}« {r} »
                      </span>
                    ))}
                    .
                  </p>
                )}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
