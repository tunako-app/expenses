import { useState } from 'react';
import {
  Banner,
  dayShort,
  ErrorLine,
  eur,
  Initials,
  PageHead,
  Pill,
  type Report,
  StatePill,
  useAct,
  useGet,
} from '../lib';
import { ReportView } from './report';

interface Page {
  items: Report[];
}

export function Approve() {
  const [tab, setTab] = useState<'submitted' | 'changes_requested'>('submitted');
  const [person, setPerson] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const list = useGet<Page>('/api/reports?scope=to-approve&limit=100');
  const approve = useAct<Array<{ reportId: string; status: string }>, string[]>(
    'POST',
    '/api/reports/approve',
    (ids) => ({ reportIds: ids }),
  );
  const all = list.data?.items ?? [];
  const shown = all.filter((r) => r.state === tab && (!person || r.ownerId === person));
  const people = [...new Map(all.map((r) => [r.ownerId, r.ownerName ?? r.ownerId])).entries()];
  const back = all.filter((r) => r.state === 'changes_requested');
  const subm = all.filter((r) => r.state === 'submitted');
  const chosen = shown.filter((r) => sel.includes(r.id));
  const current = open ?? shown[0]?.id ?? null;

  return (
    <>
      <PageHead
        title="À approuver"
        sub="Les notes de frais de votre équipe. Vous êtes l’approbateur indiqué dans leur fiche People."
      />
      <div className="ex-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'submitted'}
          onClick={() => setTab('submitted')}
        >
          À approuver <span className="ex-count">{subm.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'changes_requested'}
          onClick={() => setTab('changes_requested')}
        >
          Complément demandé <span className="ex-count">{back.length}</span>
        </button>
      </div>
      {back.length > 0 && tab === 'submitted' && (
        <Banner>
          Dans « Complément demandé » :{' '}
          {back.map((r) => `${r.ownerName}, « ${r.title} », ${eur(r.totals.total)}`).join(' ; ')}, en attente
          d’un complément.
        </Banner>
      )}
      <ErrorLine error={list.error ?? approve.error} />
      <div className="ex-row" style={{ marginBottom: 16 }}>
        <div className="ex-field" style={{ margin: 0 }}>
          <label htmlFor="person">Personne</label>
          <select
            id="person"
            className="ex-select"
            value={person}
            onChange={(e) => setPerson(e.target.value)}
          >
            <option value="">Toute l’équipe</option>
            {people.map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <span className="ex-muted" style={{ marginLeft: 'auto' }}>
          {shown.length} notes sur {all.length}, {eur(shown.reduce((s, r) => s + r.totals.total, 0))} au total
        </span>
      </div>
      {tab === 'submitted' && (
        <div className="ex-card ex-row ex-row--between" style={{ padding: 12 }}>
          <label className="ex-check">
            <input
              type="checkbox"
              checked={shown.length > 0 && chosen.length === shown.length}
              onChange={(e) => setSel(e.target.checked ? shown.map((r) => r.id) : [])}
            />{' '}
            <strong>Tout sélectionner</strong>
          </label>
          <span className="ex-muted">
            {chosen.length} notes sélectionnées, {eur(chosen.reduce((s, r) => s + r.totals.total, 0))} au
            total
          </span>
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            disabled={!chosen.length || approve.isPending}
            onClick={() =>
              approve.mutate(
                chosen.map((r) => r.id),
                { onSuccess: () => setSel([]) },
              )
            }
          >
            ✓ Approuver la sélection ({chosen.length})
          </button>
        </div>
      )}
      <div className="ex-tablewrap">
        <table className="ex-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="tk-sr-only">Sélection</span>
              </th>
              <th scope="col">Personne</th>
              <th scope="col">Note et période</th>
              <th scope="col" className="num">
                Dépenses
              </th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Soumise</th>
              <th scope="col">Remarque</th>
              <th scope="col">État</th>
              <th scope="col">
                <span className="tk-sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={r.id === current ? 'is-selected' : ''}>
                <td className="no-label">
                  {tab === 'submitted' && (
                    <input
                      type="checkbox"
                      checked={sel.includes(r.id)}
                      onChange={() =>
                        setSel(sel.includes(r.id) ? sel.filter((x) => x !== r.id) : [...sel, r.id])
                      }
                      aria-label={`Sélectionner ${r.title} de ${r.ownerName}`}
                    />
                  )}
                </td>
                <td className="is-main">
                  <span className="ex-row">
                    <Initials name={r.ownerName ?? ''} />
                    {r.ownerName}
                  </span>
                </td>
                <td data-label="Note">
                  <strong>{r.title}</strong>
                  <small>
                    {r.from
                      ? `${dayShort(r.from)}${r.to && r.to !== r.from ? ` au ${dayShort(r.to)}` : ''}`
                      : r.period}
                  </small>
                </td>
                <td className="num" data-label="Dépenses">
                  {r.expenseCount}
                </td>
                <td className="num" data-label="Total">
                  <strong>{eur(r.totals.total)}</strong>
                </td>
                <td data-label="Soumise">
                  {r.submittedAt ? `Soumise le ${dayShort(r.submittedAt.slice(0, 10))}` : ''}
                </td>
                <td data-label="Remarque">
                  {r.capExceededCount ? <Pill tone="warn">⚠ Plafond dépassé</Pill> : null}
                  {r.rebillable ? <Pill tone="info">Refacturable</Pill> : null}
                  {!r.capExceededCount && !r.rebillable ? 'Aucune remarque' : null}
                </td>
                <td data-label="État">
                  <StatePill state={r.state} />
                </td>
                <td>
                  <button type="button" className="tk-btn" onClick={() => setOpen(r.id)}>
                    Ouvrir
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length === 0 && <p className="ex-empty">Aucune note ne vous attend.</p>}
      {current && (
        <div style={{ marginTop: 32 }}>
          <ReportView id={current} embedded />
        </div>
      )}
      <div className="ex-card" style={{ background: 'var(--sunken)' }}>
        <div className="ex-row ex-row--between">
          <div>
            <strong>Suppléant pendant un congé</strong> <Pill>V2</Pill>
            <p className="ex-sub">Vos approbations passent à la personne désignée pendant votre absence.</p>
          </div>
        </div>
      </div>
    </>
  );
}
