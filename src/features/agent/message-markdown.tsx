import { GFM, parser } from "@lezer/markdown";
import { Fragment, useMemo, type ReactNode } from "react";
import { ReferenceChip } from "./reference-chip";
import type { ReferenceView } from "./work-reference";

const markdown = parser.configure(GFM);
type MarkdownNode = ReturnType<typeof markdown.parse>["topNode"];
const markers = new Set(["HeaderMark", "EmphasisMark", "QuoteMark", "ListMark", "CodeMark"]);

function children(node: MarkdownNode): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) nodes.push(child);
  return nodes;
}

export function MessageMarkdown({
  content,
  references,
}: {
  content: string;
  references?: ReferenceView;
}) {
  const tree = useMemo(() => markdown.parse(content), [content]);
  const source = (node: MarkdownNode) => content.slice(node.from, node.to);

  function renderText(text: string, offset: number): ReactNode[] {
    return text.split(/([\s，。；：？！、‘’“”《》【】「」（）()]+)/u).map((part, index) => {
      const reference = /[./\\]/u.test(part) ? references?.lookup(part) : null;
      return reference && references ? (
        <ReferenceChip
          key={`${offset}-${index}`}
          reference={reference}
          onOpen={references.onOpen}
        />
      ) : (
        part
      );
    });
  }

  function inlineContent(node: MarkdownNode, from = node.from, to = node.to): ReactNode[] {
    const output: ReactNode[] = [];
    let position = from;
    for (const child of children(node)) {
      if (child.from < from || child.to > to) continue;
      if (position < child.from)
        output.push(...renderText(content.slice(position, child.from), position));
      if (!markers.has(child.name)) {
        output.push(<Fragment key={`${child.from}:${child.name}`}>{inline(child)}</Fragment>);
      }
      position = child.to;
    }
    if (position < to) output.push(...renderText(content.slice(position, to), position));
    return output;
  }

  function inline(node: MarkdownNode): ReactNode {
    switch (node.name) {
      case "StrongEmphasis":
        return <strong className="font-semibold">{inlineContent(node)}</strong>;
      case "Emphasis":
        return <em>{inlineContent(node)}</em>;
      case "Strikethrough": {
        const marks = node.getChildren("StrikethroughMark");
        return <s>{inlineContent(node, marks[0]?.to, marks.at(-1)?.from)}</s>;
      }
      case "InlineCode": {
        const value = content
          .slice(node.firstChild?.to ?? node.from, node.lastChild?.from ?? node.to)
          .replace(/\r?\n/g, " ");
        const reference = references?.lookup(value, true);
        return reference && references ? (
          <ReferenceChip reference={reference} onOpen={references.onOpen} />
        ) : (
          <code className="rounded-sm bg-bg-muted px-1 font-mono text-[0.88em] wrap-anywhere">
            {value}
          </code>
        );
      }
      case "Link":
      case "Image": {
        const [opening, closing] = node.getChildren("LinkMark");
        const url = node.getChild("URL");
        const reference = url && references?.lookup(source(url).replace(/^<|>$/g, ""), true);
        if (reference && references) return <ReferenceChip reference={reference} onOpen={references.onOpen} />;
        return (
          <span title={url ? source(url) : undefined}>
            {inlineContent(node, opening?.to, closing?.from)}
          </span>
        );
      }
      case "Escape":
        return source(node).slice(1);
      case "HardBreak":
        return <br />;
      case "HTMLTag":
        return null;
      default:
        return source(node);
    }
  }

  function blocks(node: MarkdownNode) {
    return children(node).map((child) => (
      <Fragment key={`${child.from}:${child.name}`}>{block(child)}</Fragment>
    ));
  }

  function block(node: MarkdownNode): ReactNode {
    if (/^(ATX|Setext)Heading\d$/.test(node.name)) {
      const Heading = node.name.endsWith("1") ? "h4" : "h5";
      const marks = node.getChildren("HeaderMark");
      const opening = marks[0];
      const closing = marks.at(-1);
      const from = opening?.from === node.from ? opening.to : node.from;
      const to = closing && closing.from >= from ? closing.from : node.to;
      const label = content.slice(from, to);
      return (
        <Heading className="font-serif text-[1.1em] leading-snug font-semibold text-ink">
          {inlineContent(node, to - label.trimStart().length, from + label.trimEnd().length)}
        </Heading>
      );
    }
    switch (node.name) {
      case "Paragraph":
        return <p>{inlineContent(node)}</p>;
      case "Blockquote":
        return (
          <blockquote className="space-y-1 border-l-2 border-accent/40 pl-3 text-ink-soft">
            {blocks(node)}
          </blockquote>
        );
      case "OrderedList": {
        const firstMark = node.firstChild?.getChild("ListMark");
        return (
          <ol
            start={firstMark ? Number.parseInt(source(firstMark), 10) : undefined}
            className="list-outside list-decimal space-y-1.5 pl-6 marker:text-ink-soft"
          >
            {blocks(node)}
          </ol>
        );
      }
      case "BulletList":
        return (
          <ul className="list-outside list-disc space-y-1.5 pl-5 marker:text-ink-soft">
            {blocks(node)}
          </ul>
        );
      case "ListItem":
        return <li className="space-y-1 pl-0.5">{blocks(node)}</li>;
      case "Task": {
        const task = node.getChild("TaskMarker");
        return (
          <p>
            {task && (
              <input
                type="checkbox"
                checked={/x/i.test(source(task))}
                disabled
                className="mr-1.5 accent-accent"
              />
            )}
            {inlineContent(node, task?.to)}
          </p>
        );
      }
      case "FencedCode":
      case "CodeBlock":
        return (
          <pre className="max-w-full overflow-x-auto rounded-md border border-line bg-bg-subtle p-3 font-mono text-[12px] leading-5">
            <code>{node.getChildren("CodeText").map(source).join("\n")}</code>
          </pre>
        );
      case "HorizontalRule":
        return <hr className="border-line" />;
      case "Table": {
        const header = node.getChild("TableHeader");
        return (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full border-collapse text-left text-[0.92em]">
              {header && <thead className="bg-bg-subtle">{block(header)}</thead>}
              <tbody>
                {node.getChildren("TableRow").map((row) => (
                  <Fragment key={row.from}>{block(row)}</Fragment>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "TableHeader":
      case "TableRow": {
        const Cell = node.name === "TableHeader" ? "th" : "td";
        return (
          <tr>
            {node.getChildren("TableCell").map((cell) => (
              <Cell key={cell.from} className="border-b border-line px-2 py-1.5 leading-5">
                {inlineContent(cell)}
              </Cell>
            ))}
          </tr>
        );
      }
      default:
        return null;
    }
  }

  return <div className="min-w-0 space-y-2.5 wrap-anywhere">{blocks(tree.topNode)}</div>;
}
