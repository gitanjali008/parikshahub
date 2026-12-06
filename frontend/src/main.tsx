import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type Role = 'Candidate' | 'Finance' | 'Controller' | 'Department';

type ApiResponse = Record<string, unknown>;

async function api(path: string, method = 'GET', body?: unknown): Promise<ApiResponse> {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload: ApiResponse = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { text };
  }
  if (!response.ok) {
    throw new Error(`${response.status}: ${payload.error ?? payload.text ?? 'Request failed'}`);
  }
  return payload;
}

const roles: Role[] = ['Candidate', 'Finance', 'Controller', 'Department'];

function App() {
  const [role, setRole] = useState<Role>('Candidate');
  const [applicantId, setApplicantId] = useState('candidate-001');
  const [revision, setRevision] = useState('1');
  const [centerId, setCenterId] = useState('C-A');
  const [output, setOutput] = useState<ApiResponse>({ message: 'Choose an action' });
  const [busy, setBusy] = useState(false);

  async function run(name: string, task: () => Promise<ApiResponse>) {
    setBusy(true);
    setOutput({ message: `Running ${name}...` });
    try {
      setOutput(await task());
    } catch (error) {
      setOutput({ error: error instanceof Error ? error.message : 'Request failed' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">P</span>
          <div>
            <strong>ParikshaHub</strong>
            <small>Recruitment board</small>
          </div>
        </div>

        <nav aria-label="Role">
          {roles.map((item) => (
            <button
              key={item}
              className={role === item ? 'nav-item active' : 'nav-item'}
              onClick={() => setRole(item)}
              type="button"
            >
              {item}
            </button>
          ))}
        </nav>

        <div className="environment"><span /> Local demo</div>
      </aside>

      <main>
        <header className="topbar">
          <div>
            <p className="eyebrow">Saptagiri State Recruitment Board</p>
            <h1>{role} portal</h1>
          </div>
          <button className="icon-button" type="button" title="Refresh" onClick={() => setOutput({ message: 'Dashboard refreshed' })}>↻</button>
        </header>

        <section className="workspace">
          <div className="action-panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Operations</p>
                <h2>Available actions</h2>
              </div>
              <span className="status-pill">Live services</span>
            </div>

            {role === 'Candidate' && (
              <>
                <label>
                  Candidate ID
                  <input value={applicantId} onChange={(event) => setApplicantId(event.target.value)} />
                </label>
                <div className="button-grid">
                  <button disabled={busy} onClick={() => run('exam fee payment', () => api('/api/payment/payments', 'POST', { applicantId }))} type="button">Create exam payment</button>
                  <button disabled={busy} onClick={() => run('admit card status', () => api(`/api/exam/admit-cards/${applicantId}/status`))} type="button">Admit card status</button>
                  <button disabled={busy} onClick={() => run('result lookup', () => api(`/api/exam/results/${revision}/${applicantId}`))} type="button">Check result</button>
                </div>
              </>
            )}

            {role === 'Finance' && (
              <>
                <label>
                  Candidate ID
                  <input value={applicantId} onChange={(event) => setApplicantId(event.target.value)} />
                </label>
                <button disabled={busy} onClick={() => run('payment reconciliation', () => api('/api/payment/payments', 'POST', { applicantId }))} type="button">Create/reconcile fee</button>
              </>
            )}

            {role === 'Controller' && (
              <>
                <label>
                  Centre ID
                  <input value={centerId} onChange={(event) => setCenterId(event.target.value)} />
                </label>
                <label>
                  Shift
                  <input defaultValue="SH1" />
                </label>
                <button disabled={busy} onClick={() => run('allocation usage', () => api('/api/exam/allocation/usage'))} type="button">View centre usage</button>
              </>
            )}

            {role === 'Department' && (
              <>
                <label>
                  Result revision
                  <input value={revision} onChange={(event) => setRevision(event.target.value)} />
                </label>
                <button disabled={busy} onClick={() => run('live result', () => api('/api/exam/results/live'))} type="button">View live revision</button>
              </>
            )}
          </div>

          <div className="result-panel">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Response</p>
                <h2>Latest result</h2>
              </div>
              {busy && <span className="status-pill working">Working</span>}
            </div>
            <pre>{JSON.stringify(output, null, 2)}</pre>
          </div>
        </section>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /></StrictMode>,
);
