import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

type Props = {
  children: ReactNode;
  resetKey?: string;
};

type State = {
  hasError: boolean;
  error: Error | null;
};

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, error: null });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="card p-8 text-center">
          <AlertCircle size={40} className="mx-auto text-amber-500" />
          <h3 className="mt-3 font-display text-lg font-semibold text-navy-900">
            Ocorreu um erro nesta tela
          </h3>
          <p className="mt-2 text-sm text-red-600">
            {this.state.error?.message ?? 'Erro desconhecido durante a renderização.'}
          </p>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            className="btn-primary mt-4"
          >
            <RefreshCw size={18} />
            Tentar novamente
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
