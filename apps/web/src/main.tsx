// CRITICAL Guardrail (SPEC §4.1):
// Load globalThis.Buffer polyfill FIRST before ANY ESM import touches @anchor-lang/core or @solana/web3.js.
import "./polyfills";
import "./index.css";

async function bootstrap() {
  const [{ StrictMode }, { createRoot }, { default: App }] = await Promise.all([
    import("react"),
    import("react-dom/client"),
    import("./App"),
  ]);

  const mountEl = document.getElementById("root");
  if (!mountEl) {
    throw new Error("GaussPerp mount error: #root element not found");
  }

  createRoot(mountEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
