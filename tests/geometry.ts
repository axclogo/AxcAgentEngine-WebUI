import { act } from '@testing-library/react';
/** Geometry for the UIKit virtual list (ChatThread) in jsdom, where every element has zero size. Copied from AxcUIKit list/tests. / jsdom 下 VirtualList 的尺寸桩。 */
export interface Geometry {
  /** Height of one item by index. */
  itemHeight: (index: number) => number;
  /** Height of the scroll container. */
  viewport: number;
  /** Scroll position of an element. */
  top: (element: HTMLElement) => number;
  /** Moves the scroll container like a user and dispatches the scroll event. */
  scrollTo: (element: HTMLElement, top: number) => Promise<void>;
  restore: () => void;
}
const scrolls = new WeakMap<Element, number>();
/**
 * Gives the virtual list sizes: the scroll container (`.axc-virtual-list-scroll`) is `viewport` high and as
 * tall as its spacer, and each item (`[data-index]`) is `itemHeight(index)` high. Assigned scroll positions
 * are clamped like a browser and announced with an asynchronous scroll event.
 */
export function installGeometry(options: {
  viewport: number;
  itemHeight: (index: number) => number;
}): Geometry {
  const proto = HTMLElement.prototype;
  const isScroll = (element: Element) => element.classList.contains('axc-virtual-list-scroll');
  const space = (element: Element) =>
    parseFloat((element.firstElementChild as HTMLElement).style.height) || 0;
  const max = (element: Element) => Math.max(space(element) - options.viewport, 0);
  const saved = ['clientHeight', 'scrollHeight', 'scrollTop', 'offsetHeight', 'scrollTo'].map(
    (name) =>
      [
        name,
        Object.getOwnPropertyDescriptor(proto, name) ??
          Object.getOwnPropertyDescriptor(Element.prototype, name),
      ] as const,
  );
  const define = (name: string, descriptor: PropertyDescriptor) =>
    Object.defineProperty(proto, name, { configurable: true, ...descriptor });
  define('clientHeight', {
    get(this: HTMLElement) {
      return isScroll(this) ? options.viewport : 0;
    },
  });
  define('scrollHeight', {
    get(this: HTMLElement) {
      return isScroll(this) ? space(this) : 0;
    },
  });
  define('offsetHeight', {
    get(this: HTMLElement) {
      return this.dataset.index === undefined ? 0 : options.itemHeight(Number(this.dataset.index));
    },
  });
  define('scrollTop', {
    get(this: HTMLElement) {
      return scrolls.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      scrolls.set(this, Math.min(Math.max(value, 0), isScroll(this) ? max(this) : 0));
      queueMicrotask(() => this.dispatchEvent(new Event('scroll')));
    },
  });
  define('scrollTo', {
    value(this: HTMLElement, arg: ScrollToOptions) {
      this.scrollTop = arg.top ?? 0;
    },
  });
  return {
    ...options,
    top: (element) => element.scrollTop,
    async scrollTo(element, top) {
      await act(async () => {
        element.scrollTop = top;
        await Promise.resolve();
      });
    },
    restore() {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(proto, name, descriptor);
        else Reflect.deleteProperty(proto, name);
      }
    },
  };
}
