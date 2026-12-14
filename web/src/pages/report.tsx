import { useUser } from '@tunako/react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Banner,
  Card,
  cap1,
  dayLong,
  dayShort,
  Empty,
  ErrorLine,
  type Expense,
  eur,
  Initials,
  monthName,
  PageHead,
  Pill,
  ReceiptLink,
  type ReportCheck,
  type ReportDetail,
  StatePill,
  stamp,
  useAct,
  useDriveUrl,
  useExpensesConfig,
  useGet,
} from '../lib';

const _num = (s: string) => Number(s.replace(',', '.'));

interface HistoryEntry {
  id: string;
  at: string;
  type: string;
  actorId: string;
  detail?: Record<string, unknown>;
}
interface Comment {
  id: string;
  authorId: string;
  authorName?: string;
  text: string;
  createdAt: string;
}

function Steps({ r }: { r: ReportDetail }) {
  const order = ['draft', 'submitted', 'approved', 'reimbursed', 'closed'];
  const at = order.indexOf(
    r.state === 'changes_requested' ? 'submitted' : r.state === 'refused' ? 'approved' : r.state,
  );
  const steps = [
    { label: 'Brouillon', note: `Créée le ${dayShort(r.createdAt.slice(0, 10))}` },
    { label: 'Soumise', note: r.submittedAt ? `Le ${dayShort(r.submittedAt.slice(0, 10))}` : 'À venir' },
    r.state === 'refused'
      ? { label: 'Refusée', note: r.decidedAt ? `Le ${dayShort(r.decidedAt.slice(0, 10))}` : '', bad: true }
      : {
          label: 'Approuvée',
          note:
            r.state === 'changes_requested'
              ? 'Complément demandé'
              : r.decidedAt && at >= 2
                ? `Le ${dayShort(r.decidedAt.slice(0, 10))} par ${r.approverName ?? ''}`
                : 'À venir',
        },
    {
      label: 'Remboursée',
      note: r.reimbursedOn
        ? `Le ${dayShort(r.reimbursedOn)}`
        : r.plannedReimbursementOn
          ? `Prévu le ${dayShort(r.plannedReimbursementOn)}`
          : 'À venir',
    },
    { label: 'Clôturée', note: r.closedAt ? `Le ${dayShort(r.closedAt.slice(0, 10))}` : 'À venir' },
  ];
  return (
    <ol className="ex-steps" aria-label="Avancement de la note">
      {steps.map((s, i) => (
        <li
          key={s.label}
          className={
            'bad' in s && s.bad
              ? 'is-bad'
              : i <= at && !(r.state === 'changes_requested' && i === 2)
                ? 'is-done'
                : ''
          }
          aria-current={i === at ? 'step' : undefined}
        >
          {s.label}
          <small>{s.note}</small>
        </li>
      ))}
    </ol>
  );
}

function ReasonDialog({
  title,
  intro,
  label,
  button,
  onClose,
  onSend,
  error,
}: {
  title: string;
  intro: string;
  label: string;
  button: string;
  onClose: () => void;
  onSend: (reason: string) => void;
  error: unknown;
}) {
  const [reason, setReason] = useState('');
  return (
    <div className="ex-modal" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
      <div className="ex-modal__box">
        <h2 className="ex-h2" id="dlg-t">
          {title}
        </h2>
        <p className="ex-sub">{intro}</p>
        <div className="ex-field" style={{ marginTop: 16 }}>
          <label htmlFor="reason">{label} (obligatoire)</label>
          <textarea
            id="reason"
            className="ex-textarea"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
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
            disabled={!reason.trim()}
            onClick={() => onSend(reason.trim())}
          >
            {button}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The approver's decision and the accountant's actions, on the same report page. */
function Decisions({ r }: { r: ReportDetail }) {
  const me = useUser();
  const cfg = useExpensesConfig().data;
  const approve = useAct('POST', `/api/reports/${r.id}/approve`, () => ({}));
  const refuse = useAct<unknown, string>('POST', `/api/reports/${r.id}/refuse`, (reason) => ({ reason }));
  const changes = useAct<unknown, string>('POST', `/api/reports/${r.id}/request-changes`, (reason) => ({
    reason,
  }));
  const validate = useAct('POST', `/api/reports/${r.id}/validate-receipts`, () => ({}));
  const reimburse = useAct('POST', `/api/reports/${r.id}/reimburse`, () => ({}));
  const [dialog, setDialog] = useState<'refuse' | 'changes' | null>(null);
  const isApprover = r.approverId === me.id && r.ownerId !== me.id;
  const open = isApprover && r.state === 'submitted';
  return (
    <>
      {isApprover && (
        <Card title="Votre décision">
          {!open && (
            <p className="ex-sub">
              Cette note est {r.state === 'approved' ? 'déjà approuvée' : 'déjà décidée'} : ces actions ne
              sont plus disponibles.
            </p>
          )}
          <div className="ex-stack">
            <div className="ex-row">
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={!open || approve.isPending}
                onClick={() => approve.mutate(undefined)}
              >
                ✓ Approuver
              </button>
              {open && (
                <span className="ex-sub" style={{ margin: 0 }}>
                  Approuvée avant la fin du mois, elle sera remboursée le{' '}
                  {dayLong(cfg?.reimbursementIfApprovedToday ?? '2000-01-01')}.
                </span>
              )}
            </div>
            <div className="ex-row">
              <button type="button" className="tk-btn" disabled={!open} onClick={() => setDialog('refuse')}>
                ✕ Refuser la note
              </button>
              <button type="button" className="tk-btn" disabled={!open} onClick={() => setDialog('changes')}>
                Demander un complément
              </button>
            </div>
            <p className="ex-sub">
              « Refuser » et « Demander un complément » demandent un motif, que le salarié reçoit par message.
            </p>
            <ErrorLine error={approve.error} />
          </div>
        </Card>
      )}
      {cfg?.roles.accountant && ['approved', 'submitted'].includes(r.state) && r.state === 'approved' && (
        <Card title="Comptabilité">
          <div className="ex-stack">
            <p className="ex-sub">
              Justificatifs :{' '}
              {r.receiptsCheckedAt
                ? 'contrôle validé'
                : r.receiptsToReview
                  ? `${r.receiptsToReview} à revoir`
                  : 'pas encore contrôlés'}
              .
            </p>
            <div className="ex-row">
              <button
                type="button"
                className="tk-btn"
                disabled={!!r.receiptsToReview || validate.isPending}
                onClick={() => validate.mutate(undefined)}
              >
                Valider le contrôle
              </button>
              {r.totals.toReimburse > 0 && (
                <button
                  type="button"
                  className="tk-btn tk-btn--primary"
                  disabled={reimburse.isPending}
                  onClick={() => reimburse.mutate(undefined)}
                >
                  ✓ Marquer remboursée
                </button>
              )}
            </div>
            <Banner>
              Aucun paiement depuis Expenses : vous faites le virement depuis votre banque, puis vous notez
              ici que la note est remboursée.
            </Banner>
            <ErrorLine error={validate.error ?? reimburse.error} />
          </div>
        </Card>
      )}
      {dialog === 'refuse' && (
        <ReasonDialog
          title="Refuser la note"
          intro={`Note « ${r.title} » de ${r.ownerName}, ${eur(r.totals.total)}. Elle recevra votre message et la note sera close.`}
          label="Motif du refus"
          button="Refuser la note"
          error={refuse.error}
          onClose={() => setDialog(null)}
          onSend={(reason) => refuse.mutate(reason, { onSuccess: () => setDialog(null) })}
        />
      )}
      {dialog === 'changes' && (
        <ReasonDialog
          title="Demander un complément"
          intro={`Note « ${r.title} » de ${r.ownerName}, ${eur(r.totals.total)}. Elle recevra votre message et pourra corriger puis resoumettre.`}
          label="Motif du complément"
          button="Envoyer la demande"
          error={changes.error}
          onClose={() => setDialog(null)}
          onSend={(reason) => changes.mutate(reason, { onSuccess: () => setDialog(null) })}
        />
      )}
    </>
  );
}

const EVENT_TEXT: Record<string, (h: HistoryEntry, who: string) => string> = {
  created: (_h, w) => `${w} a créé la note`,
  submitted: (_h, w) => `${w} a soumis la note`,
  approved: (_h, w) => `${w} a approuvé la note`,
  refused: (_h, w) => `${w} a refusé la note`,
  changes_requested: (_h, w) => `${w} a demandé un complément`,
  reimbursed: (_h, w) => `${w} a noté la note remboursée`,
  closed: () => 'La période a été clôturée',
  'modified-after-approval': (_h, w) => `${w} a modifié une dépense après approbation`,
  'receipt-checked': (_h, w) => `${w} a contrôlé les justificatifs`,
  'receipt-returned': (_h, w) => `${w} a renvoyé un justificatif au salarié`,
  'moved-to-period': () => 'La note est passée sur la période ouverte suivante',
};

function detailText(h: HistoryEntry): string {
  const d = h.detail ?? {};
  const bits: string[] = [];
  if (typeof d.total === 'number') bits.push(eur(d.total));
  if (typeof d.plannedReimbursementOn === 'string')
    bits.push(`remboursement prévu le ${dayLong(d.plannedReimbursementOn)}`);
  if (typeof d.reason === 'string') bits.push(`motif : ${d.reason}`);
  if (typeof d.mention === 'string') bits.push(`mention « ${d.mention} »`);
  if (typeof d.to === 'string') bits.push(`vers ${monthName(d.to)}`);
  return bits.join(', ');
}

/** The read-only page of a report: state, lines, totals, history, comments, receipts. */
export function ReportView({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const me = useUser();
  const r = useGet<ReportDetail>(`/api/reports/${id}`);
  const hist = useGet<HistoryEntry[]>(`/api/reports/${id}/history`);
  const comments = useGet<Comment[]>(`/api/reports/${id}/comments`);
  const [text, setText] = useState('');
  const post = useAct('POST', `/api/reports/${id}/comments`, () => ({ text }));
  const drive = useDriveUrl();
  const base = useExpensesConfig().data?.baseCurrency ?? 'EUR';
  if (r.error) return <ErrorLine error={r.error} />;
  const rep = r.data;
  if (!rep) return <p className="ex-muted">Chargement…</p>;
  const names = new Map<string, string>([
    [rep.ownerId, rep.ownerName ?? rep.ownerId],
    [rep.approverId ?? '', rep.approverName ?? ''],
  ]);
  const who = (uid: string) => (uid === me.id ? 'Vous' : (names.get(uid) ?? uid));
  const fx = rep.expenses.filter((e) => e.fx);
  const urns = rep.expenses.flatMap((e) => e.receipts);
  return (
    <>
      <Card>
        <div className="ex-row ex-row--between" style={{ alignItems: 'flex-start' }}>
          <div>
            <h1 className={embedded ? 'ex-h2' : 'ex-h1'}>
              {rep.title} <StatePill state={rep.state} />
            </h1>
            <p className="ex-sub">
              {cap1(monthName(rep.period))}, {rep.expenseCount} dépenses, {eur(rep.totals.total, base)}
            </p>
          </div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto auto', gap: '2px 16px' }}>
            <dt className="ex-muted">Approbateur</dt>
            <dd style={{ margin: 0, fontWeight: 600 }}>{rep.approverName ?? '—'}</dd>
            {rep.plannedReimbursementOn && (
              <>
                <dt className="ex-muted">Remboursement prévu</dt>
                <dd style={{ margin: 0, fontWeight: 600 }}>le {dayLong(rep.plannedReimbursementOn)}</dd>
              </>
            )}
            <dt className="ex-muted">Salarié</dt>
            <dd style={{ margin: 0, fontWeight: 600 }}>{rep.ownerName}</dd>
          </dl>
        </div>
        {rep.reason && (rep.state === 'changes_requested' || rep.state === 'refused') && (
          <Banner tone="warn">
            <strong>{rep.state === 'refused' ? 'Refusée' : 'Complément demandé'} : </strong>
            {rep.reason}
          </Banner>
        )}
        <Steps r={rep} />
      </Card>

      <div className="ex-grid2">
        <div>
          <h2 className="ex-h2" style={{ marginBottom: 12 }}>
            Dépenses
          </h2>
          <div className="ex-tablewrap">
            <table className="ex-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Fournisseur</th>
                  <th scope="col">Catégorie</th>
                  <th scope="col" className="num">
                    Montant TTC
                  </th>
                  <th scope="col" className="num">
                    Taux de TVA
                  </th>
                  <th scope="col" className="num">
                    TVA récupérable
                  </th>
                  <th scope="col">Reçu</th>
                </tr>
              </thead>
              <tbody>
                {rep.expenses.map((e: Expense) => (
                  <tr key={e.id}>
                    <td data-label="Date" className="no-label">
                      {dayShort(e.date)}
                    </td>
                    <td className="is-main">
                      <Link className="ex-link" to={`/depenses/${e.id}`}>
                        {e.merchant}
                      </Link>
                      {e.description && <small>{e.description}</small>}
                      {e.fx && (
                        <small>{`${e.fx.originalAmount} ${e.fx.originalCurrency}, taux du ${dayLong(e.fx.rateDate)} : 1 ${e.fx.originalCurrency} = ${e.fx.rate.toFixed(4).replace('.', ',')} €`}</small>
                      )}
                      {e.warnings.some((w) => w.kind === 'cap') && <Pill tone="warn">⚠ Plafond dépassé</Pill>}
                      {e.rebill?.rebillable && (
                        <Pill tone="info">
                          Refacturable{e.rebill.customer ? ` : ${e.rebill.customer.name}` : ''}
                        </Pill>
                      )}
                    </td>
                    <td data-label="Catégorie">{e.categoryName}</td>
                    <td className="num" data-label="Montant TTC">
                      {eur(e.amountBase, base)}
                    </td>
                    <td className="num" data-label="Taux de TVA">
                      {e.tax.recoverable || e.tax.ratePercent ? `${e.tax.ratePercent} %` : 'TVA étrangère'}
                    </td>
                    <td className="num" data-label="TVA récupérable">
                      {e.tax.recoverable ? eur(e.tax.amount, base) : `0,00 € (non récupérable)`}
                    </td>
                    <td data-label="Reçu">
                      <ReceiptLink expense={e} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {fx.length > 0 && (
            <Banner>
              <strong>Dépense en devise.</strong>{' '}
              {fx.map(
                (e) =>
                  `${e.merchant} : ${e.fx?.originalAmount} ${e.fx?.originalCurrency} convertis en ${eur(e.amountBase)} au taux de référence du ${dayLong(e.fx?.rateDate ?? '')}. `,
              )}
              Le taux est gardé avec la dépense.
            </Banner>
          )}

          <Card title="Historique" className="ex-card--mt">
            {hist.data?.length ? (
              <ul className="ex-list">
                {[...hist.data].reverse().map((h) => (
                  <li key={h.id}>
                    <Initials name={who(h.actorId)} />
                    <div>
                      <strong>
                        {(EVENT_TEXT[h.type] ?? ((_x: HistoryEntry, w: string) => `${w} : ${h.type}`))(
                          h,
                          who(h.actorId),
                        )}
                      </strong>
                      <div className="ex-sub">
                        {stamp(h.at)}
                        {detailText(h) ? `, ${detailText(h)}` : ''}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>Rien pour le moment.</Empty>
            )}
          </Card>

          <Card title="Commentaires">
            {comments.data?.length ? (
              <ul className="ex-list">
                {comments.data.map((c) => (
                  <li key={c.id}>
                    <Initials name={c.authorName ?? c.authorId} />
                    <div className="ex-bubble">
                      <strong>{c.authorName ?? c.authorId}</strong>{' '}
                      <span className="ex-muted">{stamp(c.createdAt)}</span>
                      <br />
                      {c.text}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>Aucun commentaire.</Empty>
            )}
            <form
              className="ex-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) post.mutate(undefined, { onSuccess: () => setText('') });
              }}
            >
              <label className="tk-sr-only" htmlFor="comment">
                Écrire un commentaire
              </label>
              <input
                id="comment"
                className="ex-input"
                style={{ flex: 1 }}
                placeholder="Écrire un commentaire"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button type="submit" className="tk-btn" disabled={!text.trim() || post.isPending}>
                Envoyer
              </button>
            </form>
            <ErrorLine error={post.error} />
          </Card>
          {rep.locked && <Banner>Cette note est verrouillée : sa période est clôturée.</Banner>}
          {!rep.locked && ['submitted', 'approved'].includes(rep.state) && rep.ownerId === me.id && (
            <Banner>
              Vous ne pouvez plus modifier cette note. La comptabilité la marquera « Remboursée » après le
              versement.
            </Banner>
          )}
        </div>
        <aside>
          <Card title="Totaux">
            <dl className="ex-stack" style={{ margin: 0 }}>
              <div className="ex-row ex-row--between">
                <dt>
                  <strong>Total TTC</strong>
                  <div className="ex-sub">{rep.expenseCount} dépenses</div>
                </dt>
                <dd style={{ margin: 0 }}>
                  <strong>{eur(rep.totals.total, base)}</strong>
                </dd>
              </div>
              <div className="ex-row ex-row--between">
                <dt>
                  <strong>TVA récupérable</strong>
                </dt>
                <dd style={{ margin: 0 }}>
                  <strong>{eur(rep.totals.vatRecoverable, base)}</strong>
                </dd>
              </div>
              <div className="ex-row ex-row--between">
                <dt>
                  <strong>Payé par l’entreprise</strong>
                  <div className="ex-sub">Rien à rembourser</div>
                </dt>
                <dd style={{ margin: 0 }}>
                  <strong>{eur(rep.totals.companyPaid, base)}</strong>
                </dd>
              </div>
              <div className="ex-row ex-row--between">
                <dt>
                  <strong>À rembourser</strong>
                  <div className="ex-sub">Avance du salarié</div>
                </dt>
                <dd style={{ margin: 0 }}>
                  <span className="ex-h2">{eur(rep.totals.toReimburse, base)}</span>
                </dd>
              </div>
            </dl>
          </Card>
          <Card title="Reçus dans Drive">
            {rep.drive && (
              <p className="ex-sub">
                <strong>Drive</strong> / Notes de frais / {rep.ownerName} / {rep.period}
              </p>
            )}
            <ul className="ex-list">
              {urns.map((u) => (
                <li key={u.id}>
                  <a className="ex-link" href={drive(u.fileUrn)} target="_blank" rel="noreferrer">
                    {u.name}
                  </a>
                </li>
              ))}
            </ul>
            <p className="ex-sub">
              {urns.length} reçus sur {rep.expenseCount} lignes. Les fichiers restent dans Drive : la note
              n’en garde que le lien.
            </p>
            {rep.drive && (
              <a
                className="tk-btn ex-actions-gap"
                href={drive(rep.drive.folderUrn)}
                target="_blank"
                rel="noreferrer"
              >
                Ouvrir le dossier dans Drive
              </a>
            )}
          </Card>
          <Decisions r={rep} />
        </aside>
      </div>
    </>
  );
}

const CHECK_ICON: Record<ReportCheck['status'], [string, string]> = {
  ok: ['✓', ''],
  warning: ['!', 'ex-checkicon--warn'],
  blocking: ['✕', 'ex-checkicon--bad'],
};

/** The composition of a draft (or of a report that came back): the lines, the checks, the submission. */
export function ReportEditor({ id, onChanged }: { id: string; onChanged?: () => void }) {
  const nav = useNavigate();
  const r = useGet<ReportDetail>(`/api/reports/${id}`);
  const checks = useGet<{ canSubmit: boolean; checks: ReportCheck[] }>(`/api/reports/${id}/checks`);
  const cfg = useExpensesConfig().data;
  const setExpenses = useAct<unknown, string[]>('PUT', `/api/reports/${id}/expenses`, (ids) => ({
    expenseIds: ids,
  }));
  const patch = useAct<unknown, { title?: string; period?: string }>('PATCH', `/api/reports/${id}`);
  const submit = useAct<unknown, Record<string, string>>('POST', `/api/reports/${id}/submit`, (reasons) => ({
    capReasons: Object.entries(reasons)
      .filter(([, v]) => v.trim())
      .map(([expenseId, reason]) => ({ expenseId, reason })),
  }));
  const saveReason = useAct<unknown, { id: string; reason: string }>(
    'PATCH',
    (v) => `/api/expenses/${v.id}`,
    (v) => ({ capReason: v.reason }),
  );
  const remove = useAct('DELETE', `/api/reports/${id}`);
  const [title, setTitle] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const rep = r.data;
  const loadedFor = useRef('');
  useEffect(() => {
    if (rep && loadedFor.current !== rep.id) {
      loadedFor.current = rep.id;
      setTitle(rep.title);
      setReasons(
        Object.fromEntries(rep.expenses.filter((e) => e.capReason).map((e) => [e.id, e.capReason ?? ''])),
      );
    }
  }, [rep]);
  if (!rep) return <p className="ex-muted">Chargement…</p>;
  const inIds = rep.expenses.map((e) => e.id);
  const over = rep.expenses.filter((e) => e.warnings.some((w) => w.kind === 'cap'));
  const toggle = (eid: string) =>
    setExpenses.mutate(inIds.includes(eid) ? inIds.filter((x) => x !== eid) : [...inIds, eid]);
  const months = [
    ...new Set([
      rep.period,
      ...Array.from({ length: 4 }, (_, i) => {
        const d = new Date();
        d.setMonth(d.getMonth() - i, 1);
        return d.toISOString().slice(0, 7);
      }),
    ]),
  ]
    .sort()
    .reverse();
  const reasonBlocking = over.filter((e) => cfg?.policy.capReasonRequired && !(reasons[e.id] ?? '').trim());
  return (
    <div className="ex-grid2">
      <Card>
        <p>
          <Pill>{rep.state === 'changes_requested' ? 'Complément demandé' : 'Brouillon'}</Pill>{' '}
          <span className="ex-sub">Enregistrée automatiquement, modifiable jusqu’à la soumission</span>
        </p>
        {rep.reason && rep.state === 'changes_requested' && (
          <Banner tone="warn">
            <strong>Complément demandé par {rep.approverName} : </strong>
            {rep.reason}
          </Banner>
        )}
        <div className="ex-cols">
          <div className="ex-field">
            <label htmlFor="title">Titre de la note</label>
            <input
              id="title"
              className="ex-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => title.trim() && title !== rep.title && patch.mutate({ title })}
            />
          </div>
          <div className="ex-field">
            <label htmlFor="period">Période</label>
            <select
              id="period"
              className="ex-select"
              value={rep.period}
              onChange={(e) => patch.mutate({ period: e.target.value })}
            >
              {months.map((m) => (
                <option key={m} value={m}>
                  {cap1(monthName(m))}
                </option>
              ))}
            </select>
          </div>
        </div>
        <h3 className="ex-h2" style={{ marginBottom: 12 }}>
          Dépenses de la note
        </h3>
        <ExpenseTable rows={rep.expenses} checked onToggle={toggle} />
        <div className="ex-total">
          <span>
            {rep.expenseCount} dépenses sur {rep.expenseCount} sélectionnées
          </span>
          <span>
            TVA récupérable <strong>{eur(rep.totals.vatRecoverable)}</strong>
          </span>
          <strong className="big">Total {eur(rep.totals.total)}</strong>
        </div>
        <div className="ex-section">
          <h2 style={{ fontSize: 22 }}>Dépenses hors note à ajouter</h2>
          <span className="ex-sub" style={{ margin: 0 }}>
            {rep.unattached?.length ?? 0} dépenses,{' '}
            {eur((rep.unattached ?? []).reduce((s, e) => s + e.amountBase, 0))} au total
          </span>
        </div>
        {rep.unattached?.length ? (
          <ExpenseTable rows={rep.unattached} checked={false} onToggle={toggle} />
        ) : (
          <Empty>Aucune dépense hors note.</Empty>
        )}
        <ErrorLine error={setExpenses.error ?? patch.error} />
      </Card>
      <Card title="Approbation">
        <div className="ex-bubble ex-row" style={{ marginBottom: 16 }}>
          <Initials name={rep.approverName ?? '?'} />
          <div>
            <strong>{rep.approverName ?? 'Aucun approbateur'}</strong>
            <div className="ex-sub">
              {rep.approverName
                ? 'Approbateur désigné dans votre fiche People.'
                : 'Votre fiche People n’a pas de manager.'}
            </div>
          </div>
        </div>
        <h3 className="ex-h2" style={{ fontSize: 20, marginBottom: 8 }}>
          Vérifications avant l’envoi
        </h3>
        <ul className="ex-list" aria-live="polite">
          {checks.data?.checks.map((c) => (
            <li key={`${c.code}-${c.message}`}>
              <span className={`ex-checkicon ${CHECK_ICON[c.status][1]}`} aria-hidden="true">
                {CHECK_ICON[c.status][0]}
              </span>
              <div>
                <strong>
                  {c.status === 'ok' ? 'Vérifié' : c.status === 'warning' ? 'À vérifier' : 'Bloquant'}
                </strong>
                <div className="ex-sub">{c.message}</div>
              </div>
            </li>
          ))}
        </ul>
        {over.map((e) => (
          <div className="ex-field" key={e.id}>
            <label htmlFor={`m-${e.id}`}>Motif du dépassement, {e.merchant}</label>
            <textarea
              id={`m-${e.id}`}
              className="ex-textarea"
              value={reasons[e.id] ?? ''}
              onChange={(x) => setReasons({ ...reasons, [e.id]: x.target.value })}
              onBlur={() => saveReason.mutate({ id: e.id, reason: reasons[e.id] ?? '' })}
            />
            <span className="hint">{rep.approverName} le lit avant d’approuver.</span>
          </div>
        ))}
        <ErrorLine error={submit.error ?? remove.error} />
        <div className="ex-stack">
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            style={{ width: '100%' }}
            disabled={
              submit.isPending ||
              !rep.approverName ||
              rep.expenseCount === 0 ||
              reasonBlocking.length > 0 ||
              (checks.data?.canSubmit === false && reasonBlocking.length === 0)
            }
            onClick={() =>
              submit.mutate(reasons, {
                onSuccess: () => {
                  onChanged?.();
                  nav(`/notes/${id}`);
                },
              })
            }
          >
            ✓ Soumettre{rep.approverName ? ` à ${rep.approverName}` : ''}
          </button>
          <button
            type="button"
            className="tk-btn"
            style={{ width: '100%' }}
            onClick={() => {
              for (const [eid, reason] of Object.entries(reasons)) saveReason.mutate({ id: eid, reason });
              title.trim() && patch.mutate({ title });
            }}
          >
            Enregistrer le brouillon
          </button>
          {rep.state === 'draft' && (
            <button
              type="button"
              className="ex-link"
              onClick={() => {
                if (window.confirm('Supprimer ce brouillon ? Ses dépenses redeviennent hors note.'))
                  remove.mutate(undefined, { onSuccess: () => nav('/notes') });
              }}
            >
              Supprimer le brouillon
            </button>
          )}
          <p className="ex-sub">
            Remboursement prévu le{' '}
            <strong>{dayLong(cfg?.reimbursementIfApprovedToday ?? '2000-01-01')}</strong> si approuvée en{' '}
            {monthName(new Date().toISOString().slice(0, 7)).split(' ')[0]}. Les notes approuvées pendant un
            mois sont remboursées à la date du calendrier de remboursement.
          </p>
        </div>
      </Card>
    </div>
  );
}

function ExpenseTable({
  rows,
  checked,
  onToggle,
}: {
  rows: Expense[];
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="ex-tablewrap">
      <table className="ex-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="tk-sr-only">Dans la note</span>
            </th>
            <th scope="col">Date</th>
            <th scope="col">Fournisseur</th>
            <th scope="col">Catégorie</th>
            <th scope="col" className="num">
              Montant TTC
            </th>
            <th scope="col" className="num">
              dont TVA
            </th>
            <th scope="col">Justificatif</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id}>
              <td className="no-label">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(e.id)}
                  aria-label={`${checked ? 'Retirer' : 'Ajouter'} ${e.merchant}, ${eur(e.amountBase)}`}
                />
              </td>
              <td data-label="Date" className="no-label">
                {dayShort(e.date)}
              </td>
              <td className="is-main">
                <Link className="ex-link" to={`/depenses/${e.id}`}>
                  {e.merchant}
                </Link>
                {e.description && <small>{e.description}</small>}
                {e.warnings.find((w) => w.kind === 'cap')?.cap && (
                  <Pill tone="warn">{`⚠ Plafond dépassé de ${eur(e.warnings.find((w) => w.kind === 'cap')?.cap?.excess ?? 0)}`}</Pill>
                )}
              </td>
              <td data-label="Catégorie">{e.categoryName}</td>
              <td className="num" data-label="Montant TTC">
                {eur(e.amountBase)}
              </td>
              <td className="num" data-label="dont TVA">
                {eur(e.tax.amount)}
              </td>
              <td data-label="Justificatif">
                {e.receipts.length ? '✓ Joint' : <Pill tone="warn">Manquant</Pill>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportPage() {
  const { id = '' } = useParams();
  const me = useUser();
  const r = useGet<ReportDetail>(`/api/reports/${id}`);
  const editable =
    r.data && r.data.ownerId === me.id && ['draft', 'changes_requested'].includes(r.data.state);
  return (
    <>
      <p className="ex-crumbs">
        <Link to="/notes">Mes notes</Link> › <strong>{r.data?.title ?? 'Note'}</strong>
      </p>
      {editable ? (
        <>
          <PageHead
            title={r.data?.title ?? ''}
            sub="Brouillon en cours : regroupez vos dépenses, vérifiez, puis soumettez."
          />
          <ReportEditor id={id} />
        </>
      ) : (
        <ReportView id={id} />
      )}
    </>
  );
}
