import type { Reading } from './rules';

/**
 * Receipt texts as Drive's OCR (or a PDF's text layer) hands them over, written by hand to look like the real
 * thing: restaurants, train, hotel, toll, supermarket, fuel, parking abroad. Some are hard on purpose. `expected`
 * is what the rules must find; `knownMisses` is what they cannot, listed here so the gap is on record and a
 * change in the rules that closes it makes the test fail until the list is updated.
 */
export interface Fixture {
  name: string;
  text: string;
  expected: Partial<Omit<Reading, 'missed' | 'guessed'>>;
  knownMisses?: Reading['missed'];
  /** Fields found, but only by a guess (no label named the total, no symbol named the currency). */
  guessed?: Reading['guessed'];
}

export const TODAY = '2026-12-12';

export const FIXTURES: Fixture[] = [
  {
    name: 'restaurant, ticket de caisse (the mockup)',
    text: `LE BISTROT DE LA GARE
14 rue Félix Poulat
38000 Grenoble
SIRET 512 604 118 00027
--------------------------
08/12/2026            22:05
Table 12            Couverts 1
1 Entrecôte frites        19,50
1 Verre de côtes-du-Rhône  6,50
1 Café                     2,50
--------------------------
TOTAL TTC             28,50 €
dont TVA 10 %          2,59
Hors taxe             25,91
Merci de votre visite
A bientôt`,
    expected: {
      date: '2026-12-08',
      merchant: 'Le Bistrot de la Gare',
      amount: 28.5,
      currency: 'EUR',
      vatAmount: 2.59,
      vatRatePercent: 10,
    },
  },
  {
    name: 'train, billet SNCF Connect',
    text: `SNCF Voyageurs
Confirmation de commande
Commande n° HJK4TP
Date de commande : 05/11/2026
Lyon Part-Dieu -> Dijon Ville   Aller-retour 2nde classe
1 voyageur adulte
Prix : 48,20 €
dont TVA 10 % : 4,38 €
Paiement par carte bancaire 48,20 EUR`,
    expected: {
      date: '2026-11-05',
      merchant: 'SNCF Voyageurs',
      amount: 48.2,
      currency: 'EUR',
      vatAmount: 4.38,
      vatRatePercent: 10,
    },
  },
  {
    name: 'hotel, facture with the total under its label',
    text: `HÔTEL DES CIMES
14 quai des Allobroges
73000 Chambéry
Tél 04 79 00 00 00
Facture du 1 décembre 2026
Facture N° 20261201-004

1 nuit, chambre double     112,73
Petit-déjeuner inclus        0,00
Sous-total HT              112,73
TVA 10 %                    11,27
TOTAL TTC
124,00 €
Réglé par carte bancaire. Merci de votre visite.`,
    expected: {
      date: '2026-12-01',
      merchant: 'Hôtel des Cimes',
      amount: 124,
      currency: 'EUR',
      vatAmount: 11.27,
      vatRatePercent: 10,
    },
  },
  {
    name: 'toll, AREA ticket',
    text: `AUTOROUTES PARIS-RHONE-ALPES
AREA - Péage de Chambéry Nord
Ticket n° 004512
Date : 02/12/2026 17:41
Classe 1
Montant TTC            14,60 EUR
TVA 20 %                2,43
Payé par CB`,
    expected: {
      date: '2026-12-02',
      merchant: 'Autoroutes Paris-Rhone-Alpes',
      amount: 14.6,
      currency: 'EUR',
      vatAmount: 2.43,
      vatRatePercent: 20,
    },
  },
  {
    name: 'supermarket, several VAT rates and a payment line',
    text: `CARREFOUR MARKET
GRENOBLE ALSACE LORRAINE
Rue d'Alsace 38000 Grenoble
11/12/2026 12:14 Caisse 04
EAU MINERALE 6X1.5L        3,12
SANDWICH POULET            4,50
PAIN AU CHOCOLAT           1,20
STYLO BILLE X4             2,99
NB ARTICLES : 4
TOTAL A PAYER             11,81 EUR
CB VISA                   11,81
TVA   TAUX     HT      TVA
A     5,50%    8,40    0,46
B    20,00%    2,49    0,50
Merci de votre visite`,
    expected: {
      date: '2026-12-11',
      merchant: 'Carrefour Market',
      amount: 11.81,
      currency: 'EUR',
      vatAmount: 0.96,
    },
    knownMisses: ['vatRatePercent'],
  },
  {
    name: 'taxi, short receipt',
    text: `TAXIS GRENOBLOIS
Reçu de course
09/12/2026
Gare de Grenoble -> Atelier Morel
Total TTC : 18,40 EUR
TVA 10% : 1,67`,
    expected: {
      date: '2026-12-09',
      merchant: 'Taxis Grenoblois',
      amount: 18.4,
      currency: 'EUR',
      vatAmount: 1.67,
      vatRatePercent: 10,
    },
  },
  {
    name: 'office supplies, two-digit year and a thousands space',
    text: `BUREAU VALLEE VILLEURBANNE
Tel 04 72 00 00 00
Ticket 0045-221
20.11.26 14:02
CARTOUCHES ENCRE X2        1 029,00
CLASSEURS X10                 41,00
TOTAL                      1 070,00 EUR
dont TVA 20,00 %             178,33
Espèces                    1 100,00
Rendu monnaie                 30,00`,
    expected: {
      date: '2026-11-20',
      merchant: 'Bureau Vallee Villeurbanne',
      amount: 1070,
      currency: 'EUR',
      vatAmount: 178.33,
      vatRatePercent: 20,
    },
  },
  {
    name: 'fuel, station-service',
    text: `STATION TOTALENERGIES
ZA Les Fontanelles 38190 Brignoud
Ticket de caisse
Date: 04/12/2026  Heure: 07:38
Pompe 5  Gazole
Volume: 45,12 L   Prix/L: 1,737
Montant: 78,40 EUR
TVA 20%: 13,07
CB`,
    expected: {
      date: '2026-12-04',
      merchant: 'Station Totalenergies',
      amount: 78.4,
      currency: 'EUR',
      vatAmount: 13.07,
      vatRatePercent: 20,
    },
  },
  {
    name: 'parking in Switzerland, CHF and no VAT line',
    text: `Parking Cornavin
Genève
Quittance 18.11.2026 09:12
Durée 4h20
TOTAL CHF 24.00
Payé par carte`,
    expected: { date: '2026-11-18', merchant: 'Parking Cornavin', amount: 24, currency: 'CHF' },
    knownMisses: ['vatAmount', 'vatRatePercent'],
  },
  {
    name: 'hard: OCR read a zero as the letter O in the total',
    text: `BRASSERIE CHAVANT
3 place Chavant 38000 Grenoble
09/12/2026 13:21
Menu du jour x2        32,00
Café x2                 4,00
Pourboire               2,00
TOTAL TTC             38,0O €
TVA 10 %               3,45`,
    expected: { date: '2026-12-09', merchant: 'Brasserie Chavant', vatRatePercent: 10 },
    // The total reads "38,0O": no amount has two digits after the comma there. The rules then guess the largest
    // number they can read, which is the menu line 32,00 and is WRONG (the real total is 38,00): it is only
    // reported as `guessed`, which is what the screen must tell the employee to check.
    guessed: ['amount', 'currency'],
  },
  {
    name: 'hard: labels in one block, amounts in another (a column layout)',
    text: `CAFE DU THEATRE
Chambéry
01/12/2026
Déjeuner
Sous-total
TVA 10 %
Total

21,64
2,16
23,80`,
    expected: {
      date: '2026-12-01',
      merchant: 'Cafe du Theatre',
      amount: 23.8,
      vatRatePercent: 10,
      vatAmount: 2.16,
    },
    // "Total" is alone on its line and its amount is in a column far below: no label reaches it. The rules guess
    // the largest amount, which happens to be right here (and would not be with a tip line), and work the VAT out
    // from the rate. The currency is on no line at all.
    knownMisses: ['currency'],
    guessed: ['amount'],
  },
  {
    name: 'hard: a purchase in words, a dollar sign, a future validity date',
    text: `Adobe Systems Software Ireland
Receipt
Le 3 décembre 2026
Creative Cloud, 1 month
Valable jusqu'au 03/01/2027
Total $59.99
VAT 0%   $0.00`,
    expected: {
      date: '2026-12-03',
      merchant: 'Adobe Systems Software Ireland',
      amount: 59.99,
      currency: 'USD',
    },
    knownMisses: ['vatAmount', 'vatRatePercent'],
  },
  {
    name: 'hard: only a photo of nothing',
    text: `~~ ,
 ..  - '
l1 |`,
    expected: {},
    knownMisses: ['date', 'merchant', 'amount', 'currency', 'vatAmount', 'vatRatePercent'],
  },
];
