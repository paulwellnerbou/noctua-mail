type IcsContentLineParts = {
  name: string;
  /** Each `NAME=value` parameter as written, quotes included. */
  params: string[];
  value: string;
};

/**
 * Split a content line into its property name, parameters and value. A
 * parameter value in double quotes may hold ":" and ";" (RFC 5545 §3.2), so
 * neither ends anything while such a value is open.
 */
export function splitIcsContentLine(line: string): IcsContentLineParts | null {
  const head: string[] = [];
  let partStart = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    // Only a quote that opens a value starts a quoted one, and only if the
    // next quote ends that value. Any other quote is text, as in the
    // malformed `CN=5" Screen` or a `"` left open before a quoted word in
    // the property value.
    if (character === '"' && (line[index - 1] === "=" || line[index - 1] === ",")) {
      const closing = line.indexOf('"', index + 1);
      if (closing !== -1 && /[,;:]/.test(line[closing + 1] ?? "")) index = closing;
      continue;
    }
    if (character === ";") {
      head.push(line.slice(partStart, index));
      partStart = index + 1;
      continue;
    }
    if (character === ":") {
      const [name, ...params] = [...head, line.slice(partStart, index)];
      return { name, params, value: line.slice(index + 1) };
    }
  }
  return null;
}
