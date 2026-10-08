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
    adapter: {},
    getAbstractFileByPath: (_path: string): unknown => null,
    readBinary: async (_file: unknown): Promise<ArrayBuffer> => new ArrayBuffer(0),
  };
  workspace = {
    containerEl: new MockHTMLElement('div'),
  };
}

export class Plugin {}

export class TFile {
  path = '';
  name = '';
  extension = '';
  basename = '';
}

export interface MockElementOptions {
  cls?: string;
  text?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  title?: string;
  attr?: Record<string, string>;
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
  max = '';
  step = '';
  rows = 0;
  title = '';
  style: Record<string, string> = {};
  children: MockHTMLElement[] = [];
  attributes: Record<string, string> = {};
  private listeners: Record<string, ((ev: unknown) => void)[]> = {};
  onclick?: (ev?: unknown) => void;
  oninput?: (ev?: unknown) => void;
  onchange?: (ev?: unknown) => void;
  scrollTop = 0;

  get clientHeight(): number {
    if (this.style.height && this.style.height.endsWith('px')) {
      return parseInt(this.style.height, 10);
    }
    return 200;
  }

  get scrollHeight(): number {
    const width = parseInt(this.style.width || '', 10) || 280;
    return width < 260 ? 209 : 174;
  }

  getBoundingClientRect(): DOMRect {
    const isWidget = this.hasClass('tempo-widget');
    const height = parseInt(this.style.height, 10) || (isWidget ? 200 : 28);
    const width = parseInt(this.style.width, 10) || (isWidget ? 280 : 28);
    const bottom = 1008;
    const top = isWidget ? bottom - height : 966;
    const btnBottom = isWidget ? 1008 : 994;
    const right = 1920 - 24;
    const left = right - width;
    return {
      top,
      bottom: btnBottom,
      left,
      right,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => {},
    };
  }
  constructor(tagName: string, opts?: MockElementOptions) {
    this.tagName = tagName.toUpperCase();
    if (opts?.cls) this.className = opts.cls;
    if (opts?.text) {
      this.innerText = opts.text;
      this.textContent = opts.text;
    }
    if (opts?.value !== undefined) this.value = opts.value;
    if (opts?.placeholder !== undefined) this.placeholder = opts.placeholder;
    if (opts?.title) {
      this.title = opts.title;
      this.attributes['title'] = opts.title;
    }
    if (opts?.attr) {
      for (const [k, v] of Object.entries(opts.attr)) {
        this.setAttribute(k, String(v));
      }
    }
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
    if (this.children.length > 0) {
      const combined = this.children.map((c) => c.getText()).join('');
      if (combined) return combined;
    }
    return this.textContent || this.innerText;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
    if (name === 'title') {
      this.title = String(value);
    }
  }

  getAttribute(name: string): string | null {
    if (name in this.attributes) return this.attributes[name];
    if (name === 'title') return this.title || null;
    return null;
  }

  hasAttribute(name: string): boolean {
    return name in this.attributes || (name === 'title' && Boolean(this.title));
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
    if (name === 'title') this.title = '';
  }

  addEventListener(event: string, handler: (ev: unknown) => void): void {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(handler);
    if (event === 'click') this.onclick = handler;
  }

  removeEventListener(event: string, handler: (ev: unknown) => void): void {
    if (!this.listeners[event]) return;
    this.listeners[event] = this.listeners[event].filter((h) => h !== handler);
  }

  dispatchEvent(event: { type: string; [key: string]: unknown }): boolean {
    const handlers = this.listeners[event.type];
    if (handlers) {
      for (const h of handlers) h(event);
    }
    return true;
  }
  appendChild(child: MockHTMLElement): MockHTMLElement {
    this.children.push(child);
    return child;
  }

  createDiv(opts?: MockElementOptions): MockHTMLElement {
    return this.createEl('div', opts);
  }

  createSpan(opts?: MockElementOptions): MockHTMLElement {
    return this.createEl('span', opts);
  }

  createSvg(tag: string, opts?: MockElementOptions): MockHTMLElement {
    // Obsidian's `createSvg` runs `cls` through classList.add, which throws on a token
    // containing a space. The mock used to accept it, so a widget that passed
    // 'a b' crashed in Obsidian while every test stayed green — that is exactly how the
    // ring and hourglass shipped broken. Reproduced here so it cannot happen again.
    if (opts?.cls && /\s/.test(opts.cls)) {
      throw new Error(
        `InvalidCharacterError: Failed to execute 'add' on 'DOMTokenList': The token provided ('${opts.cls}') contains HTML space characters, which are not valid in tokens.`,
      );
    }
    return this.createEl(tag, opts);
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
  titleEl: MockHTMLElement;

  constructor(app: App) {
    this.app = app;
    this.contentEl = new MockHTMLElement('div');
    this.modalEl = new MockHTMLElement('div');
    this.titleEl = new MockHTMLElement('div', { cls: 'modal-title' });
  }

  setTitle(title: string): this {
    this.titleEl.setText(title);
    return this;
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
export class MockButtonComponent {
  buttonEl: MockHTMLElement;
  constructor(containerEl: MockHTMLElement) {
    this.buttonEl = containerEl.createEl('button', { cls: 'mod-cta' });
  }
  setButtonText(text: string): this {
    this.buttonEl.setText(text);
    return this;
  }
  setCta(): this {
    this.buttonEl.addClass('mod-cta');
    return this;
  }
  onClick(cb: (ev: unknown) => void): this {
    this.buttonEl.onclick = cb;
    return this;
  }
  setDisabled(disabled: boolean): this {
    this.buttonEl.disabled = disabled;
    return this;
  }
}

export class MockTextComponent {
  inputEl: MockHTMLElement;
  constructor(containerEl: MockHTMLElement) {
    this.inputEl = containerEl.createEl('input', { type: 'text' });
  }
  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }
  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }
  getValue(): string {
    return this.inputEl.value;
  }
  onChange(cb: (value: string) => void): this {
    this.inputEl.onchange = () => cb(this.inputEl.value);
    this.inputEl.oninput = () => cb(this.inputEl.value);
    return this;
  }
}

export class MockToggleComponent {
  toggleEl: MockHTMLElement;
  constructor(containerEl: MockHTMLElement) {
    this.toggleEl = containerEl.createEl('input', { type: 'checkbox' });
  }
  setValue(val: boolean): this {
    this.toggleEl.checked = val;
    return this;
  }
  getValue(): boolean {
    return this.toggleEl.checked;
  }
  onChange(cb: (val: boolean) => void): this {
    this.toggleEl.onchange = () => cb(this.toggleEl.checked);
    return this;
  }
}

export class MockDropdownComponent {
  selectEl: MockHTMLElement;
  options: { value: string; display: string }[] = [];
  constructor(containerEl: MockHTMLElement) {
    this.selectEl = containerEl.createEl('select');
  }
  addOption(value: string, display: string): this {
    this.options.push({ value, display });
    this.selectEl.createEl('option', { value, text: display });
    return this;
  }
  setValue(val: string): this {
    this.selectEl.value = val;
    return this;
  }
  getValue(): string {
    return this.selectEl.value;
  }
  onChange(cb: (val: string) => void): this {
    this.selectEl.onchange = () => cb(this.selectEl.value);
    return this;
  }
}

export class MockSliderComponent {
  sliderEl: MockHTMLElement;
  constructor(containerEl: MockHTMLElement) {
    this.sliderEl = containerEl.createEl('input', { type: 'range' });
  }
  setLimits(min: number, _max: number, step: number): this {
    this.sliderEl.min = String(min);
    this.sliderEl.max = String(_max);
    this.sliderEl.step = String(step);
    return this;
  }
  setValue(val: number): this {
    this.sliderEl.value = String(val);
    return this;
  }
  getValue(): number {
    return Number(this.sliderEl.value);
  }
  onChange(cb: (val: number) => void): this {
    this.sliderEl.onchange = () => cb(Number(this.sliderEl.value));
    this.sliderEl.oninput = () => cb(Number(this.sliderEl.value));
    return this;
  }
}

export class Setting {
  settingEl: MockHTMLElement;
  infoEl: MockHTMLElement;
  nameEl: MockHTMLElement;
  descEl: MockHTMLElement;
  controlEl: MockHTMLElement;

  constructor(containerEl: MockHTMLElement) {
    this.settingEl = containerEl.createDiv({ cls: 'setting-item' });
    this.infoEl = this.settingEl.createDiv({ cls: 'setting-item-info' });
    this.nameEl = this.infoEl.createDiv({ cls: 'setting-item-name' });
    this.descEl = this.infoEl.createDiv({ cls: 'setting-item-description' });
    this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
  }

  setName(name: string): this {
    this.nameEl.setText(name);
    return this;
  }

  setDesc(desc: string): this {
    this.descEl.setText(desc);
    return this;
  }

  setClass(cls: string): this {
    this.settingEl.addClass(cls);
    return this;
  }

  setHeading(): this {
    this.settingEl.addClass('setting-item-heading');
    return this;
  }

  addButton(cb: (btn: MockButtonComponent) => void): this {
    const btn = new MockButtonComponent(this.controlEl);
    cb(btn);
    return this;
  }

  addText(cb: (text: MockTextComponent) => void): this {
    const text = new MockTextComponent(this.controlEl);
    cb(text);
    return this;
  }

  addToggle(cb: (toggle: MockToggleComponent) => void): this {
    const toggle = new MockToggleComponent(this.controlEl);
    cb(toggle);
    return this;
  }

  addDropdown(cb: (dropdown: MockDropdownComponent) => void): this {
    const dd = new MockDropdownComponent(this.controlEl);
    cb(dd);
    return this;
  }

  addSlider(cb: (slider: MockSliderComponent) => void): this {
    const slider = new MockSliderComponent(this.controlEl);
    cb(slider);
    return this;
  }
}

export class PluginSettingTab {
  app: App;
  plugin: unknown;
  containerEl: MockHTMLElement;
  constructor(app: App, plugin: unknown) {
    this.app = app;
    this.plugin = plugin;
    this.containerEl = new MockHTMLElement('div');
  }
  display(): void {}
  hide(): void {}
}
export function setIcon(parent: HTMLElement | MockHTMLElement, iconId: string): void {
  const el = parent as unknown as MockHTMLElement;
  el.addClass?.(`has-icon`, `svg-icon-${iconId}`);
  if (typeof el.createSpan === 'function') {
    el.createSpan({ cls: `svg-icon svg-icon-${iconId}` });
  }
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
if (!g.createSvg) {
  g.createSvg = (tag: string, opts?: MockElementOptions) => new MockHTMLElement(tag, opts);
}
if (!g.addEventListener) {
  const windowListeners: Record<string, ((ev: unknown) => void)[]> = {};
  g.addEventListener = (event: string, handler: (ev: unknown) => void) => {
    if (!windowListeners[event]) windowListeners[event] = [];
    windowListeners[event].push(handler);
  };
  g.removeEventListener = (event: string, handler: (ev: unknown) => void) => {
    if (!windowListeners[event]) return;
    windowListeners[event] = windowListeners[event].filter((h) => h !== handler);
  };
  g.dispatchEvent = (event: { type: string; [key: string]: unknown }) => {
    const handlers = windowListeners[event.type];
    if (handlers) {
      for (const h of handlers) h(event);
    }
    return true;
  };
}
if (!g.setIcon) {
  g.setIcon = setIcon;
}

export async function requestUrl(request: unknown): Promise<{
  status: number;
  headers: Record<string, string>;
  json: unknown;
  text: string;
  arrayBuffer: ArrayBuffer;
}> {
  return {
    status: 200,
    headers: {},
    json: {},
    text: '',
    arrayBuffer: new ArrayBuffer(0),
  };
}
