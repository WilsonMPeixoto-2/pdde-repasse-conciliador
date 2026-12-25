// Read-only HTML selection for the existing official-source adapters.
// The underlying HTML5 tree is the same parse5/htmlparser2-adapter model
// previously used by Cheerio. Selectors and traversal use public maintained
// css-select/domutils APIs instead of Cheerio's incompatible internal stack.
import { is as matches, selectAll } from 'css-select';
import { isTag, type AnyNode, type Element } from 'domhandler';
import {
  getAttributeValue,
  getChildren,
  getParent,
  nextElementSibling,
  textContent,
  uniqueSort,
} from 'domutils';
import { parse } from 'parse5';
import { adapter as treeAdapter } from 'parse5-htmlparser2-tree-adapter';

function query(selector: string, node: AnyNode): Element[] {
  return selectAll<AnyNode, Element>(selector, node);
}

function match(node: AnyNode, selector: string): node is Element {
  return isTag(node) && matches<AnyNode, Element>(node, selector);
}

export class HtmlSelection {
  constructor(private readonly nodes: AnyNode[]) {}

  get length(): number {
    return this.nodes.length;
  }

  toArray(): AnyNode[] {
    return [...this.nodes];
  }

  first(): HtmlSelection {
    return this.slice(0, 1);
  }

  slice(start?: number, end?: number): HtmlSelection {
    return new HtmlSelection(this.nodes.slice(start, end));
  }

  find(selector: string): HtmlSelection {
    return new HtmlSelection(uniqueSort(this.nodes.flatMap((node) => query(selector, node))));
  }

  children(selector: string): HtmlSelection {
    return new HtmlSelection(uniqueSort(this.nodes.flatMap((node) => (
      getChildren(node).filter((child) => match(child, selector))
    ))));
  }

  parent(): HtmlSelection {
    return new HtmlSelection(uniqueSort(this.nodes.flatMap((node) => {
      const parent = getParent(node);
      return parent && isTag(parent) ? [parent] : [];
    })));
  }

  closest(selector: string): HtmlSelection {
    const nearest: Element[] = [];
    for (const node of this.nodes) {
      let current: AnyNode | null = node;
      while (current) {
        if (match(current, selector)) {
          nearest.push(current);
          break;
        }
        current = getParent(current);
      }
    }
    return new HtmlSelection(uniqueSort(nearest));
  }

  next(selector: string): HtmlSelection {
    return new HtmlSelection(uniqueSort(this.nodes.flatMap((node) => {
      const next = nextElementSibling(node);
      return next && match(next, selector) ? [next] : [];
    })));
  }

  attr(name: string): string | undefined {
    const node = this.nodes[0];
    return node && isTag(node) ? getAttributeValue(node, name) : undefined;
  }

  text(): string {
    return textContent(this.nodes);
  }

  is(selector: string): boolean {
    return this.nodes.some((node) => match(node, selector));
  }

  each(callback: (index: number, node: AnyNode) => unknown): HtmlSelection {
    for (const [index, node] of this.nodes.entries()) {
      if (callback(index, node) === false) break;
    }
    return this;
  }

  map<T>(callback: (index: number, node: AnyNode) => T): { get(): T[] } {
    const mapped = this.nodes.map((node, index) => callback(index, node));
    return { get: () => [...mapped] };
  }
}

type HtmlInput = string | AnyNode | HtmlSelection | undefined | null;

export interface HtmlQuery {
  (input: HtmlInput): HtmlSelection;
  root(): HtmlSelection;
  text(): string;
}

/** Parses untrusted HTML as inert data; performs no script execution or I/O. */
export function loadHtml(html: string): HtmlQuery {
  const root = parse(html, { treeAdapter });
  const select = (input: HtmlInput): HtmlSelection => {
    if (input instanceof HtmlSelection) return input;
    if (typeof input === 'string') return new HtmlSelection(query(input, root));
    return new HtmlSelection(input == null ? [] : [input]);
  };
  return Object.assign(select, {
    root: () => new HtmlSelection([root]),
    text: () => textContent(root),
  });
}
