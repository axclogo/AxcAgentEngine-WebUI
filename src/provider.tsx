import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfigProvider, LocaleProvider } from '@douyinfe/semi-ui';
import type { Locale } from '@douyinfe/semi-ui/lib/es/locale/interface';
import zh_CN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
import type { ConversationClient, SimulationClient } from './core';
import type { ManagementSurfaceClient, StudioClient } from './client';
import type { PluginInfo, Provider } from './studio/schema';
import type { LinkProps } from './markdown';
import type { Message } from './core';
// Keep root styles with the component that uses them, including tree-shaken builds. / 根样式跟随实际使用它的组件，避免被摇树裁掉。
import './styles.css';

export type Theme = 'light' | 'dark' | 'system';
export type StudioSurfaceClient = ConversationClient | SimulationClient | ManagementSurfaceClient;

/** Optional host-provided engine declarations; conversation surfaces work without a plugin catalog. */
export type PluginCatalog = (signal?: AbortSignal) => Promise<PluginInfo[]>;

export interface StudioConfig<C extends StudioSurfaceClient = StudioClient> {
  client: C;
  /** Host-side link renderer for message links (permissions, in-app drawers). / 宿主链接渲染。 */
  Link?: React.ComponentType<LinkProps>;
  /** Override message rendering; return null/undefined for the default Markdown. */
  renderMessage?: (message: Message) => React.ReactNode;
  /** Optional tool display names and session-tool declarations. / 可选的工具显示名与会话工具声明。 */
  toolCatalog?: PluginCatalog;
  /** Optional provider/model catalog for conversation-only surfaces such as archive summaries. */
  modelCatalog?: (signal?: AbortSignal) => Promise<Provider[]>;
}
const StudioContext = React.createContext<StudioConfig<StudioSurfaceClient> | null>(null);
export function useStudio<C extends StudioSurfaceClient = StudioClient>(): StudioConfig<C> {
  const value = React.useContext(StudioContext);
  if (!value) throw new Error('Agent Studio 组件需要放在 <StudioProvider> 内');
  return value as StudioConfig<C>;
}

function useResolvedTheme(theme?: Theme): 'light' | 'dark' | undefined {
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
  if (!theme) return undefined;
  return theme === 'system' ? (system ? 'dark' : 'light') : theme;
}

export interface StudioProviderProps<C extends StudioSurfaceClient = StudioClient> extends StudioConfig<C> {
  /** Visual hint only; the host owns Semi's global body[theme-mode] state. */
  theme?: Theme;
  /** Semi locale; defaults to zh-CN and is never installed globally. */
  locale?: Locale;
  className?: string;
  style?: React.CSSProperties;
  /** Share a QueryClient with the host app; one is created otherwise. */
  queryClient?: QueryClient;
  children: React.ReactNode;
}
/**
 * Root of every SDK surface: host-controlled theme/locale, local popup container and data cache.
 * 所有 SDK 界面的根：宿主控制主题与语言、根节点内浮层、数据缓存。
 */
export function StudioProvider<C extends StudioSurfaceClient>({
  client,
  Link,
  renderMessage,
  toolCatalog,
  modelCatalog,
  theme,
  locale = zh_CN,
  className,
  style,
  queryClient,
  children,
}: StudioProviderProps<C>) {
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
  const config = React.useMemo(
    () => ({ client, Link, renderMessage, toolCatalog, modelCatalog }),
    [client, Link, renderMessage, toolCatalog, modelCatalog],
  );
  const rootClassName = ['axc-root', resolved === 'dark' ? 'semi-always-dark' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <div ref={root} className={rootClassName} style={style} data-theme={resolved}>
      <QueryClientProvider client={qc}>
        <StudioContext.Provider value={config}>
          <ConfigProvider getPopupContainer={popupContainer} locale={locale}>
            <LocaleProvider locale={locale}>{children}</LocaleProvider>
          </ConfigProvider>
        </StudioContext.Provider>
      </QueryClientProvider>
    </div>
  );
}
