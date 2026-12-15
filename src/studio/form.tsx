import type { ReactNode } from 'react';
import { Form, Modal, Typography } from '@douyinfe/semi-ui';
import type { ZodType } from 'zod';

/** Shared editor geometry; Semi owns focus and keyboard behavior. / 统一编辑器尺寸，焦点与键盘行为交给 Semi。 */
export function EditorModal({
  visible,
  title,
  width = 640,
  children,
  footer,
  onClose,
  closeOnEsc = true,
}: {
  visible: boolean;
  title: ReactNode;
  width?: number;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
  closeOnEsc?: boolean;
}) {
  return (
    <Modal
      visible={visible}
      centered
      width={width}
      style={{ maxWidth: 'calc(100vw - 32px)' }}
      bodyStyle={{ maxHeight: 'calc(100dvh - 224px)', overflow: 'auto' }}
      maskClosable={false}
      closeOnEsc={closeOnEsc}
      title={title}
      onCancel={onClose}
      footer={footer}
    >
      {children}
    </Modal>
  );
}

/**
 * Id of a FieldRow label. Semi Select and AutoComplete put `id` on a wrapper that `<label for>` cannot name, so they
 * reference the label with `aria-labelledby`. / Semi 下拉与自动完成的 id 不在可关联元素上，需用 aria-labelledby 引用标签。
 */
export const labelId = (htmlFor: string) => `${htmlFor}-label`;
export function FieldRow({
  label,
  htmlFor,
  required,
  error,
  hint,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  required?: boolean;
  error?: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Form.Slot
      className={className}
      label={{ text: label, required, name: htmlFor, id: htmlFor ? labelId(htmlFor) : undefined }}
      error={{
        error,
        helpText: hint ? (
          <Typography.Text type="secondary" size="small">
            {hint}
          </Typography.Text>
        ) : undefined,
        validateStatus: error ? 'error' : 'default',
      }}
    >
      {children}
    </Form.Slot>
  );
}
/** Validate with the zod contract; issues keyed by dotted path. / 用 zod 契约校验，问题按点路径索引。 */
export function validate<T>(
  schema: ZodType<T>,
  values: unknown,
): { data?: T; errors: Record<string, string> } {
  const r = schema.safeParse(values);
  if (r.success) return { data: r.data, errors: {} };
  const errors: Record<string, string> = {};
  for (const issue of r.error.issues) errors[issue.path.join('.')] ??= issue.message;
  return { errors };
}
