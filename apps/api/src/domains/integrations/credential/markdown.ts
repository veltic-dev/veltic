/* Plain Markdown from provider rich text: Jira's Atlassian Document Format and Notion
   blocks. Only text survives; images, embeds and unknown nodes are dropped. */

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === "string" ? value : "");

function adfInline(node: Record<string, unknown>): string {
  if (node.type === "text") return str(node.text);
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return str(obj(node.attrs).text);
  if (node.type === "inlineCard") return str(obj(node.attrs).url);
  if (node.type === "emoji") return str(obj(node.attrs).text);
  return arr(node.content).map(obj).map(adfInline).join("");
}

function adfBlock(node: Record<string, unknown>, depth = 0): string {
  const content = arr(node.content).map(obj);
  const inline = () => content.map(adfInline).join("");
  switch (node.type) {
    case "paragraph":
      return inline();
    case "heading":
      return `${"#".repeat(Math.min(6, Number(obj(node.attrs).level) || 2))} ${inline()}`;
    case "bulletList":
    case "orderedList":
      return content
        .map((item, index) => {
          const prefix = node.type === "orderedList" ? `${index + 1}.` : "-";
          const text = arr(item.content)
            .map(obj)
            .map((child) => adfBlock(child, depth + 1))
            .join("\n");
          return `${"  ".repeat(depth)}${prefix} ${text.trim()}`;
        })
        .join("\n");
    case "codeBlock":
      return `\`\`\`\n${inline()}\n\`\`\``;
    case "blockquote":
      return content
        .map((child) => adfBlock(child, depth))
        .join("\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "rule":
      return "---";
    case "doc":
      return content.map((child) => adfBlock(child, depth)).join("\n\n");
    default:
      return content.length ? content.map((child) => adfBlock(child, depth)).join("\n") : adfInline(node);
  }
}

export const adfToMarkdown = (doc: unknown) => (typeof doc === "string" ? doc : doc ? adfBlock(obj(doc)).trim() : "");

const richText = (value: unknown) =>
  arr(value)
    .map(obj)
    .map((part) => str(part.plain_text))
    .join("");

export function notionTitle(row: Record<string, unknown>) {
  if (row.object === "database" || row.object === "data_source") return richText(row.title);
  for (const property of Object.values(obj(row.properties)).map(obj))
    if (property.type === "title") return richText(property.title);
  return "";
}

export function notionBlocksToMarkdown(blocks: Array<Record<string, unknown>>) {
  let number = 0;
  return blocks
    .map((block) => {
      const type = str(block.type);
      const body = obj(block[type]);
      const text = richText(body.rich_text);
      number = type === "numbered_list_item" ? number + 1 : 0;
      switch (type) {
        case "paragraph":
          return text;
        case "heading_1":
          return `# ${text}`;
        case "heading_2":
          return `## ${text}`;
        case "heading_3":
          return `### ${text}`;
        case "bulleted_list_item":
          return `- ${text}`;
        case "numbered_list_item":
          return `${number}. ${text}`;
        case "to_do":
          return `- [${body.checked ? "x" : " "}] ${text}`;
        case "quote":
        case "callout":
          return `> ${text}`;
        case "code":
          return `\`\`\`${str(body.language)}\n${text}\n\`\`\``;
        case "divider":
          return "---";
        case "toggle":
          return text;
        default:
          return "";
      }
    })
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .trim();
}
