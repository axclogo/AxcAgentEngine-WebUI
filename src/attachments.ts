import type { ChatAttachment } from '@axclogo/uikit/chat/core';
import type { Attachment } from './core';
/**
 * Composer upload callback: no client-side size or type limit (the host validates), refused when the
 * conversation lost the upload capability, and failures reported once to the page.
 * 输入框上传回调：前端不限制大小与类型（由宿主校验）；会话失去上传能力时拒绝；失败上报页面。
 */
export function attachmentUploader(
  upload: (file: File, signal: AbortSignal) => Promise<Attachment>,
  onError: (message: string) => void,
  allowed: () => boolean = () => true,
) {
  return async (file: File, signal: AbortSignal): Promise<ChatAttachment> => {
    try {
      if (!allowed()) throw new Error('当前会话不支持附件');
      return await upload(file, signal);
    } catch (error) {
      if (!signal.aborted) onError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  };
}
