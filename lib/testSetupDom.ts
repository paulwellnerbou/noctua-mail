// Preloaded only for the DOM test run (`bun run test:dom`), never for the
// default suite. Registering happy-dom defines `window`/`document` globally,
// and server-side modules branch on `typeof window` at import time — pulling
// this into the main run flips those branches and breaks route tests. Hence
// the separate run and the `*.dom.test.tsx` ignore pattern in bunfig.toml.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as webStreams from "node:stream/web";
import "./testSetupEnv";

// A frame without `src` loads about:blank, as in a browser. Left off, every
// mounted message frame logs an error that hides real ones.
GlobalRegistrator.register({ settings: { enableIframePageLoading: true } });

// happy-dom puts Node's stream classes under these names, which `pipeThrough` rejects.
Object.assign(globalThis, {
  TransformStream: webStreams.TransformStream,
  WritableStream: webStreams.WritableStream
});

// React 19 requires this flag before `act` will drive updates.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
