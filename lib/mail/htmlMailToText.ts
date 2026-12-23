import { convert } from "html-to-text";

/** The readable text of an HTML mail, without images and link targets. */
export function htmlMailToText(html: string) {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "img", format: "skip" },
      { selector: "a", options: { ignoreHref: true } }
    ]
  }).trim();
}
