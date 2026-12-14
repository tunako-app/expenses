import { taxIn } from '../money';
import { cents } from '../util';

/**
 * The receipt reader's rules. It gets the TEXT of a receipt (what Drive's OCR extracted from a photo, or a PDF's
 * text layer) and looks for what an expense needs: date, merchant, total, currency and VAT. Plain rules, no model,
 * nothing leaves the server. A field the rules cannot find is left out and named in `missed`; one that was only
 * guessed (no label said it was the total) is named in `guessed`, so a screen or a test can tell the two apart.
 * The employee checks everything: what is read is marked "Lu sur le reçu" and stays editable.
 */
export interface Reading {
  date?: string;
  merchant?: string;
  amount?: number;
  currency?: string;
  vatAmount?: number;
  vatRatePercent?: number;
  missed: Array<'date' | 'merchant' | 'amount' | 'currency' | 'vatAmount' | 'vatRatePercent'>;
  guessed: Array<'amount' | 'date' | 'currency'>;
}

const strip = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// An amount has exactly two decimals ("28,50", "1 234,56", "1.234,56"): that keeps counts ("12 articles"), rates
// and the parts of a date out. Not followed by another separator and digit, so "12.11.26" is no amount.
const AMOUNT = /(?<![\d,.])(\d{1,3}(?:[ . ]\d{3})+|\d+)[,.](\d{2})(?![\d]|[.,]\d)/g;

function amountsOf(line: string): number[] {
  return [...line.matchAll(AMOUNT)].map((m) => Number(`${m[1].replace(/[ . ]/g, '')}.${m[2]}`));
}

// ---- total ----

const NOT_A_TOTAL =
  /sous[- ]?total|total\s*ht|hors\s*tax|\bht\b|remise|reduc|economie|articles|tva|taxe|rendu|monnaie|pourboire/;

/** Higher wins. The strongest labels say the word "payer" or "TTC"; a bare "total" comes next; a payment line last. */
function totalScore(line: string): number {
  const l = strip(line);
  if (NOT_A_TOTAL.test(l) && !/total\s*ttc|net\s*a\s*payer|a\s*payer/.test(l)) return 0;
  if (
    /total\s*ttc|net\s*a\s*payer|montant\s*ttc|total\s*a\s*payer|solde\s*a\s*payer|montant\s*a\s*payer/.test(
      l,
    )
  )
    return 100;
  if (
    /montant\s*(du|regle|total|du sejour)|total\s*(general|sejour|eur|chf|usd)|total\s*du|a\s*payer/.test(l)
  )
    return 90;
  if (/^\W*total\b/.test(l)) return 80;
  if (/\b(prix|montant|somme)\b/.test(l)) return 60;
  if (/\b(cb|carte|visa|mastercard|cartes?\s*bancaire|paiement|especes)\b/.test(l)) return 40;
  return 0;
}

function findTotal(lines: string[]): { amount?: number; line?: string; guessed: boolean } {
  let best: { score: number; amount: number; line: string } | undefined;
  lines.forEach((line, i) => {
    const score = totalScore(line);
    if (!score) return;
    // The amount is on the label's line, or alone on the next one ("TOTAL TTC" then "28,50 €").
    // The amount may sit alone on the next line ("TOTAL TTC" then "28,50 EUR"), but only for a label that says
    // it is the total to pay: after a bare "Total" a lone amount is as likely the sub-total of a column layout.
    const nextLine = lines[i + 1] ?? '';
    const alone =
      amountsOf(nextLine).length === 1 && !/\p{L}{2,}/u.test(nextLine.replace(/\b(eur|chf|usd|gbp)\b/gi, ''));
    const next = alone && score >= 90 ? amountsOf(nextLine)[0] : undefined;
    const found = amountsOf(line)[0] ?? next;
    if (found === undefined) return;
    // The line carries the symbol too when the amount was on the next one.
    const text = amountsOf(line).length ? line : `${line} ${lines[i + 1]}`;
    if (!best || score >= best.score) best = { score, amount: found, line: text };
  });
  if (best) return { amount: best.amount, line: best.line, guessed: false };
  const all = lines.flatMap(amountsOf);
  return all.length ? { amount: Math.max(...all), guessed: true } : { guessed: false };
}

// ---- currency ----

function findCurrency(text: string, totalLine?: string): { currency?: string; guessed: boolean } {
  const code = (s: string) => /\b(CHF|USD|GBP|EUR|CAD|JPY)\b/.exec(s)?.[1];
  const sym = (s: string) =>
    s.includes('€') ? 'EUR' : s.includes('$') ? 'USD' : s.includes('£') ? 'GBP' : undefined;
  const near = totalLine ? (code(totalLine) ?? sym(totalLine)) : undefined;
  if (near) return { currency: near, guessed: false };
  const anywhere = code(text) ?? sym(text);
  return { currency: anywhere, guessed: true };
}

// ---- date ----

const MONTHS: Record<string, number> = {
  janv: 1,
  janvier: 1,
  fevr: 2,
  fevrier: 2,
  mars: 3,
  avr: 4,
  avril: 4,
  mai: 5,
  juin: 6,
  juil: 7,
  juillet: 7,
  aout: 8,
  sept: 9,
  septembre: 9,
  oct: 10,
  octobre: 10,
  nov: 11,
  novembre: 11,
  dec: 12,
  decembre: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');

function validDay(y: number, m: number, d: number, today: string): string | undefined {
  if (y < 2000 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  if (dt.toISOString().slice(0, 10) !== iso) return undefined;
  // A receipt is not from the future (a day of slack for a time zone).
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + 1);
  return dt <= limit ? iso : undefined;
}

function datesOf(line: string, today: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/g)) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const iso = validDay(y, Number(m[2]), Number(m[1]), today);
    if (iso) out.push(iso);
  }
  for (const m of line.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) {
    const iso = validDay(Number(m[1]), Number(m[2]), Number(m[3]), today);
    if (iso) out.push(iso);
  }
  for (const m of strip(line).matchAll(/(?<!\d)(\d{1,2})(?:er)?\s+([a-z]{3,9})\.?\s+(\d{4})(?!\d)/g)) {
    const month = MONTHS[m[2]];
    const iso = month ? validDay(Number(m[3]), month, Number(m[1]), today) : undefined;
    if (iso) out.push(iso);
  }
  return out;
}

function findDate(lines: string[], today: string): string | undefined {
  let best: { score: number; day: string } | undefined;
  for (const line of lines) {
    const l = strip(line);
    // A due date or a validity date is not the day of the purchase.
    if (/echeance|valable|jusqu|expire|validite|retour avant/.test(l)) continue;
    const score = /\bdate\b|facture du|\ble\b|emis|edite|achat|sejour|depart/.test(l) ? 2 : 1;
    for (const day of datesOf(line, today)) if (!best || score > best.score) best = { score, day };
  }
  return best?.day;
}

// ---- merchant ----

const NOT_A_NAME =
  /^(ticket|facture|recu|duplicata|client|bienvenue|merci|tel|www|http|siret|siren|tva|n°|no\b|date|caisse|table|couverts|copie|exemplaire|original|vendeur|serveur|hotesse|operateur)/;
const ADDRESS =
  /\b\d{5}\b|\b(rue|avenue|av|bd|boulevard|place|chemin|quai|route|zone|impasse|allee|cours)\b|@|\+?\d[\d .]{8,}/;

function smallWordsLower(name: string): string {
  // "LE BISTROT DE LA GARE" printed in capitals reads better as "Le Bistrot de la Gare".
  if (name !== name.toUpperCase() || !/[A-Z]{3}/.test(name)) return name;
  const small = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'au', 'aux', 'en', 'sur', 'd', 'l']);
  return name
    .toLowerCase()
    .split(/(\s+|'|-)/)
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('');
}

function findMerchant(lines: string[]): string | undefined {
  for (const raw of lines.slice(0, 8)) {
    const line = raw.replace(/^[\W_]+|[\W_]+$/g, '').trim();
    const l = strip(line);
    if ((line.match(/\p{L}/gu) ?? []).length < 3) continue;
    if (NOT_A_NAME.test(l) || ADDRESS.test(l)) continue;
    if (/^\d/.test(line)) continue;
    return smallWordsLower(line.slice(0, 120));
  }
  return undefined;
}

// ---- VAT ----

interface VatRow {
  rate: number;
  amount?: number;
}

/** "TVA 10 % 2,59", "dont TVA 10%: 2,59", and the rows of a table "10,00% 25,91 2,59 28,50". */
function findVat(lines: string[], total?: number): { rate?: number; amount?: number } {
  const hasVat = lines.some((l) => /\btva\b|t\.v\.a/i.test(strip(l)));
  const rows: VatRow[] = [];
  for (const line of lines) {
    const l = strip(line);
    if (/remise|reduc|promo|fidelite|cagnotte/.test(l)) continue;
    const rate = /(\d{1,2}(?:[.,]\d{1,2})?)\s*%/.exec(l);
    const inline = /\btva\b|t\.v\.a/.test(l);
    if (!rate || (!inline && !hasVat)) continue;
    const r = Number(rate[1].replace(',', '.'));
    // The amounts after the rate: one is the VAT, two are base and VAT, three are base, VAT and total.
    const amounts = amountsOf(line.slice(line.indexOf(rate[0]) + rate[0].length));
    const amount =
      amounts.length === 3 ? amounts[1] : amounts.length ? amounts[amounts.length - 1] : undefined;
    if (amount !== undefined && total !== undefined && amount > total) continue;
    rows.push({ rate: r, amount });
  }
  // A "TVA : 2,59" with no rate: keep the amount alone.
  const bare = lines
    .filter((l) => /\btva\b/.test(strip(l)) && !/%/.test(l) && !/ht|taux/.test(strip(l)))
    .flatMap(amountsOf);
  const uniq = rows.filter((r, i) => rows.findIndex((x) => x.rate === r.rate && x.amount === r.amount) === i);
  const rates = [...new Set(uniq.map((r) => r.rate))];
  const amounts = uniq.filter((r) => r.amount !== undefined).map((r) => r.amount as number);
  const amount = amounts.length
    ? cents(amounts.reduce((a, b) => a + b, 0))
    : bare.length === 1
      ? bare[0]
      : undefined;
  return { rate: rates.length === 1 ? rates[0] : undefined, amount };
}

// ---- all together ----

export function readReceipt(text: string, today = new Date().toISOString().slice(0, 10)): Reading {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const total = findTotal(lines);
  const cur = findCurrency(text, total.line);
  const date = findDate(lines, today);
  const merchant = findMerchant(lines);
  const vat = findVat(lines, total.amount);

  const r: Reading = { missed: [], guessed: [] };
  if (date) r.date = date;
  if (merchant) r.merchant = merchant;
  if (total.amount !== undefined) r.amount = total.amount;
  if (cur.currency) r.currency = cur.currency;
  if (vat.amount !== undefined && (total.amount === undefined || vat.amount <= total.amount))
    r.vatAmount = vat.amount;
  if (vat.rate !== undefined) r.vatRatePercent = vat.rate;
  // The rate alone is enough to work out the VAT of a total (28,50 at 10 % holds 2,59).
  if (r.vatAmount === undefined && r.vatRatePercent !== undefined && r.amount !== undefined)
    r.vatAmount = taxIn(r.amount, r.vatRatePercent);

  for (const k of ['date', 'merchant', 'amount', 'currency', 'vatAmount', 'vatRatePercent'] as const)
    if (r[k] === undefined) r.missed.push(k);
  if (total.guessed && r.amount !== undefined) r.guessed.push('amount');
  if (cur.guessed && r.currency) r.guessed.push('currency');
  return r;
}

/** "Nothing could be read": no amount and no date, the two things without which the receipt is not a receipt. */
export const isUnreadable = (r: Reading): boolean => r.amount === undefined && r.date === undefined;
