<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="Tunako Expenses" src=".github/assets/logo.svg" height="48">
  </picture>
</p>

**Expense reports.** Tunako Expenses is one of the sixteen apps of [Tunako](https://tunako-app.github.io/landing/), a suite of business apps with one account, one look, and links between the apps instead of copies, made by the team behind [Invoicerr](https://invoicerr.app).

## What works now

Every MVP row of the spec, against `openapi/expenses.yaml` of the platform:

- Receipts are Drive files (`Notes de frais / <employee> / <YYYY-MM>`, made by Expenses acting for the employee); an expense keeps only the reference. Photo or PDF, several pages, `clientId` so a photo queued offline is sent once.
- **The reader is local.** It takes the text Drive's OCR extracts (`drive.file.text.extracted`) or a PDF's text layer, then rules find the date, merchant, total, currency and VAT. What it finds is marked "Lu sur le reçu" until the employee changes it. A receipt with nothing readable is flagged and the employee gets "Reprendre la photo". No cloud call, no other OCR engine. The rules are tested on thirteen French receipt texts (restaurants, train, hotel, toll, supermarket, fuel, parking in CHF and the hard ones: `src/reader/fixtures.ts`).
- Expenses with a category (account, proposed VAT, cap per expense, night or guest), two payment means only (employee advance, company paid), foreign currencies converted once at the reference rate of the day of the expense and kept on it, a duplicate warning and a cap warning that never block.
- Reports: draft, submitted, changes requested, approved, refused, reimbursed, closed. Checks before sending (a receipt per line, required fields, caps with a reason, duplicates), one approver (the manager of People, an override, or the admin's default), approval one by one or grouped, refusal and complement with a reason, comments and history.
- Accounting: receipts checked line by line, "marquer remboursée" (nothing is paid, the day is recorded), periods closed and locked. **A period cannot be closed while one of its reports is submitted** (the button says why); drafts and reports sent back for a complement move to the next open period at the close.
- Exports: one CSV per period, one line per expense, dropped in Drive (`Comptabilité / Exports / <YYYY-MM>`), provisional until the close. Sent to nobody.
- Rebilling to Invoicerr: a rebillable expense becomes a line of a draft invoice (the receipt's Drive link in the invoice notes), through a connector configured by the admin (base URL and a write-only key, stored encrypted).
- ID groups give the accountant and finance roles; People gives profiles, managers (a manager change moves the waiting reports at once) and departures (the last day, the drafts are submitted with the mention "départ", People is told).
- Events through the outbox as the contract lists, cards for `expenses:report` and `expenses:expense`, `GET /api/todo` for Home, search, a journal. Mails of approval and refusal go through Mail's transactional call.
- The web app, in French, after the mockups: Mes dépenses, Nouvelle dépense, Mes notes, the page of a report, À approuver, Comptabilité, Exports, Réglages. The five phone screens are the same pages at 390 px (a bottom bar and the camera page).

Not done (V2 or later in the spec): two level approval, deputies, the Docs spreadsheet and the audit folder, kilometre and per diem rates, drafts reminder, analyses, country rules. Reading by AI is not wired (there is no AI contract yet): turning it on changes nothing today. Vault is not built: the Invoicerr key is typed in Réglages and a Vault reference is refused with 422.

## Run it locally

You need the platform checkout next to this repository (`../platform`) with its services running:

```sh
cd ../platform && npm ci && npm run build && npm run stack:services && npm run seed
cd ../expenses
npm install --install-links
npm run build
EXPENSES_SERVICE_TOKEN=<token of the ID service account> EXPENSES_SECRET_KEY=<a long random string> npm start
# http://localhost:5112 (needs Tunako ID on :5100 to sign in)
npm test                       # integration tests against the running services
```

`npm run build` once, then restart; for the web alone, `npm run dev:web` proxies `/api` to :5112.

## Environment variables

Read by `@tunako/nest`: `TUNAKO_ORG`, `TUNAKO_APPS`, `HOST`, `PORT` (5112), `DATABASE_URL` (default `postgres://postgres@127.0.0.1:5132/expenses`), `NATS_URL`, `OPENFGA_URL`, `OPENFGA_STORE_NAME`, `OIDC_ISSUER`, `OIDC_JWKS_URL`, `WEB_DIR`, `APP_URL_<APP>`. Own to Expenses:

| Variable | What it is |
| --- | --- |
| `EXPENSES_SERVICE_TOKEN` | Access token of an ID service account with the app roles `drive:act-as` and `mail:sender` and read access to People and ID. Without it Drive, People, ID and Mail are not called: no receipt can be stored. |
| `EXPENSES_SECRET_KEY` | Encrypts the Invoicerr key (AES-256-GCM). Without it a typed key is refused (422). |
| `EXPENSES_MAIL_FROM` | The address the confirmation mails come from. Without it no mail is queued. |
| `EXPENSES_JOBS=off` | Stops the hourly departures job. |
| `EXPENSES_MAILER=off` | Stops the mail worker (tests). |

Tests also read `PLATFORM_DIR` (where `stack/openfga/model.json` is).

## Image

Pushing a tag `v*` (for example `git tag v2026.12.1 && git push origin v2026.12.1`) runs `.github/workflows/release.yml`,
which publishes `ghcr.io/tunako-app/expenses:<version>` and `:latest` for `linux/amd64` and `linux/arm64`, with a provenance
attestation. The image listens on port 5112.

## How it fits in the suite

- One account for every app, through [Tunako ID](https://github.com/tunako-app/id).
- One look, from the [Tunako brand](https://github.com/tunako-app/brand): the same type, colours and components in every app.
- Links instead of copies: what Expenses shares with another app is a link to the original, not a duplicate.

## The mark

<img src=".github/assets/mark.svg" width="64" height="64" alt="">

The receipt prints down. Every Tunako app cuts the same rounded plane along the same two faults, and the piece that says what the app does takes its family colour, here the Organise family. The logos come from the [brand repository](https://github.com/tunako-app/brand).

## The sixteen apps

| | App | What it is |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/tunako-app/chat/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Chat](https://github.com/tunako-app/chat) | Team chat and video calls. |
| <img src="https://raw.githubusercontent.com/tunako-app/mail/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Mail](https://github.com/tunako-app/mail) | Mail, calendars, contacts and booking pages. |
| <img src="https://raw.githubusercontent.com/tunako-app/crm/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako CRM](https://github.com/tunako-app/crm) | Client accounts, contacts and the sales pipeline. |
| <img src="https://raw.githubusercontent.com/tunako-app/ai/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako AI](https://github.com/tunako-app/ai) | One AI chat for the whole company. |
| <img src="https://raw.githubusercontent.com/tunako-app/docs/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Docs](https://github.com/tunako-app/docs) | Documents, spreadsheets and presentations. |
| <img src="https://raw.githubusercontent.com/tunako-app/notes/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Notes](https://github.com/tunako-app/notes) | Collaborative pages, wiki and notes. |
| <img src="https://raw.githubusercontent.com/tunako-app/drive/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Drive](https://github.com/tunako-app/drive) | File storage, sharing and archiving. |
| <img src="https://raw.githubusercontent.com/tunako-app/tasks/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Tasks](https://github.com/tunako-app/tasks) | Tasks and projects. |
| <img src="https://raw.githubusercontent.com/tunako-app/forms/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Forms](https://github.com/tunako-app/forms) | Internal and public forms and surveys. |
| <img src="https://raw.githubusercontent.com/tunako-app/home/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Home](https://github.com/tunako-app/home) | The start page that links every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/expenses/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Expenses](https://github.com/tunako-app/expenses) | Expense reports. |
| <img src="https://raw.githubusercontent.com/tunako-app/people/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako People](https://github.com/tunako-app/people) | Simple HR. |
| <img src="https://raw.githubusercontent.com/tunako-app/vault/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Vault](https://github.com/tunako-app/vault) | A password manager for teams. |
| <img src="https://raw.githubusercontent.com/tunako-app/id/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako ID](https://github.com/tunako-app/id) | One account for every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/devices/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Devices](https://github.com/tunako-app/devices) | Company computers, set up and signed in with Tunako ID. |
| <img src="https://raw.githubusercontent.com/tunako-app/sign/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Sign](https://github.com/tunako-app/sign) | Electronic signature of documents. |

## Licence

AGPL-3.0-only, see `LICENSE`. The Tunako name and logos are not licensed for reuse.
