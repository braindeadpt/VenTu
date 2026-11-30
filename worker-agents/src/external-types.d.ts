declare module '@mixmark-io/domino' {
  /** Domino implements a browser-like DOM, but workerd has no DOM type barrel. */
  export function createDocument(html?: string, force?: boolean): unknown;
}

declare module 'turndown/lib/turndown.browser.es.js' {
  export interface TurndownOptions {
    headingStyle?: 'setext' | 'atx';
    hr?: string;
    br?: string;
    bulletListMarker?: '-' | '+' | '*';
    codeBlockStyle?: 'indented' | 'fenced';
    emDelimiter?: '_' | '*';
    fence?: '```' | '~~~';
    strongDelimiter?: '__' | '**';
    linkStyle?: 'inlined' | 'referenced';
    linkReferenceStyle?: 'full' | 'collapsed' | 'shortcut';
    preformattedCode?: boolean;
  }

  export default class TurndownService {
    constructor(options?: TurndownOptions);
    use(plugin: ((service: TurndownService) => void) | Array<(service: TurndownService) => void>): this;
    turndown(html: unknown): string;
  }
}

declare module '*.html?raw' {
  const content: string;
  export default content;
}

declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown/lib/turndown.browser.es.js';
  export function gfm(turndownService: TurndownService): void;
  export function highlightedCodeBlock(turndownService: TurndownService): void;
  export function strikethrough(turndownService: TurndownService): void;
  export function tables(turndownService: TurndownService): void;
  export function taskListItems(turndownService: TurndownService): void;
}
