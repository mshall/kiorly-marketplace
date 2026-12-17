import { Fragment } from "react";

/** Help article bodies are plain text: paragraphs separated by a blank line, numbered steps one per line. No raw HTML is ever rendered. */
export function HelpBody({ text, activeStep }: { text: string; activeStep?: number | null }) {
  const blocks = text.split(/\n{2,}/);
  return (
    <>
      {blocks.map((block, bi) => {
        const lines = block.split("\n").filter(Boolean);
        const numbered = lines.length > 0 && lines.every((l) => /^\d+\.\s/.test(l));
        if (numbered) {
          return (
            <ol key={bi} className="list-decimal space-y-1 ps-6">
              {lines.map((l, i) => (
                <li key={i} data-step={i + 1} aria-current={activeStep === i + 1 ? "step" : undefined} className={activeStep === i + 1 ? "rounded-md bg-accent px-2 py-1 font-medium ring-1 ring-pulse/40" : undefined}>{l.replace(/^\d+\.\s/, "")}</li>
              ))}
            </ol>
          );
        }
        return <p key={bi} className="leading-relaxed">{lines.map((l, i) => <Fragment key={i}>{i > 0 ? <br /> : null}{l}</Fragment>)}</p>;
      })}
    </>
  );
}
