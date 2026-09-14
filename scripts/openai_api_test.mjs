#!/usr/bin/env node
/**
 * Smoke-тест OpenAI-compatible API proxy.
 *
 * Запуск:
 *   node scripts/openai_api_test.mjs
 *   BASE_URL=http://127.0.0.1:9655 API_KEY=secret node scripts/openai_api_test.mjs
 *
 * Скрипт использует тот же HTTP API, что и OpenAI SDK:
 * GET /v1/models и POST /v1/chat/completions.
 */

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:9655').replace(/\/$/, '');
const API_KEY = process.env.API_KEY || process.env.OPENAI_API_KEY || 'test';
const REQUEST_TIMEOUT = Number(process.env.TIMEOUT_MS || 120_000);

function headers() {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${API_KEY}`,
  };
}

async function request(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    return await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers: { ...headers(), ...(options.headers || {}) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function jsonRequest(path, body) {
  const response = await request(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!response.ok) {
    throw new Error(`${path}: HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  return data;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function testModels() {
  const response = await request('/v1/models');
  const data = await response.json();
  assert(response.ok, `GET /v1/models: HTTP ${response.status}`);
  assert(Array.isArray(data.data) && data.data.length > 0, 'список моделей пуст');
  return data.data[0].id;
}

async function testCompletion(model, stream = false) {
  const body = {
    model,
    messages: [{ role: 'user', content: 'Reply with exactly: OPENAI_API_OK' }],
    stream,
    user: `openai-api-test-${Date.now()}-${stream ? 'stream' : 'json'}`,
  };

  if (stream) {
    const response = await request('/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { accept: 'text/event-stream' },
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`stream: HTTP ${response.status}: ${errorText.slice(0, 500)}`);
    }
    assert(response.body, 'stream: пустое тело ответа');

    const text = await response.text();
    const content = [...text.matchAll(/data:\s*(\{.*\})/g)]
      .map(match => { try { return JSON.parse(match[1]); } catch { return null; } })
      .filter(Boolean)
      .map(chunk => chunk.choices?.[0]?.delta?.content || '')
      .join('');
    assert(/OPENAI_API_OK/i.test(content), `stream: неожиданный ответ: ${content.slice(0, 300)}`);
    return content.replace(/\s+/g, ' ').slice(0, 120);
  }

  const data = await jsonRequest('/v1/chat/completions', body);
  const content = data.choices?.[0]?.message?.content || '';
  assert(/OPENAI_API_OK/i.test(content), `completion: неожиданный ответ: ${content.slice(0, 300)}`);
  return content.replace(/\s+/g, ' ').slice(0, 120);
}

async function main() {
  console.log(`Testing OpenAI API at ${BASE_URL}`);
  const health = await (await request('/health')).json();
  assert(health.status === 'ok', `health check failed: ${JSON.stringify(health)}`);
  console.log('PASS health');

  const model = process.env.MODEL || await testModels();
  console.log(`PASS models (${model})`);

  console.log(`PASS chat completion: ${await testCompletion(model)}`);
  console.log(`PASS streaming completion: ${await testCompletion(model, true)}`);
  console.log('All OpenAI API tests passed.');
}

main().catch(error => {
  console.error(`OpenAI API test failed: ${error.message}`);
  process.exitCode = 1;
});
