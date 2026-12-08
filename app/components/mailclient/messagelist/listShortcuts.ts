// A key pressed there is typed into the field, or is for the dialog or menu
// that holds the focus.
const TAKES_ITS_OWN_KEYS = [
  "input",
  "textarea",
  "select",
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]'
].join(", ");

/**
 * Whether a key pressed with `target` in focus is for the mail list. It is
 * not while the composer covers the mails, or is handed over and has lost
 * the focus to the page: those keys are meant for the composer.
 */
export function keyIsForMailList(params: {
  target: EventTarget | null;
  composerCoversMails: boolean;
  composerHandingOver: boolean;
}) {
  if (params.composerCoversMails || params.composerHandingOver) return false;
  const { target } = params;
  if (!(target instanceof HTMLElement)) return true;
  return !target.isContentEditable && !target.closest(TAKES_ITS_OWN_KEYS);
}
