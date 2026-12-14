import { AppMark, type CreateAction, TunakoBar } from '@tunako/react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router';
import { type ExpensesConfig, useExpensesConfig, useGet } from './lib';
import { Accounting } from './pages/accounting';
import { Approve } from './pages/approve';
import { Exports } from './pages/exports';
import { MyExpenses } from './pages/my-expenses';
import { MyReports } from './pages/my-reports';
import { NewExpense } from './pages/new-expense';
import { Photo } from './pages/photo';
import { ReportPage } from './pages/report';
import { Settings } from './pages/settings';

interface Tab {
  to: string;
  label: string;
  match: (p: string) => boolean;
  show: (c: ExpensesConfig['roles']) => boolean;
}

const TABS: Tab[] = [
  {
    to: '/',
    label: 'Mes dépenses',
    match: (p) => p === '/' || p.startsWith('/depenses') || p.startsWith('/photo'),
    show: () => true,
  },
  { to: '/notes', label: 'Mes notes', match: (p) => p.startsWith('/notes'), show: () => true },
  {
    to: '/approuver',
    label: 'À approuver',
    match: (p) => p.startsWith('/approuver'),
    show: (r) => r.approver,
  },
  {
    to: '/comptabilite',
    label: 'Comptabilité',
    match: (p) => p.startsWith('/comptabilite'),
    show: (r) => r.accountant || r.finance,
  },
  {
    to: '/exports',
    label: 'Exports',
    match: (p) => p.startsWith('/exports'),
    show: (r) => r.accountant || r.finance,
  },
  {
    to: '/reglages',
    label: 'Réglages',
    match: (p) => p.startsWith('/reglages'),
    show: (r) => r.accountant || !!r.admin,
  },
];

function Header({ roles, canCreate }: { roles: ExpensesConfig['roles']; canCreate: boolean }) {
  const { pathname } = useLocation();
  return (
    <div className="ex-appbar">
      <Link to="/" className="ex-appbar__name">
        <AppMark app="expenses" size={28} />
        Expenses
      </Link>
      <nav aria-label="Expenses">
        {TABS.filter((t) => t.show(roles)).map((t) => (
          <Link key={t.to} to={t.to} aria-current={t.match(pathname) ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {canCreate && (
        <Link to="/depenses/nouvelle" className="tk-btn tk-btn--primary ex-appbar__cta">
          + Nouvelle dépense
        </Link>
      )}
    </div>
  );
}

/** The five screens of the phone: the same pages, reached from the bottom. */
function BottomNav({ roles }: { roles: ExpensesConfig['roles'] }) {
  const { pathname } = useLocation();
  const todo = useGet<{ count: number }>(roles.approver ? '/api/todo' : null);
  const items = [
    { to: '/', label: 'Dépenses', ico: '☰', on: pathname === '/' || pathname.startsWith('/depenses') },
    { to: '/photo', label: 'Photo', ico: '◉', on: pathname.startsWith('/photo') },
    { to: '/notes', label: 'Notes', ico: '▤', on: pathname.startsWith('/notes') },
    ...(roles.approver
      ? [{ to: '/approuver', label: 'À approuver', ico: '✓', on: pathname.startsWith('/approuver') }]
      : []),
  ];
  return (
    <nav
      className="ex-bottomnav"
      aria-label="Expenses sur téléphone"
      style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}
    >
      {items.map((i) => (
        <Link key={i.to} to={i.to} aria-current={i.on ? 'page' : undefined}>
          <span className="ex-ico" aria-hidden="true">
            {i.ico}
          </span>
          <span>
            {i.label}
            {i.to === '/approuver' && todo.data?.count ? (
              <span className="ex-badge">{todo.data.count}</span>
            ) : null}
          </span>
        </Link>
      ))}
    </nav>
  );
}

/** `/r/<urn>` is where the cards of this app point: forward to the page of the object. */
function Reference() {
  const { '*': rest } = useParams();
  const parts = (rest ?? '').split(':');
  const type = parts[4];
  const id = parts.slice(5).join(':');
  if (type === 'report') return <Navigate to={`/notes/${id}`} replace />;
  if (type === 'expense') return <Navigate to={`/depenses/${id}`} replace />;
  return <Navigate to="/" replace />;
}

const PATHS = { profile: '/account/profile' };

function Bar() {
  const nav = useNavigate();
  const create: CreateAction[] = [
    { app: 'expenses', label: 'Dépense', onSelect: () => nav('/depenses/nouvelle') },
    { app: 'expenses', label: 'Note de frais', onSelect: () => nav('/notes?new=1') },
  ];
  return <TunakoBar create={create} paths={PATHS} />;
}

function Shell() {
  const config = useExpensesConfig();
  const roles = config.data?.roles ?? { approver: false, accountant: false, finance: false };
  return (
    <div className="tk-page ex-shell">
      <Bar />
      <Header roles={roles} canCreate={!!config.data?.profile} />
      <main className="ex-main" id="main">
        {config.data && !config.data.profile && (
          <div className="ex-banner ex-banner--warn" role="status">
            Vous n’avez pas de profil de frais : il est créé depuis votre fiche People. Vous pouvez consulter
            ce qui vous est ouvert, mais pas saisir de dépense.
          </div>
        )}
        <Routes>
          <Route path="/" element={<MyExpenses />} />
          <Route path="/depenses/nouvelle" element={<NewExpense />} />
          <Route path="/depenses/:id" element={<NewExpense />} />
          <Route path="/photo" element={<Photo />} />
          <Route path="/notes" element={<MyReports />} />
          <Route path="/notes/:id" element={<ReportPage />} />
          <Route path="/approuver" element={<Approve />} />
          <Route path="/comptabilite" element={<Accounting />} />
          <Route path="/exports" element={<Exports />} />
          <Route path="/reglages" element={<Settings />} />
          <Route path="/r/*" element={<Reference />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <BottomNav roles={roles} />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}
