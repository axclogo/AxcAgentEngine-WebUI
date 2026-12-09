import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom does not run Lottie's animation loop; avoid timers surviving test teardown.
// jsdom 不运行 Lottie 动画循环，避免计时器在测试环境销毁后继续执行。
vi.mock('lottie-web', () => ({
  default: { loadAnimation: vi.fn(() => ({ destroy: vi.fn() })) },
}));

afterEach(cleanup);
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
vi.stubGlobal(
  'IntersectionObserver',
  class {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() =>
        this.callback(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
);
Element.prototype.scrollIntoView = vi.fn();
Element.prototype.scrollTo = vi.fn();
window.matchMedia = vi
  .fn()
  .mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
// The Semi UI entry loads lottie-web, which draws on a 2D canvas at import time; jsdom has no canvas.
// Semi UI 入口会加载 lottie-web，导入时即调用 2D canvas；jsdom 没有 canvas 实现。
HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ fillRect: vi.fn() })) as never;

// CodeMirror measures text ranges; jsdom has no layout engine. / CodeMirror 需测量文本范围，jsdom 不计算布局。
Range.prototype.getClientRects = vi.fn(() => [] as unknown as DOMRectList);
Range.prototype.getBoundingClientRect = vi.fn(() => new DOMRect());
