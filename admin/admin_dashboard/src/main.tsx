import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { ApiError } from './api/client';
import App from './App';
import { AuthProvider } from './auth/AuthContext';
import { LiveProvider } from './realtime/LiveProvider';
import './styles.css';
import './superadmin.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import './theme.css';
import { applyThemeMode, storedThemeMode } from './lib/themeMode';

// Light / Dark / System: applied before the first paint, so the page never flashes the wrong colours.
applyThemeMode(storedThemeMode());

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      // Never retry a request the API refused on purpose (permission, validation, not found).
      retry: (failures, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <LiveProvider>
            <App />
          </LiveProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
