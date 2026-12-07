import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import 'glisse/styles.css';
import './styles/tokens.css';
import './styles/shopping.css';
import { App } from './App';

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(err: Error) {
    return { hasError: true, message: err?.message || '界面渲染异常' };
  }

  componentDidCatch(err: Error, info: ErrorInfo) {
    console.error('[BuyLens ErrorBoundary]', err, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen flex items-center justify-center p-6">
          <div
            role="alert"
            className="max-w-md w-full rounded-[var(--radius-lg)] border p-6 space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--reject-border)',
            }}
          >
            <h1 className="text-base font-semibold" style={{ color: 'var(--reject-fg)' }}>
              页面渲染出现异常
            </h1>
            <p className="text-xs font-code break-words" style={{ color: 'var(--fg-secondary)' }}>
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-press min-h-9 px-4 rounded-[var(--radius-md)] text-xs font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
            >
              重新加载工作台
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
