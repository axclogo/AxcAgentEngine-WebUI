import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentStudio, type Theme } from '../src/index';
import { createHttpClient } from '../src/client';
import '@douyinfe/semi-ui/dist/css/semi.min.css';
import './shell.css';

const client = createHttpClient();
const stored = (localStorage.getItem('axc-theme') as Theme | null) ?? 'system';

function App() {
  const [theme, setTheme] = React.useState<Theme>(stored);
  const resolved =
    theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
  React.useEffect(() => {
    if (resolved === 'dark') document.body.setAttribute('theme-mode', 'dark');
    else document.body.removeAttribute('theme-mode');
  }, [resolved]);
  return (
    <AgentStudio
      client={client}
      theme={resolved}
      onThemeChange={(t) => {
        localStorage.setItem('axc-theme', t);
        setTheme(t);
      }}
    />
  );
}
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
