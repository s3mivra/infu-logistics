import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { startRedNegatives } from './shared/redNegatives';
import { startPhoneCards } from './shared/phoneCards';
import { HAS_CLIENT_LOGIN } from './shared/businessType.js';
import { Suspense, Component, useEffect, useState } from 'react';
import { lazyRetry } from './shared/lazyRetry';

// Guards against the #1 mis-deployment: a client built for one BUSINESS_TYPE
// pointed at a server running the other (fb ↔ log). Fetches the server's mode
// from /health once and shows a loud fixed banner on mismatch. Fails OPEN - any
// fetch error is ignored so a flaky/unreachable health check never blocks the app.
function ModeMismatchBanner() {
  const [serverType, setServerType] = useState(null);
  const clientType = (import.meta.env.VITE_BUSINESS_TYPE || 'fb').toLowerCase();
  useEffect(() => {
    const api = import.meta.env.VITE_API_URL ?? '';
    fetch(`${api}/health`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.businessType) setServerType(String(d.businessType).toLowerCase()); })
      .catch(() => { /* fail open */ });
  }, []);
  if (!serverType || serverType === clientType) return null;
  return (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 99999, background: '#b91c1c', color: '#fff',
      padding: '10px 16px', font: '700 13px system-ui, sans-serif', textAlign: 'center', letterSpacing: '0.02em' }}>
      ⚠️ Configuration mismatch: this app was built for <b>{clientType.toUpperCase()}</b> but the server is running <b>{serverType.toUpperCase()}</b>.
      Set VITE_BUSINESS_TYPE and the server’s BUSINESS_TYPE to the same value and rebuild the client.
    </div>
  );
}

import UiProvider from './shared/ui/UiProvider';
import ProgressPanel from './shared/ProgressPanel';

const CustomerMenu = lazyRetry(() => import('./features/menu/CustomerMenu'));
const CustomerDisplay = lazyRetry(() => import('./features/orders/CustomerDisplay'));
const AdminDashboard = lazyRetry(() => import('./features/dashboard/AdminDashboard'));
const SuperAdminPanel = lazyRetry(() => import('./features/super-admin/SuperAdminPanel'));
const QRCodeComponent = lazyRetry(() => import('./features/qr/QRCode'));
const ClientLogin = lazyRetry(() => import('./features/client-portal/ClientLogin'));
const ClientOrderPage = lazyRetry(() => import('./features/client-portal/ClientOrderPage'));
const HelpButton = lazyRetry(() => import('./features/client-portal/HelpButton'));
const ScannerPage = lazyRetry(() => import('./features/scanner/ScannerPage'));
const ClientOnboarding = lazyRetry(() => import('./features/client-portal/ClientOnboarding'));
const LegalPage = lazyRetry(() => import('./features/legal/LegalPage'));
//fix
class ErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-page-bg flex flex-col items-center justify-center text-center px-6">
          <p className="text-4xl mb-4">⚠️</p>
          <h1 className="text-fg text-xl font-bold mb-2">Something went wrong</h1>
          <p className="text-fg/70 text-sm mb-6">{this.state.error.message}</p>
          <button
            onClick={() => { this.setState({ error: null }); window.location.reload(); }}
            className="bg-brand text-on-brand px-6 py-2 rounded-lg font-bold"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  useEffect(() => {
    // The app has one look (black and green); see below.
    // The client portal owns its own appearance (see clientTheme.js) - a shop
    // restyling its POS must not restyle its customers' portals, so skip the
    // staff theme entirely on portal routes.
    if (window.location.pathname.startsWith('/client')) return;
    let saved = null;
    try { saved = localStorage.getItem('dash.theme'); } catch { /* private mode */ }
    // One look only: the original black and green. A theme saved by an older
    // version (Light, Amber, Ocean) is cleared rather than applied.
    if (saved && saved !== 'default') { try { localStorage.removeItem('dash.theme'); } catch { /* ignore */ } }
    document.documentElement.setAttribute('data-theme', 'default');
    // Negative amounts in red, app-wide.
    const stopRed = startRedNegatives();
    // Tables read as cards on phones, app-wide.
    const stopCards = startPhoneCards();
    // App-wide font size. Everything is rem-based, so scaling the root font-size
    // scales all text AND spacing proportionally - one knob for the whole app.
    // Per-device (localStorage) so each tablet/station picks what's comfortable.
    let scale = null;
    try { scale = localStorage.getItem('dash.fontScale'); } catch { /* private mode */ }
    document.documentElement.style.fontSize = (16 * (Number(scale) || 100) / 100) + 'px';
    // Touch screen: bigger tap targets everywhere (index.css, .touch-mode).
    try { document.documentElement.classList.toggle('touch-mode', localStorage.getItem('dash.touch') === '1'); } catch { /* private mode */ }
    return () => { stopRed(); stopCards(); };
  }, []);

  return (
    <ErrorBoundary>
      {/* UiProvider wraps the whole app (not just the dashboard) so the customer
          menu and client portal get the same toasts/confirms instead of the
          browser's native dialogs. */}
      <UiProvider>
      <ModeMismatchBanner />
      {/* What is importing / exporting / waiting on the server, app-wide. */}
      <ProgressPanel />
      <Router>
        <Suspense fallback={
          <div className="min-h-screen bg-page-bg flex flex-col items-center justify-center">
            <div className="w-12 h-12 border-4 border-t-transparent rounded-full animate-spin mb-4 border-brand"></div>
            <p className="text-brand-text font-bold tracking-widest uppercase">Loading System...</p>
          </div>
        }>
          <Routes>
            <Route path="/" element={<Navigate to="/admin" replace />} />
            <Route path="/menu/:table" element={<CustomerMenu />} />
            <Route path="/display" element={<CustomerDisplay />} />
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/admin/admin-panel" element={<SuperAdminPanel />} />
            <Route path="/generate-qr" element={<QRCodeComponent />} />
            <Route path="/scan/:token" element={<ScannerPage />} />
            {/* The client portal: logistics only. A cafe's customers order from
                the table QR and have no account, so these pages do not exist
                there (the server refuses the sign-in as well). */}
            {HAS_CLIENT_LOGIN && <>
              <Route path="/client-login" element={<ClientLogin />} />
              <Route path="/client-order" element={<><ClientOrderPage /><HelpButton /></>} />
              <Route path="/client/portal" element={<ClientLogin />} />
              <Route path="/client/portal/:userid" element={<><ClientOrderPage /><HelpButton /></>} />
              <Route path="/client-onboard/:token" element={<ClientOnboarding />} />
            </>}
            <Route path="/privacy" element={<LegalPage doc="privacy" />} />
            <Route path="/terms" element={<LegalPage doc="terms" />} />
            {/* An address that is not a page (a portal link opened on a cafe) goes home. */}
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </Suspense>
      </Router>
      </UiProvider>
    </ErrorBoundary>
  );
}

export default App;