export class Notice {
  constructor(public message: string) {}
}

export interface MockVaultFile {
  path: string;
  name: string;
  extension: string;
}

export class App {
  vault = {
    getFiles: (): MockVaultFile[] => [],
  };
}

export interface MockElementOptions {
  cls?: string;
  text?: string;
  type?: string;
  value?: string;
  placeholder?: string;
}

export class MockHTMLElement {
  tagName: string;
  className = '';
  innerText = '';
  textContent = '';
  value = '';
  placeholder = '';
  checked = false;
  selected = false;
  disabled = false;
  min = '';
  step = '';
  rows = 0;
  children: MockHTMLElement[] = [];
  onclick?: (ev?: unknown) => void;
  oninput?: (ev?: unknown) => void;
  onchange?: (ev?: unknown) => void;

  constructor(tagName: string, opts?: MockElementOptions) {
    this.tagName = tagName.toUpperCase();
    if (opts?.cls) this.className = opts.cls;
    if (opts?.text) {
      this.innerText = opts.text;
      this.textContent = opts.text;
    }
    if (opts?.value !== undefined) this.value = opts.value;
    if (opts?.placeholder !== undefined) this.placeholder = opts.placeholder;
  }

  addClass(...classes: string[]): void {
    const set = new Set(this.className.split(' ').filter(Boolean));
    for (const c of classes) set.add(c);
    this.className = Array.from(set).join(' ');
  }

  removeClass(...classes: string[]): void {
    const set = new Set(this.className.split(' ').filter(Boolean));
    for (const c of classes) set.delete(c);
    this.className = Array.from(set).join(' ');
  }

  hasClass(cls: string): boolean {
    return this.className.split(' ').includes(cls);
  }

  empty(): void {
    this.children = [];
    this.innerText = '';
    this.textContent = '';
  }

  setText(text: string): void {
    this.innerText = text;
    this.textContent = text;
  }

  getText(): string {
    return this.textContent || this.innerText;
  }

  createDiv(opts?: MockElementOptions): MockHTMLElement {
    return this.createEl('div', opts);
  }

  createSpan(opts?: MockElementOptions): MockHTMLElement {
    return this.createEl('span', opts);
  }

  createEl(tag: string, opts?: MockElementOptions): MockHTMLElement {
    const child = new MockHTMLElement(tag, opts);
    this.children.push(child);
    return child;
  }

  focus(): void {}

  querySelector(selector: string): MockHTMLElement | null {
    const results = this.querySelectorAll(selector);
    return results.length > 0 ? results[0] : null;
  }

  querySelectorAll(selector: string): MockHTMLElement[] {
    const parts = selector.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return [];

    let currentNodes: MockHTMLElement[] = [this];

    for (const part of parts) {
      const nextNodes: MockHTMLElement[] = [];
      const isClass = part.startsWith('.');
      const isTag = !isClass && !part.startsWith('#');
      const target = isClass ? part.slice(1) : part.toUpperCase();

      for (const node of currentNodes) {
        const walk = (n: MockHTMLElement) => {
          for (const child of n.children) {
            let matches = false;
            if (isClass && child.hasClass(target)) {
              matches = true;
            } else if (isTag && child.tagName === target) {
              matches = true;
            }
            if (matches) {
              nextNodes.push(child);
            }
            walk(child);
          }
        };
        walk(node);
      }
      currentNodes = nextNodes;
    }
    return currentNodes;
  }
}

export class Modal {
  app: App;
  contentEl: MockHTMLElement;
  modalEl: MockHTMLElement;

  constructor(app: App) {
    this.app = app;
    this.contentEl = new MockHTMLElement('div');
    this.modalEl = new MockHTMLElement('div');
  }

  open(): void {
    this.onOpen();
  }

  close(): void {
    this.onClose();
  }

  onOpen(): void {}
  onClose(): void {}
}

const g = globalThis as unknown as Record<string, unknown>;
if (!g.window) {
  g.window = globalThis;
}
if (!g.createDiv) {
  g.createDiv = (opts?: MockElementOptions) => new MockHTMLElement('div', opts);
}
if (!g.createSpan) {
  g.createSpan = (opts?: MockElementOptions) => new MockHTMLElement('span', opts);
}
if (!g.createEl) {
  g.createEl = (tag: string, opts?: MockElementOptions) => new MockHTMLElement(tag, opts);
}
