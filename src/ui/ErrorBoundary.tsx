import { Component, type ErrorInfo, type ReactNode } from 'react';
import { getT } from '../i18n';

// Error boundaries: a render error shows a message where it happened instead of removing the whole
// interface (and with it the dialogs that let the user save or quit). The fallbacks are in ErrorFallbacks.tsx.

/** A readable one-liner for whatever was thrown. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' ? error : getT().crash.unknownError;
}

interface BoundaryProps {
  /** What to show instead of the children; `reset` tries rendering them again. */
  fallback: (error: unknown, reset: () => void) => ReactNode;
  onError?: (error: unknown, info: ErrorInfo) => void;
  children?: ReactNode;
}

interface BoundaryState {
  failed: boolean;
  error: unknown;
}

/** Catches errors thrown while rendering (or in effects of) its children. */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { failed: true, error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Render error caught by an error boundary', error, info.componentStack);
    this.props.onError?.(error, info);
  }

  reset = (): void => this.setState({ failed: false, error: null });

  render(): ReactNode {
    return this.state.failed ? this.props.fallback(this.state.error, this.reset) : this.props.children;
  }
}
