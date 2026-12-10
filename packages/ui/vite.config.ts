import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// The React Router plugin injects a runtime preamble that a component test has no framework to
// provide, so tests build with plain esbuild JSX instead.
const isTest = !!process.env.VITEST;

export default defineConfig({
  plugins: isTest ? [tailwindcss()] : [tailwindcss(), reactRouter()],
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    // Component tests render for real: a render-time ReferenceError has nothing else catching it.
    environment: "jsdom",
    // Node's own localStorage global is undefined without a storage file, and it shadows jsdom's.
    execArgv: ["--no-webstorage"],
    // A user-event test renders and types for real; on a loaded machine that passes 5 s.
    testTimeout: 20_000,
  },
  build: {
    chunkSizeWarningLimit: 1000,
    emptyOutDir: true,
  },
});
