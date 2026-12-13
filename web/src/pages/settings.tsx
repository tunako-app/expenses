import { useEffect, useState } from 'react';
import {
  Banner,
  CAP_UNIT,
  Card,
  type Category,
  dayLong,
  ErrorLine,
  eur,
  PageHead,
  Pill,
  stamp,
  useAct,
  useExpensesConfig,
  useGet,
} from '../lib';

interface Settings {
  policy: { receiptRequired: boolean; capReasonRequired: boolean; warnBeforeSubmit: boolean };
  reimbursement: { day: number | 'last'; monthsAfter: number };
  baseCurrency: string;
  currencies: string[];
  fxSource: 'manual' | 'ecb';
  receiptReading: { local: true; ai: boolean };
  defaultApproverId: string | null;
  retentionYears: number;
  csv: { delimiter: ';' | ','; decimalSeparator: ',' | '.' };
}
interface Profile {
  userId: string;
  name: string;
  jobTitle?: string | null;
  approver: { userId: string | null; name: string | null; source: string };
  capOverrides: Array<{ categoryId: string; cap: { amount: number; unit: string } | null }>;
  situation: string;
  endsOn?: string | null;
  balance?: { amount: number };
}
interface Role {
  role: string;
  teams: Array<{ id: string; name: string }>;
  members: Array<{ userId: string; name: string }>;
}
interface Fx {
  currency: string;
  date: string;
  rate: number;
  source: string;
}
interface Audit {
  items: Array<{ id: string; at: string; type: string; actorId: string; detail?: Record<string, unknown> }>;
}

const AUDIT_LABEL: Record<string, string> = {
  'report.submitted': 'Soumission',
  'report.approved': 'Approbation',
  'report.refused': 'Refus',
  'report.changes-requested': 'Complément demandé',
  'report.modified-after-approval': 'Modification après approbation',
  'report.reimbursed': 'Remboursement noté',
  'period.closed': 'Clôture',
  'export.created': 'Export',
  'settings.changed': 'Réglages',
  'category.created': 'Catégorie ajoutée',
  'category.changed': 'Catégorie modifiée',
  'profile.changed': 'Profil modifié',
  'fx.changed': 'Taux de change',
  'report.opened': 'Note ouverte',
  'expense.rebilled': 'Refacturation',
  'departure.settled': 'Départ soldé',
  'report.approver-changed': 'Approbateur changé',
};

function CategoryRow({ c }: { c: Category }) {
  const patch = useAct<unknown, Record<string, unknown>>('PATCH', `/api/admin/categories/${c.id}`);
  const [f, setF] = useState({
    account: c.accountCode,
    vat: String(c.vatRatePercent),
    rec: c.vatRecoverable,
    cap: c.cap ? String(c.cap.amount) : '',
    unit: c.cap?.unit ?? 'expense',
    prior: c.priorApproval,
  });
  const dirty =
    f.account !== c.accountCode ||
    Number(f.vat.replace(',', '.')) !== c.vatRatePercent ||
    f.rec !== c.vatRecoverable ||
    (f.cap ? Number(f.cap.replace(',', '.')) : null) !== (c.cap?.amount ?? null) ||
    f.unit !== (c.cap?.unit ?? 'expense') ||
    f.prior !== c.priorApproval;
  return (
    <tr>
      <td className="is-main">
        <strong>{c.name}</strong>
        {!c.active && <Pill>Désactivée</Pill>}
      </td>
      <td data-label="Compte">
        <label className="tk-sr-only" htmlFor={`a-${c.id}`}>
          Compte de {c.name}
        </label>
        <input
          id={`a-${c.id}`}
          className="ex-input ex-input--small"
          style={{ width: 90 }}
          value={f.account}
          onChange={(e) => setF({ ...f, account: e.target.value })}
        />
      </td>
      <td data-label="TVA proposée">
        <label className="tk-sr-only" htmlFor={`v-${c.id}`}>
          TVA proposée de {c.name}
        </label>
        <input
          id={`v-${c.id}`}
          className="ex-input ex-input--small"
          style={{ width: 80 }}
          inputMode="decimal"
          value={f.vat}
          onChange={(e) => setF({ ...f, vat: e.target.value })}
        />{' '}
        %
      </td>
      <td data-label="TVA récupérable">
        <input
          type="checkbox"
          checked={f.rec}
          onChange={(e) => setF({ ...f, rec: e.target.checked })}
          aria-label={`TVA récupérable pour ${c.name}`}
        />
      </td>
      <td data-label="Plafond">
        <span className="ex-row">
          <input
            className="ex-input ex-input--small"
            style={{ width: 90 }}
            inputMode="decimal"
            placeholder="Sans plafond"
            aria-label={`Plafond de ${c.name}`}
            value={f.cap}
            onChange={(e) => setF({ ...f, cap: e.target.value })}
          />
          <select
            className="ex-select ex-input--small"
            style={{ width: 'auto' }}
            aria-label={`Unité du plafond de ${c.name}`}
            value={f.unit}
            onChange={(e) => setF({ ...f, unit: e.target.value as Cap1 })}
          >
            {Object.entries(CAP_UNIT).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </span>
        <label className="ex-check" style={{ marginTop: 4 }}>
          <input
            type="checkbox"
            checked={f.prior}
            onChange={(e) => setF({ ...f, prior: e.target.checked })}
          />
          <span className="hint">Accord du manager avant</span>
        </label>
      </td>
      <td>
        <span className="ex-row">
          <button
            type="button"
            className="tk-btn tk-btn--small"
            disabled={!dirty || patch.isPending}
            onClick={() =>
              patch.mutate({
                accountCode: f.account,
                vatRatePercent: Number(f.vat.replace(',', '.')),
                vatRecoverable: f.rec,
                cap: f.cap ? { amount: Number(f.cap.replace(',', '.')), unit: f.unit } : null,
                priorApproval: f.prior,
              })
            }
          >
            Enregistrer
          </button>
          <button
            type="button"
            className="tk-btn tk-btn--small"
            onClick={() => patch.mutate({ active: !c.active })}
          >
            {c.active ? 'Désactiver' : 'Réactiver'}
          </button>
        </span>
        <ErrorLine error={patch.error} />
      </td>
    </tr>
  );
}
type Cap1 = 'expense' | 'night' | 'guest' | 'day';

function Toggle({
  id,
  label,
  hint,
  on,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  on: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="ex-check" htmlFor={id} style={{ marginBottom: 12 }}>
      <input id={id} type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <strong>{label}</strong>
        <span className="hint" style={{ display: 'block' }}>
          {hint}
        </span>
      </span>
    </label>
  );
}

export function Settings() {
  const cfg = useExpensesConfig().data;
  const s = useGet<Settings>('/api/admin/settings');
  const cats = useGet<Category[]>('/api/admin/categories');
  const profiles = useGet<{ items: Profile[] }>('/api/admin/profiles?limit=200');
  const roles = useGet<Role[]>('/api/admin/roles');
  const rates = useGet<Fx[]>('/api/admin/fx-rates');
  const audit = useGet<Audit>('/api/admin/audit?limit=15');
  const conn = useGet<{ enabled: boolean; baseUrl: string; apiKeySet: boolean }>(
    cfg?.roles.admin || cfg?.roles.accountant ? '/api/admin/connectors/invoicerr' : null,
  );
  const put = useAct<Settings, Settings>('PUT', '/api/admin/settings');
  const addCat = useAct<unknown, Record<string, unknown>>('POST', '/api/admin/categories');
  const putRates = useAct<unknown, Fx[]>('PUT', '/api/admin/fx-rates');
  const putConn = useAct<unknown, Record<string, unknown>>('PUT', '/api/admin/connectors/invoicerr');
  const testConn = useAct<{ ok: boolean; message?: string; status?: number }, undefined>(
    'POST',
    '/api/admin/connectors/invoicerr/test',
    () => ({}),
  );
  const setProfile = useAct<unknown, { id: string; approverId: string | null }>(
    'PUT',
    (v) => `/api/admin/profiles/${v.id}`,
    (v) => ({ approverId: v.approverId }),
  );
  const [draft, setDraft] = useState<Settings | null>(null);
  const [newCat, setNewCat] = useState({ name: '', account: '', vat: '20' });
  const [newCur, setNewCur] = useState('');
  const [rate, setRate] = useState({ currency: '', date: new Date().toISOString().slice(0, 10), rate: '' });
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  useEffect(() => {
    if (s.data) setDraft(s.data);
  }, [s.data]);
  useEffect(() => {
    if (conn.data) setUrl(conn.data.baseUrl);
  }, [conn.data]);
  const d = draft;
  const save = (next: Settings) => {
    setDraft(next);
    put.mutate(next);
  };
  if (s.error)
    return (
      <>
        <PageHead title="Réglages de Expenses" />
        <ErrorLine error={s.error} />
      </>
    );

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }}>
      <PageHead
        title="Réglages de Expenses"
        sub="Réglages pour toute l’organisation. Visibles de la comptabilité et des administrateurs."
      />
      <ErrorLine error={put.error} />
      <Card
        title="Catégories et comptes"
        sub="Chaque dépense reçoit le compte et la TVA de sa catégorie, que le salarié peut corriger. Aucune règle de TVA par pays n’est intégrée : vous saisissez les taux de votre organisation."
      >
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Catégorie</th>
                <th scope="col">Compte</th>
                <th scope="col">TVA proposée</th>
                <th scope="col">TVA récupérable</th>
                <th scope="col">Plafond</th>
                <th scope="col">
                  <span className="tk-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {cats.data?.map((c) => (
                <CategoryRow
                  key={`${c.id}${c.accountCode}${c.vatRatePercent}${c.cap?.amount}${c.active}`}
                  c={c}
                />
              ))}
            </tbody>
          </table>
        </div>
        <form
          className="ex-row"
          style={{ marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            addCat.mutate(
              {
                name: newCat.name,
                accountCode: newCat.account,
                vatRatePercent: Number(newCat.vat.replace(',', '.')),
                vatRecoverable: true,
              },
              { onSuccess: () => setNewCat({ name: '', account: '', vat: '20' }) },
            );
          }}
        >
          <label className="tk-sr-only" htmlFor="nc-n">
            Nom de la catégorie
          </label>
          <input
            id="nc-n"
            className="ex-input"
            style={{ width: 200 }}
            placeholder="Nom"
            required
            value={newCat.name}
            onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
          />
          <label className="tk-sr-only" htmlFor="nc-a">
            Compte
          </label>
          <input
            id="nc-a"
            className="ex-input"
            style={{ width: 110 }}
            placeholder="Compte"
            required
            value={newCat.account}
            onChange={(e) => setNewCat({ ...newCat, account: e.target.value })}
          />
          <label className="tk-sr-only" htmlFor="nc-v">
            TVA en pourcent
          </label>
          <input
            id="nc-v"
            className="ex-input"
            style={{ width: 90 }}
            placeholder="TVA %"
            required
            value={newCat.vat}
            onChange={(e) => setNewCat({ ...newCat, vat: e.target.value })}
          />
          <button type="submit" className="tk-btn" disabled={addCat.isPending}>
            + Ajouter une catégorie
          </button>
        </form>
        <ErrorLine error={addCat.error} />
        <p className="ex-sub">
          Les comptes suivent votre plan comptable. Une catégorie utilisée ne se supprime pas, elle se
          désactive.
        </p>
      </Card>

      {d && (
        <>
          <Card
            title="Politique de frais"
            sub="Les règles que chaque salarié voit en saisissant une dépense."
          >
            <Toggle
              id="p1"
              label="Justificatif obligatoire pour toute dépense"
              hint="Une dépense sans reçu ne peut pas être soumise."
              on={d.policy.receiptRequired}
              onChange={(v) => save({ ...d, policy: { ...d.policy, receiptRequired: v } })}
            />
            <Toggle
              id="p2"
              label="Motif obligatoire quand un plafond est dépassé"
              hint="Le salarié explique le dépassement ; le manager le lit avant d’approuver."
              on={d.policy.capReasonRequired}
              onChange={(v) => save({ ...d, policy: { ...d.policy, capReasonRequired: v } })}
            />
            <Toggle
              id="p3"
              label="Avertir avant la soumission, sans bloquer"
              hint="Un plafond dépassé ou un doublon possible s’affiche avant l’envoi. Le salarié peut quand même soumettre."
              on={d.policy.warnBeforeSubmit}
              onChange={(v) => save({ ...d, policy: { ...d.policy, warnBeforeSubmit: v } })}
            />
            <p className="ex-sub">
              Les plafonds par catégorie sont ceux du tableau ci-dessus. Un salarié peut avoir un plafond
              propre dans son profil de frais.
            </p>
          </Card>

          <Card
            title="Calendrier de remboursement"
            sub="La date prévue s’affiche sur la note dès son approbation. La comptable note le remboursement une fois le virement fait depuis la banque."
          >
            <div className="ex-cols">
              <div className="ex-field">
                <label htmlFor="rd">Jour de remboursement</label>
                <select
                  id="rd"
                  className="ex-select"
                  value={String(d.reimbursement.day)}
                  onChange={(e) =>
                    save({
                      ...d,
                      reimbursement: {
                        ...d.reimbursement,
                        day: e.target.value === 'last' ? 'last' : Number(e.target.value),
                      },
                    })
                  }
                >
                  {[...Array.from({ length: 28 }, (_, i) => String(i + 1)), 'last'].map((v) => (
                    <option key={v} value={v}>
                      {v === 'last' ? 'Le dernier jour' : `Le ${v}`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ex-field">
                <label htmlFor="rm">Mois</label>
                <select
                  id="rm"
                  className="ex-select"
                  value={d.reimbursement.monthsAfter}
                  onChange={(e) =>
                    save({ ...d, reimbursement: { ...d.reimbursement, monthsAfter: Number(e.target.value) } })
                  }
                >
                  {[0, 1, 2, 3].map((m) => (
                    <option key={m} value={m}>
                      {m === 0
                        ? 'Le mois de l’approbation'
                        : m === 1
                          ? 'Mois suivant l’approbation'
                          : `${m} mois après l’approbation`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <Banner>
              Exemple : une note approuvée aujourd’hui est remboursée le{' '}
              {dayLong(cfg?.reimbursementIfApprovedToday ?? '2000-01-01')}.
            </Banner>
          </Card>
        </>
      )}

      <Card title="Profils de frais" sub="Un profil par salarié, créé depuis sa fiche People.">
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Salarié</th>
                <th scope="col">Approbateur</th>
                <th scope="col">Plafonds</th>
                <th scope="col">Situation</th>
              </tr>
            </thead>
            <tbody>
              {profiles.data?.items.map((p) => (
                <tr key={p.userId}>
                  <td className="is-main">
                    <strong>{p.name}</strong>
                    {p.jobTitle && <small>{p.jobTitle}</small>}
                  </td>
                  <td data-label="Approbateur">
                    {p.approver.name ?? '—'}
                    {p.approver.source === 'override' && (
                      <>
                        {' '}
                        <Pill>Choisi ici</Pill>{' '}
                        <button
                          type="button"
                          className="ex-link"
                          onClick={() => setProfile.mutate({ id: p.userId, approverId: null })}
                        >
                          Revenir au manager
                        </button>
                      </>
                    )}
                  </td>
                  <td data-label="Plafonds">
                    {p.capOverrides.length
                      ? `${p.capOverrides.length} plafond propre`
                      : 'Politique de l’entreprise'}
                  </td>
                  <td data-label="Situation">
                    {p.situation === 'active' ? (
                      'Aucun départ prévu'
                    ) : p.situation === 'leaving' ? (
                      <Pill tone="warn">{`Départ le ${p.endsOn ? dayLong(p.endsOn) : ''}`}</Pill>
                    ) : (
                      <Pill>Parti</Pill>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorLine error={setProfile.error} />
        <p className="ex-sub">
          L’approbateur vient de la fiche People : quand le manager change, les notes en attente passent au
          nouveau manager. Le plafond propre à une personne remplace celui de la politique, pour la catégorie
          concernée.
        </p>
        {profiles.data?.items
          .filter((p) => p.situation === 'leaving')
          .map((p) => (
            <Banner key={p.userId} tone="warn">
              <strong>
                {p.name}, départ le {p.endsOn ? dayLong(p.endsOn) : ''} :
              </strong>{' '}
              nouvelles notes bloquées après cette date, notes en cours à solder. Son dernier remboursement
              est inclus dans le solde de tout compte.
            </Banner>
          ))}
      </Card>

      <Card
        title="Rôles"
        sub="Les rôles viennent des groupes d’ID : retirer quelqu’un du groupe lui retire ses droits dans Expenses."
      >
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Rôle dans Expenses</th>
                <th scope="col">Donné par</th>
                <th scope="col">Personnes</th>
              </tr>
            </thead>
            <tbody>
              {roles.data?.map((r) => (
                <tr key={r.role}>
                  <td className="is-main">
                    {r.role === 'accountant' ? 'Comptable' : 'Direction financière'}
                  </td>
                  <td data-label="Donné par">
                    {r.teams.length
                      ? r.teams.map((t) => `Groupe ID « ${t.name} »`).join(', ')
                      : 'Aucun groupe'}
                  </td>
                  <td data-label="Personnes">{r.members.map((m) => m.name).join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="ex-sub">
          La comptable contrôle les justificatifs, note les remboursements, clôture les périodes et exporte.
          Les managers approuvent via la fiche People.
        </p>
      </Card>

      {d && (
        <>
          <Card
            title="Devises"
            sub="Les dépenses en devise sont converties dans la devise de base à la date de la dépense."
          >
            <div className="ex-cols">
              <div className="ex-field">
                <label htmlFor="bc">Devise de base</label>
                <input id="bc" className="ex-input" value={d.baseCurrency} readOnly aria-readonly="true" />
              </div>
              <div className="ex-field">
                <span className="ex-label">Autres devises acceptées</span>
                <div className="ex-row">
                  {d.currencies.map((c) => (
                    <span key={c} className="ex-pill">
                      {c}{' '}
                      <button
                        type="button"
                        className="ex-link"
                        aria-label={`Retirer ${c}`}
                        onClick={() => save({ ...d, currencies: d.currencies.filter((x) => x !== c) })}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <form
                    className="ex-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (/^[A-Z]{3}$/.test(newCur)) {
                        save({ ...d, currencies: [...d.currencies, newCur] });
                        setNewCur('');
                      }
                    }}
                  >
                    <label className="tk-sr-only" htmlFor="nc">
                      Code de la devise
                    </label>
                    <input
                      id="nc"
                      className="ex-input ex-input--small"
                      style={{ width: 80 }}
                      placeholder="CHF"
                      maxLength={3}
                      value={newCur}
                      onChange={(e) => setNewCur(e.target.value.toUpperCase())}
                    />
                    <button type="submit" className="tk-btn tk-btn--small">
                      + Ajouter une devise
                    </button>
                  </form>
                </div>
              </div>
            </div>
            <div className="ex-field">
              <label htmlFor="fxs">Source des taux de référence</label>
              <select
                id="fxs"
                className="ex-select"
                style={{ maxWidth: 420 }}
                value={d.fxSource}
                onChange={(e) => save({ ...d, fxSource: e.target.value as 'manual' | 'ecb' })}
              >
                <option value="manual">Ma table de taux (rien ne sort du serveur)</option>
                <option value="ecb">Taux de référence de la Banque centrale européenne</option>
              </select>
            </div>
            {d.currencies.length > 0 && (
              <>
                <form
                  className="ex-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    putRates.mutate([
                      {
                        currency: rate.currency || d.currencies[0],
                        date: rate.date,
                        rate: Number(rate.rate.replace(',', '.')),
                      },
                    ] as unknown as Fx[]);
                  }}
                >
                  <label className="tk-sr-only" htmlFor="rc">
                    Devise
                  </label>
                  <select
                    id="rc"
                    className="ex-select"
                    style={{ width: 'auto' }}
                    value={rate.currency || d.currencies[0]}
                    onChange={(e) => setRate({ ...rate, currency: e.target.value })}
                  >
                    {d.currencies.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                  <label className="tk-sr-only" htmlFor="rd2">
                    Jour
                  </label>
                  <input
                    id="rd2"
                    type="date"
                    className="ex-input"
                    style={{ width: 'auto' }}
                    value={rate.date}
                    onChange={(e) => setRate({ ...rate, date: e.target.value })}
                  />
                  <label className="tk-sr-only" htmlFor="rr">
                    Taux : unités de {d.baseCurrency} pour une unité
                  </label>
                  <input
                    id="rr"
                    className="ex-input"
                    style={{ width: 120 }}
                    inputMode="decimal"
                    placeholder={`1 ${rate.currency || d.currencies[0]} = … ${d.baseCurrency}`}
                    required
                    value={rate.rate}
                    onChange={(e) => setRate({ ...rate, rate: e.target.value })}
                  />
                  <button type="submit" className="tk-btn">
                    Enregistrer le taux
                  </button>
                </form>
                <ErrorLine error={putRates.error} />
                <ul className="ex-list">
                  {rates.data?.slice(0, 8).map((r) => (
                    <li key={`${r.currency}${r.date}`}>
                      {dayLong(r.date)} : 1 {r.currency} = {String(r.rate).replace('.', ',')} {d.baseCurrency}{' '}
                      <span className="ex-muted">({r.source === 'ecb' ? 'BCE' : 'saisi'})</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="ex-sub">
              Le taux de référence du jour de la dépense est enregistré sur la dépense et ne change plus.
            </p>
          </Card>

          <Card title="Lecture des reçus" sub="Comment les champs sont remplis à partir de la photo du reçu.">
            <p>
              <Pill tone="ok">✓ Actif</Pill> <strong>Lecture locale sur votre serveur</strong>
            </p>
            <p className="ex-sub">
              Montant, date, fournisseur, devise et TVA sont lus sur le reçu et préremplis, marqués « Lu sur
              le reçu ». Le salarié les corrige si besoin. Le reçu ne quitte pas votre infrastructure.
            </p>
            <Toggle
              id="ai"
              label="Lecture par AI"
              hint={
                cfg?.apps.ai
                  ? 'La lecture passe alors par AI : c’est la politique du fournisseur IA qui s’applique à ces reçus.'
                  : 'Cette option apparaît quand l’appli AI est activée dans votre organisation.'
              }
              on={d.receiptReading.ai}
              onChange={(v) => save({ ...d, receiptReading: { local: true, ai: v } })}
            />
          </Card>

          <Card title="Conservation" sub="Combien de temps les justificatifs sont gardés.">
            <div className="ex-field">
              <label htmlFor="ret">Durée de conservation des justificatifs</label>
              <select
                id="ret"
                className="ex-select"
                style={{ maxWidth: 200 }}
                value={d.retentionYears}
                onChange={(e) => save({ ...d, retentionYears: Number(e.target.value) })}
              >
                {[1, 3, 5, 6, 10, 15, 20, 30].map((y) => (
                  <option key={y} value={y}>
                    {y} ans
                  </option>
                ))}
              </select>
            </div>
            <p className="ex-sub">
              Les reçus sont rangés dans Drive, un dossier par salarié et par mois. Passé ce délai, la
              comptable se voit proposer leur destruction : rien n’est détruit automatiquement. Une période
              clôturée est verrouillée.
            </p>
            <div className="ex-field">
              <span className="ex-label">Fichier d’export</span>
              <div className="ex-cols">
                <select
                  className="ex-select"
                  aria-label="Séparateur de colonnes"
                  value={d.csv.delimiter}
                  onChange={(e) => save({ ...d, csv: { ...d.csv, delimiter: e.target.value as ';' | ',' } })}
                >
                  <option value=";">Colonnes séparées par « ; »</option>
                  <option value=",">Colonnes séparées par « , »</option>
                </select>
                <select
                  className="ex-select"
                  aria-label="Séparateur décimal"
                  value={d.csv.decimalSeparator}
                  onChange={(e) =>
                    save({ ...d, csv: { ...d.csv, decimalSeparator: e.target.value as ',' | '.' } })
                  }
                >
                  <option value=",">Décimales avec une virgule</option>
                  <option value=".">Décimales avec un point</option>
                </select>
              </div>
            </div>
          </Card>
        </>
      )}

      {(cfg?.roles.admin || cfg?.roles.accountant) && (
        <Card
          title="Connexion à Invoicerr"
          sub="Pour refacturer une dépense : une ligne est ajoutée à un brouillon de facture. La clé d’API est enregistrée chiffrée et n’est jamais affichée."
        >
          <div className="ex-cols">
            <div className="ex-field">
              <label htmlFor="iu">Adresse d’Invoicerr</label>
              <input
                id="iu"
                className="ex-input"
                type="url"
                placeholder="https://invoicerr.exemple.fr"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                disabled={!cfg?.roles.admin}
              />
            </div>
            <div className="ex-field">
              <label htmlFor="ik">
                Clé d’API {conn.data?.apiKeySet && <Pill tone="ok">✓ Enregistrée</Pill>}
              </label>
              <input
                id="ik"
                className="ex-input"
                type="password"
                autoComplete="off"
                placeholder={conn.data?.apiKeySet ? 'Laisser vide pour la garder' : 'sk_live_…'}
                value={key}
                onChange={(e) => setKey(e.target.value)}
                disabled={!cfg?.roles.admin}
              />
            </div>
          </div>
          {cfg?.roles.admin ? (
            <div className="ex-row">
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={!url || putConn.isPending}
                onClick={() =>
                  putConn.mutate(
                    { enabled: true, baseUrl: url, ...(key ? { apiKey: key } : {}) },
                    { onSuccess: () => setKey('') },
                  )
                }
              >
                Enregistrer
              </button>
              <button
                type="button"
                className="tk-btn"
                disabled={!conn.data?.apiKeySet}
                onClick={() => testConn.mutate(undefined)}
              >
                Tester la connexion
              </button>
              {conn.data?.enabled && (
                <button
                  type="button"
                  className="tk-btn"
                  onClick={() => putConn.mutate({ enabled: false, baseUrl: url })}
                >
                  Désactiver
                </button>
              )}
              {testConn.data && (
                <span role="status">
                  {testConn.data.ok
                    ? '✓ Invoicerr répond et accepte la clé.'
                    : `✕ ${testConn.data.message ?? 'Invoicerr refuse la clé'} (${testConn.data.status ?? 'pas de réponse'})`}
                </span>
              )}
            </div>
          ) : (
            <p className="ex-sub">Seul un administrateur modifie la connexion.</p>
          )}
          <ErrorLine error={putConn.error ?? testConn.error} />
        </Card>
      )}

      <Card
        title="Barèmes kilométriques et indemnités journalières"
        sub="Barèmes saisis à la main, utilisés pour calculer un trajet ou un forfait par jour."
      >
        <Pill>V2</Pill>
      </Card>
      <Card
        title="Approbation à deux niveaux"
        sub="Au-dessus d’un montant, la direction financière approuve après le manager."
      >
        <Pill>V2</Pill>
      </Card>

      <Card
        title="Journal"
        sub="Soumission, approbation, refus, modification après approbation, clôture et export. Les événements sont horodatés et ne se modifient pas."
      >
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Événement</th>
                <th scope="col">Par</th>
                <th scope="col">Détail</th>
              </tr>
            </thead>
            <tbody>
              {audit.data?.items.map((a) => (
                <tr key={a.id}>
                  <td data-label="Date">{stamp(a.at)}</td>
                  <td className="is-main">{AUDIT_LABEL[a.type] ?? a.type}</td>
                  <td data-label="Par">{a.actorId}</td>
                  <td data-label="Détail">{summary(a)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function summary(a: Audit['items'][number]): string {
  const d = a.detail ?? {};
  if (typeof d.total === 'number') return eur(d.total);
  if (typeof d.period === 'string') return `Période ${d.period}`;
  if (typeof d.name === 'string') return d.name;
  return '';
}
