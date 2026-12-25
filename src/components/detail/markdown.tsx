// Note and research bodies are markdown written by people, imports or AI:
// rendered with react-markdown and sanitized with rehype-sanitize (GitHub's
// schema: no raw HTML, no scripts, safe link protocols only).
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";

export function Markdown({ children }: { children: string }) {
  return (
    <div className="space-y-2 text-meta leading-relaxed text-body [&_a]:text-leaf [&_a]:underline [&_code]:font-mono [&_li]:ml-4 [&_ol]:list-decimal [&_strong]:font-semibold [&_strong]:text-forest [&_ul]:list-disc">
      <ReactMarkdown rehypePlugins={[rehypeSanitize]} components={{ a: ({ href, children: c }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow">{c}</a> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
