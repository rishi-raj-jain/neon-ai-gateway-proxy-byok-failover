import { generateText } from 'ai';
import { createNeon } from '@neon/ai-sdk-provider';

const neon = createNeon({ baseURL: process.env.PROXY_URL, apiKey: process.env.PROXY_KEY });

const { text, response } = await generateText({
  model: neon('claude-haiku-5-5'),
  prompt: 'Say hi in three words',
});

console.log(
  'upstream:',
  response.headers?.['x-proxy-upstream'],
  'failover:',
  response.headers?.['x-proxy-failover'] ?? 'none'
);
console.log(text);
