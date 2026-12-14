import { ApiError } from '@tunako/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  Banner,
  Card,
  type Category,
  capText,
  dayLong,
  ErrorLine,
  type Expense,
  eur,
  PageHead,
  Read,
  type Receipt,
  type Report,
  useDriveUrl,
  useExpensesApi,
  useExpensesConfig,
  useGet,
  useUpload,
} from '../lib';

interface Check {
  warnings: Expense['warnings'];
  duplicates?: Expense[];
  suggestedTax: { ratePercent: number; recoverable: boolean } | null;
  accountCode: string | null;
  conversion: { rate: number; rateDate: string; amountBase: number } | null;
}

const num = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));
const fmt = (n: number | undefined) =>
  n === undefined || Number.isNaN(n) ? '' : String(n).replace('.', ',');

function Field({
  id,
  label,
  read,
  hint,
  children,
}: {
  id: string;
  label: string;
  read?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="ex-field">
      <label htmlFor={id}>
        {label}
        {read && <Read />}
      </label>
      {children}
      {hint && (
        <span className="hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function NewExpense() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const api = useExpensesApi();
  const config = useExpensesConfig();
  const upload = useUpload();
  const drive = useDriveUrl();
  const cfg = config.data;
  const existing = useGet<Expense>(id ? `/api/expenses/${id}` : null);
  const drafts = useGet<{ items: Report[] }>('/api/reports?scope=mine&limit=100');
  const [receiptIds, setReceiptIds] = useState<string[]>(
    (params.get('receipts') ?? '').split(',').filter(Boolean),
  );
  const receipts = useGet<Receipt>(receiptIds[0] ? `/api/receipts/${receiptIds[0]}` : null, {
    refetchMs: 2000,
  });
  const second = receipts.data;

  const [f, setF] = useState({
    date: new Date().toISOString().slice(0, 10),
    merchant: '',
    amount: '',
    currency: 'EUR',
    categoryId: '',
    taxRate: '',
    taxAmount: '',
    recoverable: true,
    paymentMeans: 'employee_advance',
    units: '',
    comment: '',
    reportId: '',
    rebillable: false,
    customer: '',
    customerRef: '',
    capReason: '',
  });
  const [read, setRead] = useState<string[]>([]);
  const [touchedTax, setTouchedTax] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [dup, setDup] = useState<Expense | null>(null);
  const [saving, setSaving] = useState(false);
  const [custQ, setCustQ] = useState('');
  const customers = useGet<Array<{ ref: string; name: string }>>(
    cfg?.apps.invoicerr && custQ.length > 1
      ? `/api/invoicerr/customers?q=${encodeURIComponent(custQ)}`
      : null,
  );
  const loaded = useRef(false);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K], unread?: string) => {
    setF((s) => ({ ...s, [k]: v }));
    if (unread) setRead((r) => r.filter((x) => x !== unread));
  };

  // The base currency, and the first category, once the config is there.
  useEffect(() => {
    if (cfg && !id)
      setF((s) => ({
        ...s,
        currency: s.currency === 'EUR' ? cfg.baseCurrency : s.currency,
        categoryId: s.categoryId || cfg.categories[0]?.id || '',
      }));
  }, [cfg, id]);

  // Edit mode: the form starts from the expense.
  useEffect(() => {
    const e = existing.data;
    if (!e || loaded.current) return;
    loaded.current = true;
    setF({
      date: e.date,
      merchant: e.merchant,
      amount: fmt(e.amount.amount),
      currency: e.amount.currency,
      categoryId: e.categoryId,
      taxRate: fmt(e.tax.ratePercent),
      taxAmount: fmt(e.tax.amount),
      recoverable: e.tax.recoverable,
      paymentMeans: e.paymentMeans,
      units: e.units ? String(e.units) : '',
      comment: e.comment ?? '',
      reportId: e.reportId ?? '',
      rebillable: !!e.rebill?.rebillable,
      customer: e.rebill?.customer?.name ?? '',
      customerRef: e.rebill?.customer?.ref ?? '',
      capReason: e.capReason ?? '',
    });
    setRead(e.readFields);
    setTouchedTax(true);
    setReceiptIds(e.receipts.map((r) => r.id));
  }, [existing.data]);

  // What the reader found fills the form once, and only what the person has not typed.
  const filled = useRef(false);
  useEffect(() => {
    const r = second?.reading;
    if (id || filled.current || !r || r.status === 'pending') return;
    filled.current = true;
    if (r.status !== 'read' || !r.fields) return;
    const x = r.fields;
    const got: string[] = [];
    setF((s) => {
      const n = { ...s };
      if (x.date) {
        n.date = x.date;
        got.push('date');
      }
      if (x.merchant) {
        n.merchant = x.merchant;
        got.push('merchant');
      }
      if (x.amount !== undefined) {
        n.amount = fmt(x.amount);
        got.push('amount');
      }
      if (x.currency && (x.currency === cfg?.baseCurrency || cfg?.currencies.includes(x.currency))) {
        n.currency = x.currency;
        got.push('currency');
      }
      if (x.vatAmount !== undefined) {
        n.taxAmount = fmt(x.vatAmount);
        got.push('vat');
      }
      if (x.vatRatePercent !== undefined) n.taxRate = fmt(x.vatRatePercent);
      return n;
    });
    if (x.vatAmount !== undefined || x.vatRatePercent !== undefined) setTouchedTax(true);
    setRead(got);
  }, [second, id, cfg]);

  const cat: Category | undefined = cfg?.categories.find((c) => c.id === f.categoryId) ?? undefined;

  // Live warnings: duplicate, cap, the rate of the day. Nothing is saved.
  useEffect(() => {
    if (!cfg?.profile || !f.categoryId) return;
    const t = setTimeout(() => {
      const amount = num(f.amount);
      void api
        .send<Check>('POST', '/api/expenses/check', {
          ...(id ? { expenseId: id } : {}),
          date: f.date,
          ...(f.merchant ? { merchant: f.merchant } : {}),
          categoryId: f.categoryId,
          ...(f.amount && !Number.isNaN(amount) ? { amount: { amount, currency: f.currency } } : {}),
          ...(f.units ? { units: Number(f.units) } : {}),
        })
        .then((c) => {
          setCheck(c);
          if (!touchedTax && c.suggestedTax && f.currency === cfg.baseCurrency) {
            setF((s) => ({
              ...s,
              taxRate: fmt(c.suggestedTax?.ratePercent),
              taxAmount: fmt(
                Math.round(
                  (((num(s.amount) || 0) * (c.suggestedTax?.ratePercent ?? 0)) /
                    (100 + (c.suggestedTax?.ratePercent ?? 0))) *
                    100,
                ) / 100,
              ),
              recoverable: c.suggestedTax?.recoverable ?? true,
            }));
          }
        })
        .catch(() => setCheck(null));
    }, 400);
    return () => clearTimeout(t);
  }, [api, cfg, f.date, f.merchant, f.categoryId, f.amount, f.currency, f.units, id, touchedTax]);

  const capWarn = check?.warnings.find((w) => w.kind === 'cap');
  const dupWarn = check?.duplicates?.[0] ?? null;
  const foreign = cfg && f.currency !== cfg.baseCurrency;
  const sideReport =
    drafts.data?.items.filter((r) => r.state === 'draft' || r.state === 'changes_requested') ?? [];
  const exclTax = useMemo(
    () => Math.round((num(f.amount) - num(f.taxAmount || '0')) * 100) / 100,
    [f.amount, f.taxAmount],
  );

  async function save(another: boolean, ack = false) {
    setSaving(true);
    setError(null);
    try {
      const amount = num(f.amount);
      const body = {
        date: f.date,
        merchant: f.merchant,
        categoryId: f.categoryId,
        amount: { amount, currency: f.currency },
        tax: {
          ratePercent: num(f.taxRate || '0'),
          amount: num(f.taxAmount || '0'),
          recoverable: f.recoverable,
        },
        paymentMeans: f.paymentMeans,
        ...(f.units ? { units: Number(f.units) } : {}),
        comment: f.comment || undefined,
        receiptIds,
        capReason: f.capReason || undefined,
        ackDuplicate: ack || undefined,
        ...(cfg?.apps.invoicerr
          ? {
              rebill: {
                rebillable: f.rebillable,
                ...(f.rebillable ? { customerRef: f.customerRef, customerName: f.customer } : {}),
              },
            }
          : {}),
        ...(!id && f.reportId ? { reportId: f.reportId } : {}),
      };
      if (id) await api.send('PATCH', `/api/expenses/${id}`, body);
      else await api.send('POST', '/api/expenses', body);
      if (another) {
        setF((s) => ({ ...s, merchant: '', amount: '', taxAmount: '', comment: '', capReason: '' }));
        setReceiptIds([]);
        setRead([]);
        setDup(null);
        filled.current = false;
        nav('/depenses/nouvelle', { replace: true });
      } else nav(f.reportId ? `/notes/${f.reportId}` : '/');
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        (err.body as { code?: string }).code === 'duplicate'
      )
        setDup((err.body as { duplicate: Expense }).duplicate);
      else setError(err);
    } finally {
      setSaving(false);
    }
  }

  async function addPage(file: File) {
    try {
      const r = await upload.mutateAsync({ file, expenseId: id, page: receiptIds.length + 1 });
      setReceiptIds((x) => [...x, r.id]);
    } catch (err) {
      setError(err);
    }
  }
  const pageInput = useRef<HTMLInputElement>(null);
  const first = second;

  if (cfg && !cfg.profile)
    return <Banner tone="warn">Pas de profil de frais : vous ne pouvez pas saisir de dépense.</Banner>;
  const locked =
    existing.data &&
    existing.data.state !== 'unattached' &&
    existing.data.state !== 'draft' &&
    existing.data.state !== 'changes_requested';

  return (
    <>
      <p className="ex-crumbs">
        <Link to="/">Mes dépenses</Link> › <strong>{id ? 'Dépense' : 'Nouvelle dépense'}</strong>
      </p>
      <PageHead
        title={id ? (existing.data?.merchant ?? 'Dépense') : 'Nouvelle dépense'}
        sub="Le reçu est lu sur place, vous vérifiez et corrigez ce qui est marqué « Lu sur le reçu »."
      />
      <ErrorLine error={error ?? existing.error} />
      {locked && (
        <Banner tone="warn">
          Cette dépense est dans une note{' '}
          {existing.data?.state === 'closed' ? 'clôturée' : 'soumise ou approuvée'} : elle ne peut plus être
          modifiée.
        </Banner>
      )}
      <div className="ex-grid2 ex-grid2--even">
        <div className="ex-stack">
          <Card
            title="Justificatif"
            sub={receiptIds.length ? `Page 1 sur ${receiptIds.length}` : 'Aucun justificatif'}
          >
            {first ? (
              <div className="ex-receipt">
                <div className="ex-receipt__file">
                  <div>
                    <strong>{first.name}</strong>
                    <div className="ex-sub">
                      {first.reading.status === 'pending' && 'Lecture en cours…'}
                      {first.reading.status === 'read' && 'Lecture terminée'}
                      {first.reading.status === 'unreadable' &&
                        'Reçu illisible : reprenez la photo ou saisissez la dépense à la main.'}
                      {first.reading.status === 'skipped' && 'Ce fichier n’est pas lu automatiquement.'}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="ex-muted">Ajoutez la photo ou le PDF du reçu pour préremplir la dépense.</p>
            )}
            {first?.reading.status === 'unreadable' && (
              <Banner tone="warn">
                Reçu illisible : rien n’a pu être lu. Reprenez la photo, ou saisissez les champs à la main.
              </Banner>
            )}
            <div className="ex-row" style={{ marginTop: 12 }}>
              <input
                ref={pageInput}
                type="file"
                hidden
                accept="image/*,application/pdf"
                aria-label="Ajouter une page"
                onChange={(e) => e.target.files?.[0] && void addPage(e.target.files[0])}
              />
              <button type="button" className="tk-btn" onClick={() => pageInput.current?.click()}>
                + Ajouter une page
              </button>
              {first && (
                <a className="tk-btn" href={drive(first.fileUrn)} target="_blank" rel="noreferrer">
                  Ouvrir dans Drive
                </a>
              )}
            </div>
            {first?.driveFolderUrn && (
              <p className="ex-sub">
                <strong>Rangé dans Drive</strong> : Notes de frais / {cfg?.profile?.name} /{' '}
                {f.date.slice(0, 7)}
              </p>
            )}
          </Card>
          <Banner tone="info">
            <strong>Lecture automatique.</strong> Le reçu est lu sur le serveur de votre organisation, sans
            envoi à l’extérieur. Date, fournisseur, montant, devise et TVA sont préremplis : vérifiez-les
            avant d’enregistrer.
          </Banner>
        </div>

        <Card
          title="Dépense"
          aside={
            <span className="ex-sub" style={{ margin: 0 }}>
              Les champs marqués « Lu sur le reçu » sont modifiables.
            </span>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(false);
            }}
          >
            <fieldset disabled={!!locked} style={{ border: 0, padding: 0, margin: 0 }}>
              {dup || dupWarn ? (
                <Banner tone="warn">
                  <strong>Cette dépense existe peut-être déjà.</strong> Même montant (
                  {eur(num(f.amount) || 0)}), même date ({dayLong(f.date)}) et même fournisseur ({f.merchant})
                  qu’une dépense enregistrée.
                  {(dup ?? dupWarn) && (
                    <div className="ex-row" style={{ marginTop: 8 }}>
                      <Link className="tk-btn" to={`/depenses/${(dup ?? dupWarn)?.id}`}>
                        Voir la dépense
                      </Link>
                      {dup && (
                        <button type="button" className="tk-btn" onClick={() => void save(false, true)}>
                          ✓ Ce n’est pas un doublon
                        </button>
                      )}
                    </div>
                  )}
                </Banner>
              ) : null}
              <div className="ex-cols">
                <Field id="date" label="Date" read={read.includes('date')}>
                  <input
                    id="date"
                    className={`ex-input${dup ? ' is-warn' : ''}`}
                    type="date"
                    required
                    max={new Date().toISOString().slice(0, 10)}
                    value={f.date}
                    onChange={(e) => set('date', e.target.value, 'date')}
                  />
                </Field>
                <Field id="merchant" label="Fournisseur" read={read.includes('merchant')}>
                  <input
                    id="merchant"
                    className={`ex-input${dup ? ' is-warn' : ''}`}
                    required
                    value={f.merchant}
                    onChange={(e) => set('merchant', e.target.value, 'merchant')}
                  />
                </Field>
              </div>
              <div className="ex-cols">
                <Field id="amount" label="Montant TTC" read={read.includes('amount')}>
                  <input
                    id="amount"
                    className={`ex-input${dup ? ' is-warn' : ''}`}
                    inputMode="decimal"
                    required
                    value={f.amount}
                    onChange={(e) => set('amount', e.target.value, 'amount')}
                  />
                </Field>
                <Field id="currency" label="Devise" read={read.includes('currency')}>
                  <select
                    id="currency"
                    className="ex-select"
                    value={f.currency}
                    onChange={(e) => {
                      set('currency', e.target.value, 'currency');
                      setTouchedTax(false);
                    }}
                  >
                    {[cfg?.baseCurrency ?? 'EUR', ...(cfg?.currencies ?? [])].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </Field>
              </div>
              {foreign && check?.conversion && (
                <p className="ex-sub" role="status">
                  Conversion : {f.amount} {f.currency} = {eur(check.conversion.amountBase, cfg?.baseCurrency)}{' '}
                  au taux de référence du {dayLong(check.conversion.rateDate)} (1 {f.currency} ={' '}
                  {check.conversion.rate.toFixed(4).replace('.', ',')} €). Le taux est gardé avec la dépense.
                </p>
              )}
              {foreign && !check?.conversion && (
                <Banner tone="warn">
                  Aucun taux de référence connu pour {f.currency} à cette date : demandez à la comptabilité de
                  l’ajouter.
                </Banner>
              )}

              <Field
                id="category"
                label="Catégorie"
                hint={
                  cat
                    ? `Compte comptable proposé : ${check?.accountCode ?? cat.accountCode}. Plafond de la catégorie : ${capText(cat.cap, cat.name)}.${cat.priorApproval ? ' Accord du manager demandé avant.' : ''}`
                    : undefined
                }
              >
                <select
                  id="category"
                  className="ex-select"
                  required
                  value={f.categoryId}
                  onChange={(e) => {
                    set('categoryId', e.target.value);
                    setTouchedTax(false);
                  }}
                >
                  {cfg?.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              {cat && cat.units !== 'none' && (
                <Field id="units" label={cat.units === 'nights' ? 'Nombre de nuits' : 'Nombre de convives'}>
                  <input
                    id="units"
                    className="ex-input"
                    type="number"
                    min={1}
                    value={f.units}
                    onChange={(e) => set('units', e.target.value)}
                  />
                </Field>
              )}
              {capWarn?.cap && (
                <Banner tone="warn">
                  <strong>Dépassement de plafond.</strong> {capWarn.message}{' '}
                  {capWarn.cap.reasonRequired ? `Un motif sera demandé à la soumission.` : ''}
                  {capWarn.cap.reasonRequired && (
                    <div className="ex-field" style={{ marginTop: 8, marginBottom: 0 }}>
                      <label htmlFor="capReason">Motif du dépassement</label>
                      <textarea
                        id="capReason"
                        className="ex-textarea"
                        value={f.capReason}
                        onChange={(e) => set('capReason', e.target.value)}
                      />
                    </div>
                  )}
                </Banner>
              )}

              <div className="ex-cols">
                <Field
                  id="taxRate"
                  label="Taux de TVA"
                  hint={cat && !touchedTax ? 'Proposé par la catégorie' : undefined}
                >
                  <input
                    id="taxRate"
                    className="ex-input"
                    inputMode="decimal"
                    value={f.taxRate}
                    onChange={(e) => {
                      setTouchedTax(true);
                      set('taxRate', e.target.value);
                    }}
                  />
                </Field>
                <Field
                  id="taxAmount"
                  label="Montant de TVA"
                  read={read.includes('vat')}
                  hint={`Sur ${fmt(exclTax) || '0'} hors taxe`}
                >
                  <input
                    id="taxAmount"
                    className="ex-input"
                    inputMode="decimal"
                    value={f.taxAmount}
                    onChange={(e) => {
                      setTouchedTax(true);
                      set('taxAmount', e.target.value, 'vat');
                    }}
                  />
                </Field>
                <div className="ex-field">
                  <span className="ex-label">&nbsp;</span>
                  <label className="ex-check">
                    <input
                      type="checkbox"
                      checked={f.recoverable}
                      onChange={(e) => set('recoverable', e.target.checked)}
                    />
                    <span>
                      <strong>TVA récupérable</strong>
                      <span className="hint" style={{ display: 'block' }}>
                        Décochez si l’entreprise ne peut pas la déduire.
                      </span>
                    </span>
                  </label>
                </div>
              </div>

              <div className="ex-field" role="radiogroup" aria-labelledby="pm">
                <span className="ex-label" id="pm">
                  Moyen de paiement
                </span>
                <div className="ex-cols">
                  {[
                    [
                      'employee_advance',
                      'Avance du salarié',
                      'Vous avez payé : l’entreprise vous rembourse.',
                    ],
                    [
                      'company_paid',
                      'Payé par l’entreprise',
                      'Déjà réglé par l’entreprise : rien à rembourser.',
                    ],
                  ].map(([v, t, d]) => (
                    <label key={v} className="ex-radio">
                      <input
                        type="radio"
                        name="pm"
                        value={v}
                        checked={f.paymentMeans === v}
                        onChange={() => set('paymentMeans', v)}
                      />
                      <span>
                        <strong>{t}</strong>
                        {d}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <Field id="comment" label="Commentaire">
                <textarea
                  id="comment"
                  className="ex-textarea"
                  placeholder="Ex. dîner après la visite chez Atelier Morel"
                  value={f.comment}
                  onChange={(e) => set('comment', e.target.value)}
                />
              </Field>
              {!id && (
                <Field
                  id="report"
                  label="Note de frais"
                  hint="La dépense rejoint cette note (brouillon). Vous pourrez la changer plus tard."
                >
                  <select
                    id="report"
                    className="ex-select"
                    value={f.reportId}
                    onChange={(e) => set('reportId', e.target.value)}
                  >
                    <option value="">Aucune (hors note)</option>
                    {sideReport.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {cfg?.apps.invoicerr && (
                <div className="ex-field" style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
                  <label className="ex-check">
                    <input
                      type="checkbox"
                      checked={f.rebillable}
                      onChange={(e) => set('rebillable', e.target.checked)}
                    />
                    <span>
                      <strong>Refacturable à un client</strong>
                      <span className="hint" style={{ display: 'block' }}>
                        Une ligne est ajoutée à un brouillon de facture dans Invoicerr, avec le reçu en lien.
                      </span>
                    </span>
                  </label>
                  {f.rebillable && (
                    <>
                      <label htmlFor="cust">
                        Client
                        {f.customer && (
                          <>
                            {' '}
                            : <strong>{f.customer}</strong>
                          </>
                        )}
                      </label>
                      <input
                        id="cust"
                        className="ex-input"
                        type="search"
                        placeholder="Chercher un client"
                        value={custQ}
                        onChange={(e) => setCustQ(e.target.value)}
                      />
                      <div className="ex-row">
                        {customers.data?.map((c) => (
                          <button
                            key={c.ref}
                            type="button"
                            className="tk-btn tk-btn--small"
                            onClick={() => {
                              setF((s) => ({ ...s, customer: c.name, customerRef: c.ref }));
                              setCustQ('');
                            }}
                          >
                            {c.name}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
              <div className="ex-row" style={{ marginTop: 8 }}>
                <button type="submit" className="tk-btn tk-btn--primary" disabled={saving || !!locked}>
                  ✓ Enregistrer
                </button>
                {!id && (
                  <button type="button" className="tk-btn" disabled={saving} onClick={() => void save(true)}>
                    + Enregistrer et ajouter une autre
                  </button>
                )}
                <Link
                  to={f.reportId ? `/notes/${f.reportId}` : '/'}
                  className="ex-link"
                  style={{ marginLeft: 'auto' }}
                >
                  Annuler
                </Link>
              </div>
            </fieldset>
          </form>
          {id && !locked && (
            <p>
              <button
                type="button"
                className="ex-link"
                onClick={() => {
                  if (window.confirm('Supprimer cette dépense ?'))
                    void api
                      .send('DELETE', `/api/expenses/${id}`)
                      .then(() => nav('/'))
                      .catch(setError);
                }}
              >
                Supprimer cette dépense
              </button>
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
