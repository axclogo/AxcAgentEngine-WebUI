import { useStudio } from './provider';
import { Markdown } from './markdown';
/**
 * Markdown for conversation content inside StudioProvider, always with the host's `Link` and `protocolLinks`.
 * 会话内容的 Markdown，始终使用宿主注入的 `Link` 与 `protocolLinks`。
 */
export function HostMarkdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const { Link, protocolLinks } = useStudio();
  return <Markdown text={text} streaming={streaming} Link={Link} protocolLinks={protocolLinks} />;
}
