import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.PROXY_KEY,
  httpOptions: {
    baseUrl: `${process.env.PROXY_URL}/gemini`,
    apiVersion: 'v1beta',
    headers: { 'x-provider-key': process.env.GEMINI_API_KEY! },
  },
});

const response = await ai.models.generateContent({
  model: 'gemini-3-8-flash',
  contents: 'Say hi in three words',
});

console.log('upstream:', response.sdkHttpResponse?.headers?.['x-proxy-upstream']);
console.log(response.text);
