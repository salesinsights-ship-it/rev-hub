import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
// swc keeps Nest's decorator metadata, which esbuild drops.
export default defineConfig({ plugins: [swc.vite()], test: { testTimeout: 30000, hookTimeout: 60000 } });
