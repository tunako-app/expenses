import { useState } from 'react';
import {
  Banner,
  Card,
  cap1,
  dayLong,
  ErrorLine,
  type Expense,
  eur,
  monthName,
  PageHead,
  Pill,
  stamp,
  useAct,
  useDriveUrl,
  useExpensesConfig,
  useGet,
} from '../lib';

interface Preview {
  period: string;
  provisional: boolean;
  lineCount: number;
  total: number;
  currency: string;
  lines: Array<{
    date: string;
    employee: string;
    merchant: string;
    category: string;
    accountCode: string;
    amountExclTax: number;
    vat: number;
    amountInclTax: number;
    paymentMeans: string;
    rebillable: boolean;
    receiptFileUrn: string | null;
  }>;
  destination: string;
}
interface ExportRow {
  id: string;
  period: string;
  lineCount: number;
  total: number;
  fileUrn: string;
  fileName: string;
  provisional: boolean;
  createdAt: string;
  createdBy: string;
}

export function Exports() {
  const cfg = useExpensesConfig().data;
  const periods = useGet<Array<{ period: string; state: string }>>('/api/periods?limit=12');
  const [period, setPeriod] = useState('');
  const cur =
    period || periods.data?.find((p) => p.state === 'to_close')?.period || periods.data?.[0]?.period || '';
  const preview = useGet<Preview>(cur ? `/api/exports/preview?period=${cur}&limit=5` : null);
  const history = useGet<{ items: ExportRow[] }>('/api/exports?limit=20');
  const rebill = useGet<{ items: Expense[] }>(
    cfg?.apps.invoicerr ? '/api/expenses?scope=accounting&rebill=pending&limit=100' : null,
  );
  const make = useAct<ExportRow, string>('POST', '/api/exports', (p) => ({ period: p, format: 'csv' }));
  const add = useAct<unknown, string>(
    'POST',
    (id) => `/api/expenses/${id}/rebill`,
    () => ({}),
  );
  const drive = useDriveUrl();
  const pv = preview.data;
  return (
    <>
      <PageHead
        title="Exports"
        sub="Livrer à la comptabilité externe les dépenses d’une période, en un fichier."
      />
      <ErrorLine error={periods.error ?? make.error} />
      <Card title="Préparer un export">
        <div className="ex-cols">
          <div>
            <div className="ex-field">
              <label htmlFor="period">Période</label>
              <select
                id="period"
                className="ex-select"
                value={cur}
                onChange={(e) => setPeriod(e.target.value)}
              >
                {periods.data?.map((p) => (
                  <option key={p.period} value={p.period}>
                    {cap1(monthName(p.period))}
                  </option>
                ))}
              </select>
            </div>
            <div className="ex-field" role="radiogroup" aria-label="Format">
              <span className="ex-label">Format</span>
              <label className="ex-radio">
                <input type="radio" name="fmt" defaultChecked />
                <span>
                  <strong>CSV</strong>Fichier lisible par tout tableur et par le logiciel de votre comptable.
                </span>
              </label>
              <label className="ex-radio" style={{ opacity: 0.7 }}>
                <input type="radio" name="fmt" disabled />
                <span>
                  <strong>
                    Tableur Docs <Pill>V2</Pill>
                  </strong>
                  Tableur mensuel avec un lien vers chaque justificatif.
                </span>
              </label>
            </div>
          </div>
          <div>
            <span className="ex-label">
              <strong>Ce que contient le fichier</strong>
            </span>
            <p className="ex-sub">Une ligne par dépense, avec :</p>
            <p>
              {[
                'Date',
                'Salarié',
                'Fournisseur',
                'Catégorie',
                'Compte',
                'HT',
                'TVA',
                'TTC',
                'Moyen de paiement',
                'Refacturable',
                'Lien du justificatif',
              ].map((c) => (
                <span key={c} className="ex-pill" style={{ marginRight: 6, marginBottom: 6 }}>
                  {c}
                </span>
              ))}
            </p>
          </div>
          <div>
            <span className="ex-label">
              <strong>Destination</strong>
            </span>
            <p className="ex-bubble">📁 Drive / {pv?.destination ?? 'Comptabilité / Exports'}</p>
            <button
              type="button"
              className="tk-btn tk-btn--primary"
              disabled={!cur || !pv?.lineCount || make.isPending}
              onClick={() => make.mutate(cur)}
            >
              ⬇ Exporter
            </button>
            {pv && (
              <p className="ex-sub">
                {pv.lineCount} lignes, {eur(pv.total, pv.currency)} TTC.
                {pv.provisional
                  ? ' Période pas encore clôturée : export provisoire, à refaire après la clôture.'
                  : ''}
              </p>
            )}
            {make.isSuccess && (
              <Banner tone="ok">
                Fichier {make.data.fileName} déposé dans Drive.{' '}
                <a className="ex-link" href={drive(make.data.fileUrn)} target="_blank" rel="noreferrer">
                  Ouvrir
                </a>
              </Banner>
            )}
          </div>
        </div>
      </Card>

      <Card
        title="Aperçu"
        sub={
          pv
            ? `${Math.min(5, pv.lineCount)} premières lignes sur ${pv.lineCount}, ${cur ? monthName(cur) : ''}.`
            : undefined
        }
      >
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Salarié</th>
                <th scope="col">Fournisseur</th>
                <th scope="col">Catégorie</th>
                <th scope="col">Compte</th>
                <th scope="col" className="num">
                  HT
                </th>
                <th scope="col" className="num">
                  TVA
                </th>
                <th scope="col" className="num">
                  TTC
                </th>
                <th scope="col">Moyen de paiement</th>
                <th scope="col">Refacturable</th>
                <th scope="col">Lien du justificatif</th>
              </tr>
            </thead>
            <tbody>
              {pv?.lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines of a preview have no id and may repeat
                <tr key={`${l.date}${i}`}>
                  <td className="no-label" data-label="Date">
                    {dayLong(l.date)}
                  </td>
                  <td data-label="Salarié">{l.employee}</td>
                  <td className="is-main">{l.merchant}</td>
                  <td data-label="Catégorie">{l.category}</td>
                  <td data-label="Compte">{l.accountCode}</td>
                  <td className="num" data-label="HT">
                    {eur(l.amountExclTax)}
                  </td>
                  <td className="num" data-label="TVA">
                    {eur(l.vat)}
                  </td>
                  <td className="num" data-label="TTC">
                    {eur(l.amountInclTax)}
                  </td>
                  <td data-label="Moyen de paiement">
                    {l.paymentMeans === 'employee_advance' ? 'Avance du salarié' : 'Payé par l’entreprise'}
                  </td>
                  <td data-label="Refacturable">{l.rebillable ? 'Oui' : 'Non'}</td>
                  <td data-label="Justificatif">
                    {l.receiptFileUrn ? (
                      <a className="ex-link" href={drive(l.receiptFileUrn)} target="_blank" rel="noreferrer">
                        Voir le justificatif
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pv && pv.lineCount === 0 && (
          <p className="ex-empty">Aucune dépense à exporter dans cette période.</p>
        )}
        <p className="ex-sub">
          Le fichier est déposé dans Drive. Il n’est envoyé à aucun logiciel : aucun connecteur comptable
          n’est relié à Expenses.
        </p>
      </Card>
      <Banner>
        <strong>Le fichier part chez le comptable externe.</strong> Aucun connecteur vers un logiciel de
        comptabilité. Le fichier CSV est déposé dans Drive, puis transmis à votre comptable externe, qui
        l’importe dans son propre logiciel.
      </Banner>

      <Card title="Historique des exports" sub="Les fichiers sont dans Drive / Comptabilité / Exports.">
        <div className="ex-tablewrap">
          <table className="ex-table">
            <thead>
              <tr>
                <th scope="col">Période</th>
                <th scope="col">Exporté le</th>
                <th scope="col">Par</th>
                <th scope="col" className="num">
                  Lignes
                </th>
                <th scope="col">Fichier dans Drive</th>
              </tr>
            </thead>
            <tbody>
              {history.data?.items.map((h) => (
                <tr key={h.id}>
                  <td className="is-main">
                    {cap1(monthName(h.period))}
                    {h.provisional && (
                      <>
                        {' '}
                        <Pill tone="warn">Provisoire</Pill>
                      </>
                    )}
                  </td>
                  <td data-label="Exporté le">{stamp(h.createdAt)}</td>
                  <td data-label="Par">{h.createdBy}</td>
                  <td className="num" data-label="Lignes">
                    {h.lineCount}
                  </td>
                  <td data-label="Fichier">
                    <a className="ex-link" href={drive(h.fileUrn)} target="_blank" rel="noreferrer">
                      {h.fileName}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {history.data && !history.data.items.length && (
          <p className="ex-empty">Aucun export pour le moment.</p>
        )}
      </Card>

      {cfg?.apps.invoicerr && (
        <Card
          title="Refacturation"
          sub={`Dépenses marquées refacturables, pas encore ajoutées à une facture. ${rebill.data?.items.length ?? 0} dépenses, ${eur((rebill.data?.items ?? []).reduce((s, e) => s + e.amountBase, 0))}.`}
        >
          <ul className="ex-list">
            {rebill.data?.items.map((e) => (
              <li key={e.id}>
                <div style={{ flex: 1 }}>
                  <strong>{e.merchant}</strong>
                  <div className="ex-sub">
                    {e.ownerName}, {dayLong(e.date)}
                    {e.receipts.length ? ', justificatif lié' : ''}
                  </div>
                </div>
                <div>
                  <Pill tone="info">Refacturable</Pill>
                  <div>
                    <strong>{e.rebill?.customer?.name}</strong>
                  </div>
                </div>
                <strong>{eur(e.amountBase)}</strong>
                <button
                  type="button"
                  className="tk-btn"
                  disabled={add.isPending}
                  onClick={() => add.mutate(e.id)}
                >
                  + Ajouter au brouillon de facture
                </button>
              </li>
            ))}
          </ul>
          <ErrorLine error={add.error} />
          <p className="ex-sub">
            Dans Invoicerr, la ligne rejoint un brouillon de facture au nom du client, avec le justificatif
            lié. Vous relisez la facture avant de l’envoyer.
          </p>
        </Card>
      )}
      <div className="ex-card" style={{ background: 'var(--sunken)' }}>
        <strong>Dossier d’audit</strong> <Pill>V2</Pill>
        <p className="ex-sub">
          Un dossier Drive en lecture seule, partagé par un lien limité dans le temps, avec le détail de
          chaque accès.
        </p>
      </div>
    </>
  );
}
