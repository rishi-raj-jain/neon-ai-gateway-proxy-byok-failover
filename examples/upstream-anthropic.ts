import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({
  baseURL: `${process.env.PROXY_URL}/anthropic`,
  apiKey: process.env.PROXY_KEY,
});

const { data, response } = await client.messages
  .create({
    model: 'claude-haiku-5-5',
    max_tokens: 256,
    messages: [{ role: 'user', content: 'Say hi in three words' }],
  })
  .withResponse();

console.log(
  'upstream:',
  response.headers.get('x-proxy-upstream'),
  'failover:',
  response.headers.get('x-proxy-failover') ?? 'none'
);
console.log(data.content.find((block) => block.type === 'text')?.text);
