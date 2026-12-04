"use strict";

// The shell loads the mail app over this page once a connection opens. A page
// that is still here this long afterwards was not replaced, which means the
// server's page failed to load.
const LOAD_TIMEOUT_MS = 15000;

const { invoke } = window.__TAURI_INTERNALS__;

const progress = document.getElementById("progress");
const form = document.getElementById("connection-form");
const addressField = document.getElementById("address-field");
const address = document.getElementById("address");
const errorBox = document.getElementById("error");
const cancel = document.getElementById("cancel");

// The connection in use before this page opened, for "Cancel".
let saved = null;
let loadTimer = null;

function selectedMode() {
  return form.elements.mode.value;
}

function syncAddressField() {
  const forServer = selectedMode() === "server";
  addressField.hidden = !forServer;
  address.required = forServer;
}

function showForm(connection, error) {
  window.clearTimeout(loadTimer);
  progress.hidden = true;
  if (connection) {
    form.elements.mode.value = connection.mode;
    if (connection.mode === "server") address.value = connection.url;
  }
  syncAddressField();
  errorBox.textContent = error ?? "";
  errorBox.hidden = !error;
  form.hidden = false;
  if (selectedMode() === "server") address.focus();
}

function showProgress(connection) {
  form.hidden = true;
  progress.textContent =
    connection.mode === "server" ? `Opening ${connection.url}…` : "Starting Noctua Mail…";
  progress.hidden = false;
}

function expectMailApp(connection) {
  window.clearTimeout(loadTimer);
  loadTimer = window.setTimeout(() => {
    const error =
      connection.mode === "server"
        ? `${connection.url} did not open. Check the address and that the server is running.`
        : "The mail app did not load. Try again.";
    showForm(connection, error);
  }, LOAD_TIMEOUT_MS);
}

async function open(connection) {
  showProgress(connection);
  let opened;
  try {
    opened = await invoke("connect", { connection });
  } catch (error) {
    showForm(connection, String(error));
    return;
  }
  // The shell answers with the address it loads, which may be more than was
  // typed: "https://" is assumed when the scheme is left out.
  showProgress(opened);
  expectMailApp(opened);
}

form.addEventListener("change", syncAddressField);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const connection =
    selectedMode() === "server" ? { mode: "server", url: address.value.trim() } : { mode: "local" };
  void open(connection);
});

cancel.addEventListener("click", () => {
  if (saved) void open(saved);
});

async function start() {
  const settings = await invoke("connection_settings");
  saved = settings.connection;
  if (!saved) {
    showForm(null, settings.error);
    return;
  }
  // Opened from the menu to change the connection.
  if (window.location.hash === "#change") {
    cancel.hidden = false;
    showForm(saved, null);
    return;
  }
  await open(saved);
}

start().catch((error) => showForm(null, String(error)));

// The menu entry adds "#change" to this page's address when the page is
// already showing, which loads nothing.
window.addEventListener("hashchange", () => window.location.reload());
