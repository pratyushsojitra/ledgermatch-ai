import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from '../packages/config/src/index.js';

const rootEnv = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const cfg = loadConfig();

async function main(): Promise<void> {
  if (cfg.AI_PROVIDER === 'mock') {
    console.log('AI_PROVIDER=mock: skipping live provider check (dev/test mode).');
    return;
  }
  if (cfg.AI_PROVIDER === 'gemini') {
    if (!cfg.GEMINI_API_KEY || !cfg.GEMINI_EXTRACTION_MODEL) {
      throw new Error('GEMINI_API_KEY and GEMINI_EXTRACTION_MODEL must be set');
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cfg.GEMINI_API_KEY)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Gemini list-models failed: ${res.status}`);
    const data = (await res.json()) as { models?: Array<{ name: string }> };
    const target = `models/${cfg.GEMINI_EXTRACTION_MODEL}`;
    const found = (data.models ?? []).some((m) => m.name === target || m.name === cfg.GEMINI_EXTRACTION_MODEL);
    if (!found) {
      throw new Error(`Configured Gemini model "${cfg.GEMINI_EXTRACTION_MODEL}" not found in provider list-models`);
    }
    console.log(`Gemini model ${cfg.GEMINI_EXTRACTION_MODEL} verified in list-models.`);
    return;
  }
  if (cfg.AI_PROVIDER === 'openai') {
    if (!cfg.OPENAI_API_KEY || !cfg.OPENAI_EXTRACTION_MODEL) {
      throw new Error('OPENAI_API_KEY and OPENAI_EXTRACTION_MODEL must be set');
    }
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${cfg.OPENAI_API_KEY}` },
    });
    if (!res.ok) throw new Error(`OpenAI list-models failed: ${res.status}`);
    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const found = (data.data ?? []).some((m) => m.id === cfg.OPENAI_EXTRACTION_MODEL);
    if (!found) {
      throw new Error(`Configured OpenAI model "${cfg.OPENAI_EXTRACTION_MODEL}" not found in provider list-models`);
    }
    console.log(`OpenAI model ${cfg.OPENAI_EXTRACTION_MODEL} verified in list-models.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
