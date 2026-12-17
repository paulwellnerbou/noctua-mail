/**
 * Has the browser save `file` under `fileName`, the way a click on a download
 * link does. In the desktop app the shell reports the saved file like any
 * other download.
 */
export function saveFile(file: Blob, fileName: string): void {
  saveFileFrom(URL.createObjectURL(file), fileName);
}

/** `saveFile` for a file that already has its object URL, which ends with this. */
export function saveFileFrom(url: string, fileName: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // After the click has been dealt with: a browser may start the download
  // only then.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
