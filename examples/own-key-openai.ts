import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: `${process.env.PROXY_URL}/v1`,
  apiKey: process.env.PROXY_KEY,
  defaultHeaders: { 'x-provider-key': process.env.OPENAI_API_KEY },
});

const { data, response } = await client.chat.completions
  .create({ model: 'gpt-5-4-mini', messages: [{ role: 'user', content: 'Say hi in three words' }] })
  .withResponse();

console.log('upstream:', response.headers.get('x-proxy-upstream'));
console.log(data.choices[0].message.content);
