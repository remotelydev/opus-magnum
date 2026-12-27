// Lint rules for mistakes this repository has already made. Each is tested in eslint-rules.test.ts.

/** What a submit button on a sign-in style form may wait for: a request in flight, or data it loads first. */
const BUSY = /^(busy|sending|saving|qr)$/;
const AUTOFILLED = /^(username|current-password|new-password|one-time-code)$/;

function identifiers(node, found = []) {
  if (!node || typeof node.type !== "string") return found;
  if (node.type === "Identifier") found.push(node);
  if (node.type === "MemberExpression") return identifiers(node.object, found);
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    for (const child of [value].flat()) if (child && typeof child.type === "string") identifiers(child, found);
  }
  return found;
}

const literal = (attribute) => (attribute?.value?.type === "Literal" ? String(attribute.value.value) : null);
const attributes = (element) => new Map(element.attributes.filter((a) => a.type === "JSXAttribute").map((a) => [a.name.name, a]));

/**
 * Browsers and password managers fill fields without telling React, so a button disabled because "the field is
 * empty" stays dead with the text on screen (b77e6e5, 1bb7b87). Read the form on submit and check there.
 */
const submitNotDisabledByFields = {
  meta: {
    type: "problem",
    messages: {
      field: "Filled by the browser without an event, `{{name}}` can be stale and the button stays dead. Read the form on submit; disable only while busy.",
    },
    schema: [],
  },
  create(context) {
    let autofilled = false;
    const submits = [];
    return {
      JSXOpeningElement(element) {
        const attrs = attributes(element);
        const type = attrs.get("type");
        const passwordType = type?.value && context.sourceCode.getText(type.value).includes("password");
        if (passwordType || AUTOFILLED.test(literal(attrs.get("autoComplete")) ?? "")) autofilled = true;
        const disabled = attrs.get("disabled");
        if (literal(type) === "submit" && disabled?.value?.type === "JSXExpressionContainer") submits.push(disabled.value.expression);
      },
      "Program:exit"() {
        if (!autofilled) return;
        for (const expression of submits) {
          const stale = identifiers(expression).find((id) => !BUSY.test(id.name));
          if (stale) context.report({ node: stale, messageId: "field", data: { name: stale.name } });
        }
      },
    };
  },
};

export default { rules: { "submit-not-disabled-by-fields": submitNotDisabledByFields } };
