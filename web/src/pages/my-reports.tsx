import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  cap1,
  dayLong,
  dayShort,
  Empty,
  ErrorLine,
  eur,
  monthName,
  PageHead,
  type Report,
  StatePill,
  useAct,
  useExpensesConfig,
  useGet,
} from '../lib';
import { ReportEditor } from './report';

interface Page {
  items: Report[];
  counts: Record<string, number>;
}

const TABS: Array<[string, string]> = [
  ['', 'Toutes'],
  ['draft', 'Brouillon'],
  ['submitted', 'Soumises'],
  ['changes_requested', 'Complément demandé'],
  ['approved', 'Approuvées'],
  ['reimbursed', 'Remboursées'],
  ['closed', 'Clôturées'],
];

export function MyReports() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [tab, setTab] = useState('');
  const cfg = useExpensesConfig().data;
  const list = useGet<Page>(`/api/reports?scope=mine&limit=100${tab ? `&state=${tab}` : ''}`);
  const all = useGet<Page>('/api/reports?scope=mine&limit=100');
  const create = useAct<Report, undefined>('POST', '/api/reports', () => ({}));
  const items = list.data?.items ?? [];
  const editable = (all.data?.items ?? []).filter(
    (r) => r.state === 'draft' || r.state === 'changes_requested',
  );
  const [picked, setPicked] = useState<string | null>(null);
  const current = picked ?? editable[0]?.id ?? null;
  const counts = all.data?.counts;
  if (params.get('new') && !create.isPending && !create.isSuccess && !create.isError)
    create.mutate(undefined, { onSuccess: (r) => nav(`/notes/${r.id}`, { replace: true }) });

  return (
    <>
      <PageHead
        title="Mes notes de frais"
        sub="Regroupez vos dépenses en notes et suivez-les jusqu’au remboursement."
        actions={
          cfg?.profile && (
            <button
              type="button"
              className="tk-btn"
              disabled={create.isPending}
              onClick={() => create.mutate(undefined, { onSuccess: (r) => nav(`/notes/${r.id}`) })}
            >
              + Nouvelle note
            </button>
          )
        }
      />
      <ErrorLine error={create.error ?? list.error} />
      <div className="ex-tabs" role="tablist" aria-label="États des notes">
        {TABS.map(([v, l]) => (
          <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}>
            {l} <span className="ex-count">{v ? (counts?.[v] ?? 0) : (counts?.all ?? 0)}</span>
          </button>
        ))}
      </div>
      <div className="ex-tablewrap">
        <table className="ex-table">
          <thead>
            <tr>
              <th scope="col">Note de frais</th>
              <th scope="col">Période</th>
              <th scope="col" className="num">
                Dépenses
              </th>
              <th scope="col" className="num">
                Total TTC
              </th>
              <th scope="col">État</th>
              <th scope="col">
                <span className="tk-sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className={r.id === current ? 'is-selected' : ''}>
                <td className="is-main">
                  <Link className="ex-link" to={`/notes/${r.id}`}>
                    {r.title}
                  </Link>
                  <small>{subline(r)}</small>
                </td>
                <td data-label="Période">{cap1(monthName(r.period))}</td>
                <td className="num" data-label="Dépenses">
                  {r.expenseCount}
                </td>
                <td className="num" data-label="Total TTC">
                  {eur(r.totals.total, r.totals.currency)}
                </td>
                <td data-label="État">
                  <StatePill state={r.state} />
                </td>
                <td>
                  {r.state === 'draft' || r.state === 'changes_requested' ? (
                    <button type="button" className="tk-btn tk-btn--primary" onClick={() => setPicked(r.id)}>
                      Modifier
                    </button>
                  ) : (
                    <Link className="ex-link" to={`/notes/${r.id}`}>
                      Ouvrir
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.data && items.length === 0 && <Empty>Aucune note ici.</Empty>}
      <p className="ex-sub">
        {items.length} notes sur {counts?.all ?? 0}. La note en cours de rédaction est surlignée, elle est
        détaillée plus bas.
      </p>
      {current && (
        <>
          <div className="ex-section">
            <h2>{editable.find((r) => r.id === current)?.title}</h2>
          </div>
          <ReportEditor id={current} />
        </>
      )}
    </>
  );
}

function subline(r: Report): string {
  if (r.state === 'draft')
    return `${r.expenseCount} dépenses${r.capExceededCount ? `, ${r.capExceededCount} plafond dépassé` : ''}`;
  if (r.state === 'approved')
    return `Approuvée le ${dayShort((r.decidedAt ?? '').slice(0, 10))} par ${r.approverName}${r.plannedReimbursementOn ? `, remboursement prévu le ${dayLong(r.plannedReimbursementOn)}` : ''}`;
  if (r.state === 'reimbursed') return `Remboursée le ${r.reimbursedOn ? dayLong(r.reimbursedOn) : ''}`;
  if (r.state === 'closed')
    return `Période clôturée${r.closedAt ? ` le ${dayLong(r.closedAt.slice(0, 10))}` : ''}`;
  if (r.state === 'changes_requested') return `Complément demandé : ${r.reason ?? ''}`;
  if (r.state === 'refused') return `Refusée : ${r.reason ?? ''}`;
  return `Soumise à ${r.approverName ?? ''}`;
}
