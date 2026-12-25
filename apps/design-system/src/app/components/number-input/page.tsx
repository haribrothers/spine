"use client";

import { FormField, NumberInput } from "@spine/ui";
import { useState } from "react";
import { ComponentPreview } from "@/components/component-preview";
import { CodeBlock } from "@/components/code-block";
import { ApiTable, DocLead, DocSection, DocTitle, FeatureList } from "@/components/doc-page";

function QuantityDemo() {
  const [quantity, setQuantity] = useState(2.5);
  return (
    <FormField label="Quantity" className="w-40">
      {(field) => <NumberInput {...field} value={quantity} onValueChange={setQuantity} />}
    </FormField>
  );
}

function DaysDemo() {
  const [days, setDays] = useState(30);
  return (
    <FormField label="Due in (days)" helperText="Left empty, it's 30." className="w-40">
      {(field) => <NumberInput {...field} decimals={0} max={365} emptyValue={30} value={days} onValueChange={setDays} />}
    </FormField>
  );
}

export default function NumberInputPage() {
  return (
    <div>
      <DocTitle>NumberInput</DocTitle>
      <DocLead>
        A quantity, percentage or count that the form keeps as a number. For money use MoneyInput;
        for a number that may be left out, a plain Input holding text.
      </DocLead>

      <ComponentPreview>
        <QuantityDemo />
      </ComponentPreview>

      <DocSection id="features" title="Features">
        <FeatureList
          items={[
            "What's typed stays as typed on the way to the number — a native number field bound to a number turns 1.05 into 15.",
            "Can be emptied; emptyValue says what an empty field stands for, and it shows on leaving the field.",
            "Scrolling the page over it never changes the number.",
            "Refuses letters, a minus sign and more decimals than asked for; the cursor stays where it was.",
            "Up and Down add and take 1, between min and max. A number typed outside the range isn't changed: the form says what's wrong.",
          ]}
        />
      </DocSection>

      <DocSection id="anatomy" title="Anatomy">
        <CodeBlock
          code={`import { NumberInput } from "@spine/ui";

export default () => {
  const [quantity, setQuantity] = useState(2.5);
  return <NumberInput value={quantity} onValueChange={setQuantity} />;
};`}
        />
      </DocSection>

      <DocSection id="api-reference" title="API Reference">
        <ApiTable
          rows={[
            { prop: "value", type: "number" },
            { prop: "onValueChange", type: "(value: number) => void" },
            { prop: "decimals", type: "number", defaultValue: "4" },
            { prop: "emptyValue", type: "number", defaultValue: "0" },
            { prop: "min", type: "number", defaultValue: "0" },
            { prop: "max", type: "number" },
            { prop: "error", type: "boolean", defaultValue: "false" },
          ]}
        />
      </DocSection>

      <DocSection id="examples" title="Examples">
        <DocLead>Whole numbers, with a default when it&apos;s left empty</DocLead>
        <ComponentPreview code={`<NumberInput decimals={0} max={365} emptyValue={30} value={days} onValueChange={setDays} />`}>
          <DaysDemo />
        </ComponentPreview>
      </DocSection>

      <DocSection id="accessibility" title="Accessibility">
        <DocLead>
          Announced as a spin button with its value and range, and brings up a number keyboard on a
          phone. Pair with FormField for a proper label.
        </DocLead>
      </DocSection>
    </div>
  );
}
