import { useCallback, useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder as cmPlaceholder } from "@codemirror/view";
import {registerCursor,resumeOffset} from "../settings/position";
import { zhCN } from "../../i18n/zh-CN";
import {
  frontmatterExtension,
  wikilinkExtension,
  zemblaSourceHighlight,
} from "./markdown-source";
import {
  registerEditorContentGetter,
  registerEditorLineRevealer,
  registerEditorSelectionGetter,
  registerSourceSearchOpener,
  useEditorStore,
} from "./store";

const t = zhCN.editor;

function restoreCursor(view: EditorView) {
  const offset = resumeOffset(true);
  if (offset === null) return;
  const anchor = Math.min(view.state.doc.length, offset);
  view.dispatch({
    selection: { anchor },
    effects: EditorView.scrollIntoView(anchor, { y: "center" }),
  });
}

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--color-bg)",
    color: "var(--color-ink)",
    fontSize: "15px",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    lineHeight: "1.85",
    padding: "40px 32px 64px",
  },
  ".cm-content": {
    maxWidth: "68ch",
    margin: "0 auto",
    padding: "0",
    caretColor: "var(--color-accent)",
  },
  ".cm-line": {
    padding: "0 2px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in srgb, var(--color-accent) 21%, transparent)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--color-accent)",
    borderLeftWidth: "2px",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-bg-subtle)",
    color: "var(--color-ink)",
    borderColor: "var(--color-line)",
  },
});

const compactTopTheme = EditorView.theme({
  ".cm-scroller": {
    paddingTop: "22px",
  },
});

interface SourceEditorProps {
  hasPropertiesHeader?: boolean;
}

export function SourceEditor({ hasPropertiesHeader = false }: SourceEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const readOnlyCompartment = useRef(new Compartment());
  const topPaddingCompartment = useRef(new Compartment());
  const lastLoadedSeqRef = useRef<number>(0);

  const initialContent = useEditorStore((s) => s.initialContent);
  const loadSeq = useEditorStore((s) => s.loadSeq);
  const fileReadOnly = useEditorStore((s) => s.fileReadOnly);
  const workReadOnly = useEditorStore((s) => s.workReadOnly);
  const markDirtyFromEditor = useEditorStore((s) => s.markDirtyFromEditor);
  const setComposing = useEditorStore((s) => s.setComposing);
  const clearTransitionSnapshot = useEditorStore((s) => s.clearTransitionSnapshot);
  const consumePendingSourceSearch = useEditorStore((s) => s.consumePendingSourceSearch);
  const consumePendingRevealLine = useEditorStore((s) => s.consumePendingRevealLine);

  const isReadOnly = fileReadOnly || workReadOnly || initialContent === null;

  const createState = useCallback(
    (doc: string, readOnly: boolean, compactTop: boolean) =>
      EditorState.create({
        doc,
        extensions: [
          history(),
          markdown({ extensions: [frontmatterExtension, wikilinkExtension] }),
          syntaxHighlighting(zemblaSourceHighlight),
          search({ top: true }),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          cmPlaceholder(t.placeholder),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          readOnlyCompartment.current.of(EditorState.readOnly.of(readOnly)),
          editorTheme,
          topPaddingCompartment.current.of(compactTop ? compactTopTheme : []),
          EditorView.domEventHandlers({
            compositionstart: () => {
              setComposing(true);
              return false;
            },
            compositionend: () => {
              setComposing(false);
              return false;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            markDirtyFromEditor();
          }),
        ],
      }),
    [markDirtyFromEditor, setComposing],
  );

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const view = new EditorView({
      state: createState(initialContent ?? "", isReadOnly, hasPropertiesHeader),
      parent: container,
    });
    viewRef.current = view;
    registerCursor(()=>view.state.selection.main.head);
    restoreCursor(view);
    lastLoadedSeqRef.current = loadSeq;
    const openSearch = (withReplace: boolean) => {
      openSearchPanel(view);
      if (withReplace) {
        requestAnimationFrame(() => {
          const replaceInput = view.dom.querySelector<HTMLInputElement>(
            '.cm-search input[name="replace"]',
          );
          replaceInput?.focus();
          replaceInput?.select();
        });
      }
    };

    registerEditorContentGetter(() => view.state.doc.toString());
    registerEditorSelectionGetter(() => {
      const { doc, selection } = view.state;
      const { from, to, head } = selection.main;
      const startLine = doc.lineAt(from).number;
      const endLine = doc.lineAt(to).number;
      const headLine = doc.lineAt(head).number;
      const ctxStart = Math.max(1, headLine - 3);
      const ctxEnd = Math.min(doc.lines, headLine + 3);
      const surrounding: string[] = [];
      for (let lineNo = ctxStart; lineNo <= ctxEnd; lineNo++) {
        surrounding.push(doc.line(lineNo).text);
      }
      return {
        selection_text: from === to ? null : doc.sliceString(from, to),
        selection_start_line: from === to ? null : startLine,
        selection_end_line: from === to ? null : endLine,
        surrounding_context: surrounding.join("\n") || null,
      };
    });
    const revealLineInView = (line: number) => {
      const clamped = Math.max(1, Math.min(view.state.doc.lines, Math.floor(line)));
      const pos = view.state.doc.line(clamped).from;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
      view.focus();
    };

    registerSourceSearchOpener(openSearch);
    registerEditorLineRevealer(revealLineInView);
    clearTransitionSnapshot();

    const pending = consumePendingSourceSearch();
    if (pending !== null) {
      openSearch(pending === "replace");
    }
    const pendingLine = consumePendingRevealLine();
    if (pendingLine !== null) {
      revealLineInView(pendingLine);
    }

    return () => {
      registerEditorContentGetter(null);
      registerEditorSelectionGetter(null);
      registerEditorLineRevealer(null);
      registerSourceSearchOpener(null);
      view.destroy();
      registerCursor(null);
      viewRef.current = null;
    };
    // 仅在组件挂载时创建 CodeMirror 实例，避免随每次击键重建。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || loadSeq === 0 || lastLoadedSeqRef.current === loadSeq) return;
    lastLoadedSeqRef.current = loadSeq;
    view.setState(createState(initialContent ?? "", isReadOnly, hasPropertiesHeader));
    restoreCursor(view);
    const pendingLine = consumePendingRevealLine();
    if (pendingLine !== null) {
      const clamped = Math.max(1, Math.min(view.state.doc.lines, Math.floor(pendingLine)));
      const pos = view.state.doc.line(clamped).from;
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSeq]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        readOnlyCompartment.current.reconfigure(EditorState.readOnly.of(isReadOnly)),
        topPaddingCompartment.current.reconfigure(hasPropertiesHeader ? compactTopTheme : []),
      ],
    });
  }, [isReadOnly, hasPropertiesHeader]);

  return (
    <div
      ref={hostRef}
      data-testid="source-editor-cm"
      className="min-h-0 flex-1 overflow-hidden"
    />
  );
}
