/** The part of a document that the web panel paints with, to look at what is on the page without a browser. */
export class SmallElement {
  id = '';
  value = '';
  hidden = false;
  readOnly = false;
  offsetWidth = 0;
  parent?: SmallElement;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly selectionStart = undefined;
  private nodes: (SmallElement | string)[] = [];
  private readonly listeners = new Map<string, ((event: unknown) => unknown)[]>();

  constructor(
    private readonly page: SmallDocument,
    readonly tag: string,
  ) {}

  setAttribute(name: string, value: unknown) {
    if (name === 'id') this.id = String(value);
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(type: string, listener: (event: unknown) => unknown) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  /** What a person does with it. */
  async do(type: string) {
    for (const listener of this.listeners.get(type) ?? []) await listener({ target: this, preventDefault() {} });
  }

  get children() {
    return this.nodes.filter((node): node is SmallElement => node instanceof SmallElement);
  }
  get firstChild() {
    return this.nodes[0] ?? null;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get nextElementSibling() {
    const all = this.parent?.children ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  append(...nodes: (SmallElement | string)[]) {
    for (const node of nodes) this.insertBefore(node, null);
  }
  insertBefore(node: SmallElement | string, next: SmallElement | null) {
    if (node instanceof SmallElement) {
      node.remove();
      node.parent = this;
    }
    this.nodes.splice(next ? this.nodes.indexOf(next) : this.nodes.length, 0, node);
  }
  replaceChildren(...nodes: (SmallElement | string)[]) {
    for (const child of this.children) child.remove();
    this.nodes = [];
    this.append(...nodes);
  }
  remove() {
    // As a browser does: what is no longer there cannot have the focus.
    if (this.parent && this.contains(this.page.activeElement)) this.page.activeElement = this.page.body;
    if (this.parent) this.parent.nodes = this.parent.nodes.filter((node) => node !== this);
    this.parent = undefined;
  }
  contains(other?: SmallElement): boolean {
    return other === this || this.children.some((child) => child.contains(other));
  }

  get textContent(): string {
    return this.nodes.map((node) => (typeof node === 'string' ? node : node.textContent)).join('');
  }
  set textContent(text: string) {
    this.replaceChildren(text);
  }
  focus() {
    this.page.activeElement = this;
  }
  /** Only by `data-key` or by one class, which is all that the page looks for. */
  querySelector(selector: string): SmallElement | null {
    const [, key, name] = /^(?:\[data-key="(.*)"\]|\.([\w-]+))$/.exec(selector) ?? [];
    const isIt = ({ dataset, attributes }: SmallElement) =>
      name ? (attributes.get('class') ?? '').split(' ').includes(name) : dataset.key === key;
    for (const child of this.children) {
      const found = isIt(child) ? child : child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}

export class SmallDocument {
  readonly hidden = false;
  readonly documentElement = new SmallElement(this, 'html');
  readonly body = new SmallElement(this, 'body');
  activeElement = this.body;

  createElement(tag: string) {
    return new SmallElement(this, tag);
  }
  createElementNS(_: string, tag: string) {
    return this.createElement(tag);
  }
  /** Every part that the page asks for is in it. */
  getElementById(id: string) {
    const found = this.body.children.find((child) => child.id === id);
    if (found) return found;
    const made = this.createElement('div');
    made.id = id;
    this.body.append(made);
    return made;
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
}
