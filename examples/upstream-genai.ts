import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.PROXY_KEY,
  httpOptions: { baseUrl: `${process.env.PROXY_URL}/gemini`, apiVersion: 'v1beta' },
});

const response = await ai.models.generateContent({
  model: 'gemini-3-8-flash',
  contents: 'Say hi in three words',
});

const headers = response.sdkHttpResponse?.headers ?? {};
console.log(
  'upstream:',
  headers['x-proxy-upstream'],
  'failover:',
  headers['x-proxy-failover'] ?? 'none'
);
console.log(response.text);
