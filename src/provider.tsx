import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfigProvider, LocaleProvider } from '@douyinfe/semi-ui';
import zh_CN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
import type { StudioClient } from './client';
import type { LinkProps } from './markdown';
import type { Message } from './core';
// Keep root styles with the component that uses them, including tree-shaken builds. / 根样式跟随实际使用它的组件，避免被摇树裁掉。
import './styles.css';

export type Theme = 'light' | 'dark' | 'system';
export interface StudioConfig {
  client: StudioClient;
  /** Host-side link renderer for message links (permissions, in-app drawers). / 宿主链接渲染。 */
  Link?: React.ComponentType<LinkProps>;
  /** Override message rendering; return null/undefined for the default Markdown. */
  renderMessage?: (message: Message) => React.ReactNode;
}
const StudioContext = React.createContext<StudioConfig | null>(null);
export function useStudio(): StudioConfig {
  const value = React.useContext(StudioContext);
  if (!value) throw new Error('Agent Studio 组件需要放在 <StudioProvider> 内');
  return value;
}

function useResolvedTheme(theme: Theme) {
  const [system, setSystem] = React.useState(
    () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches,
  );
  React.useEffect(() => {
    if (theme !== 'system' || typeof matchMedia === 'undefined') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => setSystem(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);
  return theme === 'system' ? (system ? 'dark' : 'light') : theme;
}

export interface StudioProviderProps extends StudioConfig {
  theme?: Theme;
  className?: string;
  style?: React.CSSProperties;
  /** Share a QueryClient with the host app; one is created otherwise. */
  queryClient?: QueryClient;
  children: React.ReactNode;
}
/**
 * Root of every SDK surface: theme, Semi locale and popup container, data cache.
 * 所有 SDK 界面的根：主题、Semi 语言与浮层容器、数据缓存。
 */
export function StudioProvider({
  client,
  Link,
  renderMessage,
  theme = 'light',
  className,
  style,
  queryClient,
  children,
}: StudioProviderProps) {
  const [qc] = React.useState(
    () =>
      queryClient ??
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 } },
      }),
  );
  const resolved = useResolvedTheme(theme);
  const root = React.useRef<HTMLDivElement>(null);
  // Semi popups render inside the root so embedded surfaces keep them within the host layout.
  // Semi 浮层渲染在根节点内，嵌入时不脱离宿主布局。
  const popupContainer = React.useCallback(() => root.current ?? document.body, []);
  // Semi UI reads dark mode from <body theme-mode>; it follows the studio theme. / Semi 暗色读取 body 属性，跟随工作台主题。
  React.useEffect(() => {
    if (resolved === 'dark') document.body.setAttribute('theme-mode', 'dark');
    else document.body.removeAttribute('theme-mode');
  }, [resolved]);
  const config = React.useMemo(() => ({ client, Link, renderMessage }), [client, Link, renderMessage]);
  return (
    <div
      ref={root}
      className={className ? `axc-root ${className}` : 'axc-root'}
      style={style}
      data-theme={resolved}
    >
      <QueryClientProvider client={qc}>
        <StudioContext.Provider value={config}>
          <ConfigProvider getPopupContainer={popupContainer}>
            <LocaleProvider locale={zh_CN}>{children}</LocaleProvider>
          </ConfigProvider>
        </StudioContext.Provider>
      </QueryClientProvider>
    </div>
  );
}
