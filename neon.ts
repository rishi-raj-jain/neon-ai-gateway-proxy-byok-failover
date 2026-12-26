import { defineConfig } from '@neon/config/v1';

// Optional secrets: a deploy without the value keeps the one already deployed.
const secret = (value: string | undefined) => ({
  value,
  required: false as const,
  onUndefined: 'skip' as const,
});

export default defineConfig({
  aiGateway: true,
  functions: {
    proxy: {
      name: 'AI Gateway proxy',
      source: './src/index.ts',
      env: {
        OPENAI_API_KEY: secret(process.env.OPENAI_API_KEY),
        ANTHROPIC_API_KEY: secret(process.env.ANTHROPIC_API_KEY),
        GEMINI_API_KEY: secret(process.env.GEMINI_API_KEY),
        ANTHROPIC_API_KEY_RESEARCH: secret(process.env.ANTHROPIC_API_KEY_RESEARCH),
        BYOK_FAULTS: { value: process.env.BYOK_FAULTS, required: false, type: 'config' },
      },
    },
  },
});
