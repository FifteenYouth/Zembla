import { useEffect, useMemo, useRef, useState } from "react";
import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  prosePluginsCtx,
  remarkStringifyOptionsCtx,
  rootCtx,
} from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { trailing } from "@milkdown/kit/plugin/trailing";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { registerCursor,resumeOffset } from "../settings/position";
import { fonts,usePreferences } from "../settings/store";
import { Selection,Plugin, PluginKey, type EditorState } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import { getMarkdown } from "@milkdown/kit/utils";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import { zhCN } from "../../i18n/zh-CN";
import { FindBar } from "./FindBar";
import {
  finalizeSerializedMarkdown,
  reassembleTocBody,
  REMARK_STRINGIFY_OPTIONS,
  splitTocForEditMode,
  type EditableTocEntry,
  type SplitTocBody,
} from "./markdown";
import {
  registerEditorContentGetter,
  registerEditorLineRevealer,
  registerEditorSelectionGetter,
  useEditorStore,
} from "./store";
import { computeWikilinkRanges } from "./wikilink-decorations";

const t = zhCN.editor;
const wikilinkPluginKey = new PluginKey("zembla-wikilink-decorations");
const searchPluginKey = new PluginKey<SearchPluginState>("zembla-edit-search");
const imePluginKey = new PluginKey("zembla-ime-guard");

interface SearchMatch {
  from: number;
  to: number;
}

interface SearchQueryPayload {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
}

interface SearchPluginState extends SearchQueryPayload {
  matches: SearchMatch[];
  decorations: DecorationSet;
}

function findMatchesInDoc(doc: ProseNode, query: string, caseSensitive: boolean): SearchMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: SearchMatch[] = [];

  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return true;
    const haystack = caseSensitive ? node.text : node.text.toLowerCase();
    let idx = 0;
    while (idx <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, idx);
      if (found === -1) break;
      matches.push({ from: pos + found, to: pos + found + needle.length });
      idx = found + Math.max(1, needle.length);
    }
    return true;
  });

  return matches;
}

function buildSearchState(doc: ProseNode, payload: SearchQueryPayload): SearchPluginState {
  const matches = findMatchesInDoc(doc, payload.query, payload.caseSensitive);
  const clampedIndex =
    matches.length === 0 ? 0 : ((payload.activeIndex % matches.length) + matches.length) % matches.length;
  const decos = matches.map((m, idx) =>
    Decoration.inline(m.from, m.to, {
      class: idx === clampedIndex ? "zembla-search-match-active" : "zembla-search-match",
    }),
  );
  return {
    query: payload.query,
    caseSensitive: payload.caseSensitive,
    activeIndex: clampedIndex,
    matches,
    decorations: DecorationSet.create(doc, decos),
  };
}

function createSearchPlugin(onMatchesUpdated: (count: number, activeIndex: number) => void): Plugin {
  return new Plugin<SearchPluginState>({
    key: searchPluginKey,
    state: {
      init(_, state) {
        return buildSearchState(state.doc, { query: "", caseSensitive: false, activeIndex: 0 });
      },
      apply(tr, prev, _oldState, newState) {
        const meta = tr.getMeta(searchPluginKey) as SearchQueryPayload | undefined;
        if (meta) {
          const next = buildSearchState(newState.doc, meta);
          onMatchesUpdated(next.matches.length, next.activeIndex);
          return next;
        }
        if (tr.docChanged && prev.query.length > 0) {
          const next = buildSearchState(newState.doc, prev);
          onMatchesUpdated(next.matches.length, next.activeIndex);
          return next;
        }
        return prev;
      },
    },
    props: {
      decorations(state) {
        return searchPluginKey.getState(state)?.decorations;
      },
    },
  });
}

function buildWikilinkDecorations(state: EditorState): DecorationSet {
  const { doc, selection } = state;
  const decos: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "code_block") {
      return false;
    }
    if (!node.isText || !node.text) {
      return true;
    }
    if (node.marks.some((m) => m.type.name === "inlineCode" || m.type.name === "code")) {
      return true;
    }

    const ranges = computeWikilinkRanges(node.text);
    for (const r of ranges) {
      const absFrom = pos + r.from;
      const absTo = pos + r.to;
      const absLabelFrom = pos + r.labelFrom;
      const absLabelTo = pos + r.labelTo;
      // 光标或选区落在该链接内时柔和展开语法符号便于编辑；离开时隐藏括号与路径前缀，保持正文清爽。
      const isActive = selection.from <= absTo && selection.to >= absFrom;
      const syntaxClass = isActive ? "zembla-wikilink-syntax-active" : "zembla-wikilink-syntax";

      if (absLabelFrom > absFrom) {
        decos.push(Decoration.inline(absFrom, absLabelFrom, { class: syntaxClass }));
      }
      decos.push(
        Decoration.inline(absLabelFrom, absLabelTo, {
          class: isActive ? "zembla-wikilink-label zembla-wikilink-label-active" : "zembla-wikilink-label",
          title: r.target,
        }),
      );
      if (absTo > absLabelTo) {
        decos.push(Decoration.inline(absLabelTo, absTo, { class: syntaxClass }));
      }
    }
    return true;
  });

  return DecorationSet.create(doc, decos);
}

function createWikilinkPlugin(): Plugin {
  return new Plugin({
    key: wikilinkPluginKey,
    state: {
      init(_, state) {
        return buildWikilinkDecorations(state);
      },
      apply(tr, old, _oldState, newState) {
        return tr.docChanged || tr.selectionSet ? buildWikilinkDecorations(newState) : old;
      },
    },
    props: {
      decorations(state) {
        return wikilinkPluginKey.getState(state) as DecorationSet | undefined;
      },
    },
  });
}

function createImePlugin(setComposing: (composing: boolean) => void): Plugin {
  return new Plugin({
    key: imePluginKey,
    props: {
      handleDOMEvents: {
        compositionstart: () => {
          setComposing(true);
          return false;
        },
        compositionend: () => {
          setComposing(false);
          return false;
        },
      },
    },
  });
}

interface EditEditorProps {
  docKey: string;
  initialBody: string;
  readOnly: boolean;
  hasPropertiesHeader: boolean;
  paragraphIndent: boolean;
  transitionSnapshot: string | null;
}

/**
 * 编辑模式（Milkdown 7 @milkdown/kit + ProseMirror，不引入 Crepe）。
 */
export function EditEditor({
  docKey,
  initialBody,
  readOnly,
  hasPropertiesHeader,
  paragraphIndent,
  transitionSnapshot,
}: EditEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);

  const split = useMemo<SplitTocBody>(() => splitTocForEditMode(initialBody), [initialBody]);
  const originalBodyRef = useRef<string>(initialBody);
  const splitTocRef = useRef<SplitTocBody>(split);
  const bodyDirtyRef = useRef<boolean>(false);
  const tocDirtyRef = useRef<boolean>(false);
  const readyRef = useRef<boolean>(false);

  const [tocEntries, setTocEntries] = useState<EditableTocEntry[]>(() => split.entries);
  const tocEntriesRef = useRef<EditableTocEntry[]>(tocEntries);
  const [editorReady, setEditorReady] = useState(false);

  const [findQuery, setFindQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);

  const prefs=usePreferences(s=>s.prefs);
  const findBarOpen = useEditorStore((s) => s.findBarOpen);
  const findFocusSeq = useEditorStore((s) => s.findFocusSeq);
  const closeFindBar = useEditorStore((s) => s.closeFindBar);
  const openFindBar = useEditorStore((s) => s.openFindBar);
  const markDirtyFromEditor = useEditorStore((s) => s.markDirtyFromEditor);
  const setComposing = useEditorStore((s) => s.setComposing);
  const clearTransitionSnapshot = useEditorStore((s) => s.clearTransitionSnapshot);

  useEffect(() => {
    tocEntriesRef.current = tocEntries;
  }, [tocEntries]);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    let cancelled = false;
    readyRef.current = false;
    bodyDirtyRef.current = false;
    tocDirtyRef.current = false;
    originalBodyRef.current = initialBody;
    splitTocRef.current = split;
    setTocEntries(split.entries);
    tocEntriesRef.current = split.entries;
    setEditorReady(false);

    registerEditorContentGetter(() => originalBodyRef.current);

    const editableRef = { current: !readOnly };
    const createEditor = async () => {
      const editor = await Editor.make()
        .config((ctx) => {
          ctx.set(rootCtx, container);
          ctx.set(defaultValueCtx, split.beforeToc);
          ctx.set(remarkStringifyOptionsCtx, REMARK_STRINGIFY_OPTIONS);
          ctx.update(editorViewOptionsCtx, (prev) => ({
            ...prev,
            editable: () => editableRef.current,
          }));
          ctx.update(prosePluginsCtx, (prev) => [
            ...prev,
            createImePlugin(setComposing),
            new Plugin({
              props: {
                decorations(state) {
                  const { $head } = state.selection;
                  if (!$head.depth || !$head.parent.isTextblock) return null;
                  return DecorationSet.create(state.doc, [
                    Decoration.node($head.before(), $head.after(), { "data-active-paragraph": "" }),
                  ]);
                },
              },
              view: () => ({
                update(view, previous) {
                  if (!readyRef.current) return;
                  if (
                    !view.composing &&
                    !view.state.selection.eq(previous.selection) &&
                    usePreferences.getState().prefs.typewriter &&
                    view.hasFocus()
                  ) {
                    requestAnimationFrame(() => {
                      const scroll = container.closest('[data-testid="edit-editor-milkdown"]');
                      if (!scroll || view.isDestroyed || !view.hasFocus() || view.composing) return;
                      const caret = view.coordsAtPos(view.state.selection.head);
                      scroll.scrollTop +=
                        (caret.top + caret.bottom - scroll.clientHeight) / 2 -
                        scroll.getBoundingClientRect().top;
                    });
                  }
                  if (view.state.doc.eq(previous.doc)) return;
                  bodyDirtyRef.current = true;
                  markDirtyFromEditor();
                },
              }),
            }),
            createWikilinkPlugin(),
            createSearchPlugin((count, idx) => {
              setMatchCount(count);
              setActiveMatchIndex(idx);
            }),
          ]);
        })
        .use(commonmark)
        .use(gfm)
        .use(history)
        .use(clipboard)
        .use(trailing)
        .create();

      if (cancelled) {
        await editor.destroy();
        return;
      }

      editorRef.current = editor;
      readyRef.current = true;
      setEditorReady(true);
      clearTransitionSnapshot();

      registerEditorContentGetter(() => {
        if (!bodyDirtyRef.current && !tocDirtyRef.current) {
          return originalBodyRef.current;
        }
        const currentSplit = splitTocRef.current;
        let nextBefore = currentSplit.beforeToc;
        if (bodyDirtyRef.current && editorRef.current) {
          const raw = editorRef.current.action(getMarkdown());
          nextBefore = finalizeSerializedMarkdown(raw, currentSplit.beforeToc);
        }
        return reassembleTocBody(
          currentSplit,
          nextBefore,
          tocEntriesRef.current,
          tocDirtyRef.current,
        );
      });
      registerEditorSelectionGetter(() => {
        const instance = editorRef.current;
        if (!instance) return null;
        return instance.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { doc, selection } = view.state;
          const { from, to, $head } = selection;
          const selected = from === to ? null : doc.textBetween(from, to, "\n");
          const parentText = $head.parent.textContent.trim();
          const ctxFrom = Math.max(0, from - 240);
          const ctxTo = Math.min(doc.content.size, to + 240);
          const around = doc.textBetween(ctxFrom, ctxTo, "\n").trim();
          return {
            selection_text: selected || null,
            selection_start_line: null,
            selection_end_line: null,
            surrounding_context: parentText || around || null,
          };
        });
      });

      const revealLineInEdit = (line: number) => {
        const host = hostRef.current;
        if (!host) return;
        const fm = useEditorStore.getState().frontmatter;
        const fmLines = fm?.rawPrefix ? (fm.rawPrefix.match(/\n/g)?.length ?? 0) : 0;
        const bodyLines = splitTocRef.current.beforeToc.split("\n");
        const bodyTargetLine = Math.max(1, Math.min(bodyLines.length, Math.floor(line) - fmLines));
        const blocks = Array.from(
          host.querySelectorAll<HTMLElement>("p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, hr"),
        );
        if (blocks.length === 0) return;
        const ratio = bodyLines.length <= 1 ? 0 : (bodyTargetLine - 1) / (bodyLines.length - 1);
        const targetIndex = Math.min(blocks.length - 1, Math.max(0, Math.round(ratio * (blocks.length - 1))));
        const targetEl = blocks[targetIndex];
        if (targetEl && typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      };

      editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        registerCursor(() => view.state.selection.head);
        const offset = resumeOffset(false);
        if (offset !== null) {
          const target = Selection.near(
            view.state.doc.resolve(Math.min(view.state.doc.content.size, offset)),
          );
          view.dispatch(view.state.tr.setSelection(target).scrollIntoView());
        }
      });
      registerEditorLineRevealer(revealLineInEdit);
      const pendingLine = useEditorStore.getState().consumePendingRevealLine();
      if (pendingLine !== null) {
        revealLineInEdit(pendingLine);
      }
    };

    void createEditor();

    return () => {
      cancelled = true;
      readyRef.current = false;
      registerEditorContentGetter(null);
      registerCursor(null);
      registerEditorLineRevealer(null);
      registerEditorSelectionGetter(null);
      const instance = editorRef.current;
      editorRef.current = null;
      if (instance) {
        void instance.destroy();
      }
    };
    // docKey 变化表示切换文件或显式重载，重建独立 Milkdown 实例与撤销栈。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey, readOnly]);

  // 同步查找条件到 ProseMirror 装饰并平滑滚动到当前高亮项。
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !editorReady) return;
    const effectiveQuery = findBarOpen ? findQuery : "";
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const tr = view.state.tr.setMeta(searchPluginKey, {
        query: effectiveQuery,
        caseSensitive,
        activeIndex: activeMatchIndex,
      } satisfies SearchQueryPayload);
      view.dispatch(tr);

      const searchState = searchPluginKey.getState(view.state);
      const active = searchState?.matches[searchState.activeIndex];
      if (active && effectiveQuery.length > 0) {
        try {
          const domInfo = view.domAtPos(active.from);
          const el =
            domInfo.node instanceof HTMLElement
              ? domInfo.node
              : domInfo.node.parentElement;
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "center", behavior: "smooth" });
          }
        } catch {
          // jsdom 或布局未就绪时静默忽略滚动。
        }
      }
    });
  }, [editorReady, findBarOpen, findQuery, caseSensitive, activeMatchIndex]);

  function handleTocOverviewChange(index: number, nextValue: string) {
    if (readOnly) return;
    tocDirtyRef.current = true;
    setTocEntries((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, overview: nextValue } : item)),
    );
    markDirtyFromEditor();
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {findBarOpen && (
        <FindBar
          query={findQuery}
          caseSensitive={caseSensitive}
          activeIndex={activeMatchIndex}
          totalMatches={matchCount}
          focusSeq={findFocusSeq}
          onQueryChange={(next) => {
            setFindQuery(next);
            setActiveMatchIndex(0);
          }}
          onToggleCaseSensitive={() => {
            setCaseSensitive((prev) => !prev);
            setActiveMatchIndex(0);
          }}
          onNext={() => {
            if (matchCount > 0) {
              setActiveMatchIndex((prev) => (prev + 1) % matchCount);
            }
          }}
          onPrev={() => {
            if (matchCount > 0) {
              setActiveMatchIndex((prev) => (prev - 1 + matchCount) % matchCount);
            }
          }}
          onSwitchToReplace={() => openFindBar(true)}
          onClose={closeFindBar}
        />
      )}

      <div
        data-testid="edit-editor-milkdown"
        className="min-h-0 flex-1 overflow-y-auto px-4 pb-20 @min-[440px]/document:px-8"
        data-focus-paragraph={prefs.focus}
        style={
          {
            paddingTop: prefs.typewriter ? "38vh" : hasPropertiesHeader ? "15px" : "18px",
            paddingBottom: prefs.typewriter ? "48vh" : undefined,
            "--editor-font": fonts[prefs.font],
            "--editor-font-size": prefs.font_size + "px",
            "--editor-line-height": prefs.line_height / 100,
            "--editor-gap": prefs.paragraph_gap / 10 + "em",
          } as React.CSSProperties
        }
      >
        <div className="relative mx-auto" style={{ maxWidth: (prefs.width / 68) * 650 + "px" }}>
          {!editorReady && transitionSnapshot !== null && (
            <pre
              aria-hidden="true"
              className="pointer-events-none m-0 font-[family-name:var(--font-body-serif)] text-[17px] leading-[1.9] whitespace-pre-wrap text-ink/80"
            >
              {transitionSnapshot}
            </pre>
          )}

          <div
            ref={hostRef}
            className={`zembla-prose ${paragraphIndent ? "zembla-indent" : ""} ${
              editorReady ? "opacity-100" : "h-0 overflow-hidden opacity-0"
            }`}
          />

          {split.hasToc && (
            <section
              aria-label={t.tocProtectedHeading}
              data-testid="outline-toc-protected"
              className="mt-8 rounded-[8px] border border-line/90 bg-panel/65 px-5 py-4"
            >
              <div className="flex items-baseline justify-between gap-2 border-b border-line/70 pb-2">
                <h3 className="font-[family-name:var(--font-serif)] text-[13.5px] font-semibold text-ink">
                  {t.tocProtectedHeading}
                </h3>
                <span className="text-[11px] text-ink-faint">{t.tocProtectedHint}</span>
              </div>

              {tocEntries.length === 0 ? (
                <p className="mt-3 text-[12.5px] text-ink-faint">{t.tocEmpty}</p>
              ) : (
                <ul className="m-0 mt-3 list-none space-y-4 p-0">
                  {tocEntries.map((entry, idx) => (
                    <li key={`${idx}-${entry.rawTitle}`} className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="font-[family-name:var(--font-serif)] text-[14.5px] font-semibold text-ink">
                          {entry.title}
                        </span>
                        {entry.unmatched && (
                          <span className="rounded-[4px] bg-accent-soft px-1.5 py-[1px] text-[10.5px] text-accent">
                            {t.tocUnmatchedBadge}
                          </span>
                        )}
                      </div>
                      <textarea
                        aria-label={entry.title}
                        value={entry.overview}
                        readOnly={readOnly}
                        rows={Math.max(2, entry.overview.split("\n").length)}
                        placeholder={t.tocOverviewPlaceholder}
                        onCompositionStart={() => setComposing(true)}
                        onCompositionEnd={() => setComposing(false)}
                        onChange={(e) => handleTocOverviewChange(idx, e.target.value)}
                        className="selectable w-full resize-y rounded-[6px] border border-line/80 bg-bg px-3 py-2 font-[family-name:var(--font-body-serif)] text-[14.5px] leading-[1.75] text-ink placeholder:text-ink-faint focus:border-accent"
                      />
                    </li>
                  ))}
                </ul>
              )}

              {split.afterToc.trim().length > 0 && (
                <div className="mt-4 border-t border-line/70 pt-3">
                  <pre className="selectable m-0 font-[family-name:var(--font-body-serif)] text-[14px] leading-[1.75] whitespace-pre-wrap text-ink-soft">
                    {split.afterToc.trim()}
                  </pre>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
