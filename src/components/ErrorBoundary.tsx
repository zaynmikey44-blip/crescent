import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let displayMessage = 'An unexpected error occurred while loading this section.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string };
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        displayMessage = parsed.error;
      } else if (error.message) {
        displayMessage = error.message;
      }
    } catch {
      if (error.message) {
        displayMessage = error.message;
      }
    }
    return { hasError: true, message: displayMessage };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[260px] flex-col items-center justify-center border border-white/15 bg-[#080808] p-8 text-center text-white">
          <p className="text-[11px] tracking-[0.2em] uppercase text-neutral-500">Application Notice</p>
          <h2 className="mt-2 font-display text-2xl text-white">Unable to complete request</h2>
          <p className="mt-2 max-w-md text-xs leading-relaxed text-neutral-400">{this.state.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="mt-5 min-h-[40px] border border-white/25 px-5 py-2 text-xs tracking-[0.16em] uppercase text-white transition-colors hover:bg-white hover:text-black"
          >
            Try Again
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
