import { ScrollArea } from "@spine/ui";
import { ComponentPreview } from "@/components/component-preview";
import { CodeBlock } from "@/components/code-block";
import { ApiTable, DocLead, DocSection, DocTitle, FeatureList } from "@/components/doc-page";

export default function ScrollAreaPage() {
  return (
    <div>
      <DocTitle>ScrollArea</DocTitle>
      <DocLead>
        A panel that scrolls inside itself, with the app&apos;s slim scrollbar drawn over its content
        instead of beside it (a Kanban column&apos;s cards). Any other scrolling box gets the same
        scrollbar without a component.
      </DocLead>

      <ComponentPreview>
        <ScrollArea className="h-40 w-64 rounded-md border border-border p-3">
          <div className="space-y-2 text-[13px] text-on-surface">
            {Array.from({ length: 20 }, (_, i) => (
              <p key={i}>Line item {i + 1}</p>
            ))}
          </div>
        </ScrollArea>
      </ComponentPreview>

      <DocSection id="features" title="Features">
        <FeatureList items={["The same scrollbar in every browser: a 6px rounded thumb that darkens under the pointer, in light and dark.", "It shows whenever there's more to scroll, and not otherwise.", "Put padding on the content, not on ScrollArea: it clips at its edge, so a control flush against it loses its focus ring."]} />
      </DocSection>

      <DocSection id="anatomy" title="Anatomy">
        <CodeBlock code={`import { ScrollArea } from "@spine/ui";

export default () => <ScrollArea className="h-48">…tall content…</ScrollArea>;`} />
      </DocSection>

      <DocSection id="api-reference" title="API Reference">
        <ApiTable rows={[{ prop: "…", type: "standard <div> attributes on the root" }]} />
      </DocSection>

      <DocSection id="examples" title="Examples">
        <DocLead>Default</DocLead>
        <ComponentPreview code={`<ScrollArea className="h-40 w-64 rounded-md border border-border p-3">…tall content…</ScrollArea>`}>
          <ScrollArea className="h-40 w-64 rounded-md border border-border p-3">
            <div className="space-y-2 text-[13px] text-on-surface">
              {Array.from({ length: 20 }, (_, i) => (
                <p key={i}>Line item {i + 1}</p>
              ))}
            </div>
          </ScrollArea>
        </ComponentPreview>
      </DocSection>

      <DocSection id="accessibility" title="Accessibility">
        <DocLead>Preserves native scroll and keyboard behavior — arrow keys, Page Up/Down, and Home/End all work as expected within the viewport.</DocLead>
      </DocSection>
    </div>
  );
}
