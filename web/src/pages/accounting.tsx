import { ApiError } from '@tunako/react';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  Banner,
  Card,
  cap1,
  dayLong,
  ErrorLine,
  type Expense,
  eur,
  Initials,
  monthName,
  PageHead,
  type Period,
  Pill,
  type Report,
  type ReportDetail,
  StatePill,
  useAct,
  useGet,
} from '../lib';

interface Summary {
  toCheck: number;
  toReimburse: { count: number; total: number; currency: string; nextPlannedOn: string | null };
  periods: { open: number; toClose: number; closed: number };
}

function CheckTag({ e }: { e: Expense }) {
  const c = e.receiptCheck;
  if (!c || c.status === 'pending') return <Pill>À contrôler</Pill>;
  if (c.status === 'ok') return <Pill tone="ok">✓ Conforme</Pill>;
  return (
    <span>
      <Pill tone="warn">{c.status === 'returned' ? '⚠ Renvoyé' : '⚠ À revoir'}</Pill>
      {c.note && (
        <small className="ex-sub" style={{ display: 'block' }}>
          {c.note}
        </small>
      )}
    </span>
  );
}

function NoteDialog({
  title,
  onClose,
  onSend,
  error,
}: {
  title: string;
  onClose: () => void;
  onSend: (note: string) => void;
  error: unknown;
}) {
  const [note, setNote] = useState('');
  return (
    <div className="ex-modal" role="dialog" aria-modal="true" aria-labelledby="nd-t">
      <div className="ex-modal__box">
        <h2 className="ex-h2" id="nd-t">
          {title}
        </h2>
        <div className="ex-field" style={{ marginTop: 12 }}>
          <label htmlFor="nd-n">Note pour le salarié (obligatoire)</label>
          <textarea
            id="nd-n"
            className="ex-textarea"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <ErrorLine error={error} />
        <div className="ex-row ex-row--end">
          <button type="button" className="tk-btn" onClick={onClose}>
            Annuler
          </button>
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            disabled={!note.trim()}
            onClick={() => onSend(note.trim())}
          >
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  );
}

function Control({ id }: { id: string }) {
  const r = useGet<ReportDetail>(`/api/reports/${id}`);
  const check = useAct<unknown, { id: string; status: string; note?: string }>(
    'PUT',
    (v) => `/api/expenses/${v.id}/receipt-check`,
    (v) => ({ status: v.status, note: v.note }),
  );
  const validate = useAct('POST', `/api/reports/${id}/validate-receipts`, () => ({}));
  const [dlg, setDlg] = useState<{ id: string; status: 'to_review' | 'returned' } | null>(null);
  const rep = r.data;
  if (!rep) return null;
  const review = rep.expenses.filter(
    (e) => e.receiptCheck?.status === 'to_review' || e.receiptCheck?.status === 'returned',
  ).length;
  const ht = rep.expenses.reduce((s, e) => s + (e.amountExclTaxBase ?? 0), 0);
  return (
    <Card
      title="Contrôle des justificatifs"
      sub={`Note « ${rep.title} » de ${rep.ownerName}, ${eur(rep.totals.total)}. Vous pouvez renvoyer un justificatif au salarié avant de rembourser.`}
    >
      <div className="ex-row">
        <StatePill state={rep.state} />
        {review > 0 && <Pill tone="warn">{`⚠ ${review} justificatif à revoir`}</Pill>}
        <span className="ex-sub" style={{ margin: 0 }}>
          Les comptes viennent des catégories paramétrées dans Réglages.
        </span>
      </div>
      <div className="ex-tablewrap" style={{ marginTop: 12 }}>
        <table className="ex-table">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Fournisseur et libellé</th>
              <th scope="col">Catégorie</th>
              <th scope="col">Compte</th>
              <th scope="col" className="num">
                HT
              </th>
              <th scope="col" className="num">
                TVA
              </th>
              <th scope="col">TVA récupérable</th>
              <th scope="col" className="num">
                TTC
              </th>
              <th scope="col">Justificatif</th>
              <th scope="col">
                <span className="tk-sr-only">Contrôle</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rep.expenses.map((e) => (
              <tr key={e.id}>
                <td data-label="Date" className="no-label">
                  {dayLong(e.date)}
                </td>
                <td className="is-main">
                  <strong>{e.merchant}</strong>
                  {e.description && <small>{e.description}</small>}
                </td>
                <td data-label="Catégorie">{e.categoryName}</td>
                <td data-label="Compte">{e.accountCode}</td>
                <td className="num" data-label="HT">
                  {eur(e.amountExclTaxBase ?? 0)}
                </td>
                <td className="num" data-label="TVA">
                  {e.tax.ratePercent} %<small>{eur(e.tax.amount)}</small>
                </td>
                <td data-label="TVA récupérable">
                  {e.tax.recoverable ? <Pill tone="ok">✓ Oui</Pill> : <Pill tone="warn">Non</Pill>}
                </td>
                <td className="num" data-label="TTC">
                  <strong>{eur(e.amountBase)}</strong>
                </td>
                <td data-label="Justificatif">
                  <CheckTag e={e} />
                </td>
                <td>
                  {!rep.locked && (
                    <span className="ex-row">
                      <button
                        type="button"
                        className="tk-btn tk-btn--small"
                        onClick={() => check.mutate({ id: e.id, status: 'ok' })}
                      >
                        Conforme
                      </button>
                      <button
                        type="button"
                        className="tk-btn tk-btn--small"
                        onClick={() => setDlg({ id: e.id, status: 'to_review' })}
                      >
                        À revoir
                      </button>
                      <button
                        type="button"
                        className="tk-btn tk-btn--small"
                        onClick={() => setDlg({ id: e.id, status: 'returned' })}
                      >
                        Renvoyer
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={4}>
                <strong>Total</strong> {rep.expenseCount} dépenses
              </td>
              <td className="num">{eur(ht)}</td>
              <td colSpan={2} />
              <td className="num">
                <strong>{eur(rep.totals.total)}</strong>
              </td>
              <td colSpan={2}>dont {eur(rep.totals.vatRecoverable)} de TVA récupérable</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="ex-row" style={{ marginTop: 16 }}>
        <button
          type="button"
          className="tk-btn"
          disabled={review > 0 || rep.state !== 'approved' || !!rep.receiptsCheckedAt || validate.isPending}
          onClick={() => validate.mutate(undefined)}
        >
          ✓ Valider le contrôle
        </button>
        <span className="ex-sub" style={{ margin: 0 }}>
          {rep.receiptsCheckedAt
            ? 'Contrôle validé.'
            : rep.drive
              ? `Justificatifs rangés dans Drive / Notes de frais / ${rep.ownerName} / ${rep.period}`
              : ''}
        </span>
      </div>
      <ErrorLine error={check.error ?? validate.error} />
      {dlg && (
        <NoteDialog
          title={dlg.status === 'returned' ? 'Renvoyer le justificatif au salarié' : 'Justificatif à revoir'}
          error={check.error}
          onClose={() => setDlg(null)}
          onSend={(note) =>
            check.mutate({ id: dlg.id, status: dlg.status, note }, { onSuccess: () => setDlg(null) })
          }
        />
      )}
    </Card>
  );
}

function Periods() {
  const periods = useGet<Period[]>('/api/periods?limit=12');
  const [chosen, setChosen] = useState<string | null>(null);
  const cur =
    chosen ?? periods.data?.find((p) => p.state === 'to_close')?.period ?? periods.data?.[0]?.period ?? null;
  const p = periods.data?.find((x) => x.period === cur);
  const detail = useGet<{ items: Report[] }>(cur ? `/api/periods/${cur}` : null);
  const submitted = detail.data?.items.filter((r) => r.state === 'submitted') ?? [];
  const close = useAct<Period & { movedToNext?: number }, string>(
    'POST',
    (v) => `/api/periods/${v}/close`,
    () => ({}),
  );
  const err =
    close.error instanceof ApiError && (close.error.body as { code?: string }).code === 'submitted-reports'
      ? null
      : close.error;
  return (
    <Card title="Périodes comptables" sub="Une période clôturée est verrouillée.">
      <ErrorLine error={periods.error ?? err} />
      <div className="ex-tablewrap">
        <table className="ex-table">
          <thead>
            <tr>
              <th scope="col">Période</th>
              <th scope="col">État</th>
              <th scope="col" className="num">
                Notes
              </th>
              <th scope="col" className="num">
                Total TTC
              </th>
              <th scope="col" className="num">
                TVA récupérable
              </th>
              <th scope="col" className="num">
                Pas encore remboursées
              </th>
              <th scope="col">
                <span className="tk-sr-only">Détail</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {periods.data?.map((x) => (
              <tr key={x.period} className={x.period === cur ? 'is-selected' : ''}>
                <td className="is-main">
                  <strong>{cap1(monthName(x.period))}</strong>
                </td>
                <td data-label="État">
                  {x.state === 'open' ? (
                    <Pill tone="info">Ouverte</Pill>
                  ) : x.state === 'to_close' ? (
                    <Pill tone="warn">⚠ À clôturer</Pill>
                  ) : (
                    <Pill tone="lock">🔒 Clôturée, verrouillée</Pill>
                  )}
                </td>
                <td className="num" data-label="Notes">
                  {x.reports.total}
                </td>
                <td className="num" data-label="Total TTC">
                  {eur(x.total ?? 0)}
                </td>
                <td className="num" data-label="TVA récupérable">
                  {x.vatRecoverable === null ? 'calculée à la clôture' : eur(x.vatRecoverable)}
                </td>
                <td className="num" data-label="Pas encore remboursées">
                  {x.notYetReimbursed}
                </td>
                <td>
                  <button type="button" className="ex-link" onClick={() => setChosen(x.period)}>
                    Détail
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p && (
        <>
          <p className="ex-eyebrow" style={{ marginTop: 24 }}>
            Détail de {monthName(p.period)}
          </p>
          <div className="ex-tablewrap">
            <table className="ex-table">
              <thead>
                <tr>
                  <th scope="col">Salarié</th>
                  <th scope="col">Note</th>
                  <th scope="col">État</th>
                  <th scope="col" className="num">
                    Total TTC
                  </th>
                  <th scope="col" className="num">
                    TVA récupérable
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.data?.items.map((r) => (
                  <tr key={r.id}>
                    <td className="is-main">{r.ownerName}</td>
                    <td data-label="Note">
                      <Link className="ex-link" to={`/notes/${r.id}`}>
                        {r.title}
                      </Link>
                    </td>
                    <td data-label="État">
                      <StatePill state={r.state} />
                    </td>
                    <td className="num" data-label="Total TTC">
                      {eur(r.totals.total)}
                    </td>
                    <td className="num" data-label="TVA récupérable">
                      {eur(r.totals.vatRecoverable)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ex-card" style={{ marginTop: 24 }}>
            <h3 className="ex-h2" style={{ fontSize: 22 }}>
              Que fait la clôture de {monthName(p.period)} ?
            </h3>
            <ul>
              <li>
                <strong>Les notes sont figées</strong> : plus aucune dépense ne change de montant, de
                catégorie ni de justificatif.
              </li>
              <li>
                <strong>Plus aucune modification</strong> par le salarié, le manager ou la comptabilité. La
                période se lit, elle ne se corrige plus.
              </li>
              <li>
                <strong>Les brouillons et les notes renvoyées pour complément</strong> passent sur la période
                ouverte suivante.
              </li>
              <li>
                <strong>L’export définitif est disponible</strong> : le fichier du mois se prépare dans
                Exports.
              </li>
            </ul>
            <div className="ex-row">
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={!p.closable || p.state === 'closed' || close.isPending}
                aria-describedby="close-why"
                onClick={() => close.mutate(p.period)}
              >
                🔒 Clôturer {monthName(p.period)}
              </button>
              <span id="close-why" className="ex-sub" style={{ margin: 0 }}>
                {p.state === 'closed'
                  ? `Période clôturée${p.closedAt ? ` le ${dayLong(p.closedAt.slice(0, 10))}` : ''}.`
                  : submitted.length
                    ? `Bouton inactif : la note « ${submitted[0].title} » de ${submitted[0].ownerName} (${eur(submitted[0].totals.total)}) est encore soumise.${submitted.length > 1 ? ` Et ${submitted.length - 1} autre${submitted.length > 2 ? 's' : ''}.` : ''} Dès qu’elle est approuvée ou refusée, vous pouvez clôturer.`
                    : p.closable
                      ? 'Aucune note soumise : la période peut être clôturée.'
                      : ''}
              </span>
            </div>
            {close.isSuccess && (
              <Banner tone="ok">
                Période clôturée
                {close.data.movedToNext
                  ? `, ${close.data.movedToNext} notes passées sur la période suivante`
                  : ''}
                .
              </Banner>
            )}
            {close.error instanceof ApiError &&
              (close.error.body as { code?: string }).code === 'submitted-reports' && (
                <Banner tone="bad">
                  La clôture est refusée : une note de la période est encore soumise.
                </Banner>
              )}
          </div>
        </>
      )}
    </Card>
  );
}

export function Accounting() {
  const [tab, setTab] = useState<'check' | 'pay' | 'periods'>('pay');
  const summary = useGet<Summary>('/api/accounting/summary');
  const approved = useGet<{ items: Report[] }>('/api/reports?scope=accounting&state=approved&limit=100');
  const [picked, setPicked] = useState<string | null>(null);
  const reimburse = useAct<unknown, string>(
    'POST',
    (id) => `/api/reports/${id}/reimburse`,
    () => ({}),
  );
  const items: Report[] = approved.data?.items ?? [];
  const due = items.filter((r) => r.totals.toReimburse > 0);
  const cur: Report | undefined =
    items.find((r) => r.id === picked) ?? items.find((r) => r.receiptsToReview) ?? items[0];
  const s = summary.data;
  return (
    <>
      <PageHead
        title="Comptabilité"
        sub="Contrôler les justificatifs, noter les remboursements, clôturer les périodes."
      />
      <ErrorLine error={summary.error} />
      <div className="ex-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'check'} onClick={() => setTab('check')}>
          À contrôler <span className="ex-count">{s?.toCheck ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'pay'} onClick={() => setTab('pay')}>
          À rembourser <span className="ex-count">{s?.toReimburse.count ?? 0}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'periods'} onClick={() => setTab('periods')}>
          Périodes{' '}
          <span className="ex-count">
            {(s?.periods.open ?? 0) + (s?.periods.toClose ?? 0) + (s?.periods.closed ?? 0)}
          </span>
        </button>
      </div>
      {tab === 'pay' && (
        <Card
          title="À rembourser"
          sub={
            s?.toReimburse.nextPlannedOn
              ? `Notes approuvées dont le remboursement est prévu à partir du ${dayLong(s.toReimburse.nextPlannedOn)}.`
              : 'Notes approuvées à rembourser.'
          }
        >
          <div className="ex-card ex-row" style={{ gap: 48, boxShadow: 'none' }}>
            <div>
              <div className="ex-sub">Total à rembourser</div>
              <div className="ex-h1">{eur(s?.toReimburse.total ?? 0)}</div>
            </div>
            <div>
              <div className="ex-sub">Date de remboursement</div>
              <div className="ex-h2">
                {s?.toReimburse.nextPlannedOn ? dayLong(s.toReimburse.nextPlannedOn) : '—'}
              </div>
            </div>
            <div>
              <div className="ex-sub">Notes</div>
              <div className="ex-h2">
                {due.length}
                {due.some((r) => r.receiptsToReview)
                  ? `, dont ${due.filter((r) => r.receiptsToReview).length} avec un justificatif à revoir`
                  : ''}
              </div>
            </div>
          </div>
          <div className="ex-tablewrap">
            <table className="ex-table">
              <thead>
                <tr>
                  <th scope="col">Salarié</th>
                  <th scope="col">Note</th>
                  <th scope="col">Justificatifs</th>
                  <th scope="col">Moyens de paiement</th>
                  <th scope="col" className="num">
                    À rembourser
                  </th>
                  <th scope="col">
                    <span className="tk-sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {due.map((r) => (
                  <tr key={r.id}>
                    <td className="is-main">
                      <span className="ex-row">
                        <Initials name={r.ownerName ?? ''} />
                        {r.ownerName}
                      </span>
                    </td>
                    <td data-label="Note">
                      <Link className="ex-link" to={`/notes/${r.id}`}>
                        {r.title}
                      </Link>
                      <small>
                        {r.expenseCount} dépenses, approuvée le{' '}
                        {r.decidedAt ? dayLong(r.decidedAt.slice(0, 10)) : ''} par {r.approverName}
                      </small>
                    </td>
                    <td data-label="Justificatifs">
                      {r.receiptsToReview ? (
                        <Pill tone="warn">{`⚠ ${r.receiptsToReview} justificatif à revoir`}</Pill>
                      ) : r.receiptsCheckedAt ? (
                        <Pill tone="ok">✓ Justificatifs complets</Pill>
                      ) : (
                        <Pill>À contrôler</Pill>
                      )}
                    </td>
                    <td data-label="Moyens de paiement">
                      Avance du salarié : <strong>{eur(r.totals.toReimburse)}</strong>
                      <small>Payé par l’entreprise : {eur(r.totals.companyPaid)}</small>
                    </td>
                    <td className="num" data-label="À rembourser">
                      <strong>{eur(r.totals.toReimburse)}</strong>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="tk-btn"
                        disabled={reimburse.isPending}
                        onClick={() => reimburse.mutate(r.id)}
                      >
                        ✓ Marquer remboursée
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {due.length === 0 && <p className="ex-empty">Rien à rembourser.</p>}
          <Banner>
            <strong>Aucun paiement depuis Expenses.</strong> Expenses ne fait aucun paiement. Vous faites le
            virement depuis votre banque, puis vous notez ici que la note est remboursée : « Marquer
            remboursée » enregistre seulement la date.
          </Banner>
          <ErrorLine error={reimburse.error} />
        </Card>
      )}
      {(tab === 'check' || tab === 'pay') && cur && <Control id={cur.id} />}
      {(tab === 'check' || tab === 'pay') && items.length > 1 && (
        <div className="ex-field">
          <label htmlFor="ctl">Note à contrôler</label>
          <select id="ctl" className="ex-select" value={cur?.id} onChange={(e) => setPicked(e.target.value)}>
            {items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.ownerName} : {r.title}
              </option>
            ))}
          </select>
        </div>
      )}
      {(tab === 'check' || tab === 'pay') && !cur && tab === 'check' && (
        <p className="ex-empty">Aucune note approuvée à contrôler.</p>
      )}
      {tab === 'periods' && <Periods />}
    </>
  );
}
