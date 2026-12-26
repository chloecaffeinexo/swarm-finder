import test from 'node:test';
import assert from 'node:assert/strict';
import { extractQuantTag, libreagiRow, parseDrforbin } from '../lib/sources.mjs';
import { deriveQuant } from '../lib/hf-meta.mjs';
import { auditCoverage } from '../lib/coverage.mjs';

test('extractQuantTag and deriveQuant recognise NVFP4, MXFP4, FP4, INT4/8, EXL3, 2-decimal/hyphen BPW and N-bit tags', () => {
  assert.equal(extractQuantTag('dealignai/Qwen4-35B-A3B-ABLITERATED-NVFP4'), 'NVFP4');
  assert.equal(extractQuantTag('mistralai/NemoChonk-2026-Flash-422BA24B-MXFP4'), 'MXFP4');
  assert.equal(extractQuantTag('sfumato-ai/MiniMax-H3-INT4'), 'INT4');
  assert.equal(extractQuantTag('Mia-AiLab/DeepSeek-V4.1-Flash-1017-EXL3-EAQ-v1-2.9-bpw'), 'EXL3');
  assert.equal(extractQuantTag('model-4.50bpw.safetensors'), '4.50BPW');
  assert.equal(extractQuantTag('model-2.9-bpw.safetensors'), '2.9BPW');
  assert.equal(extractQuantTag('Qwen3.5-9B-abliterated-MLX-4bit'), '4BIT');
  assert.equal(extractQuantTag('Huihui-Qwen3.8-27B-abliterated-mlx-4Bit'), '4BIT');
  assert.equal(extractQuantTag('GLM-5.3 BF16 safetensors (full precision)'), 'BF16');
  assert.equal(extractQuantTag('Qwen4-32B-Instruct'), null);
  assert.equal(extractQuantTag('Llama-3.1-8B-Instruct'), null);

  assert.equal(deriveQuant(['model-NVFP4.safetensors']), 'NVFP4');
  assert.equal(deriveQuant(['model-EXL3.safetensors']), 'EXL3');
  assert.equal(deriveQuant(['model-INT4.onnx']), 'INT4');
  assert.equal(deriveQuant(['model-4.50bpw.safetensors']), '4.50BPW');
  assert.equal(deriveQuant(['model-Q4_K_M.gguf', 'model-Q8_0.gguf']), null);
});

test('libreagiRow derives quant from files or name without inventing one', () => {
  const gguf = libreagiRow({
    info_hash_v1: 'a'.repeat(40),
    source_repo: 'mradermacher/Huihui-Qwen3.5-4B-abliterated-GGUF',
    name: 'Huihui-Qwen3.5-4B-abliterated.Q4_K_M.gguf',
    format: 'gguf',
  });
  assert.equal(gguf.quant, 'Q4_K_M');

  const mlx = libreagiRow({
    info_hash_v1: 'b'.repeat(40),
    source_repo: 'lukey03/Qwen3.5-9B-abliterated-MLX-4bit',
    name: 'Qwen3.5-9B-abliterated-MLX-4bit',
    format: 'safetensors',
  });
  assert.equal(mlx.quant, '4BIT');

  const plain = libreagiRow({
    info_hash_v1: 'c'.repeat(40),
    source_repo: 'org/plain-model',
    name: 'plain-model',
  });
  assert.equal(plain.quant, null);
});

test('parseDrforbin extracts quant and format from listing titles', () => {
  const html = `
    <article>
      <h3>GLM-5.3 BF16 safetensors (full precision)</h3>
      <time datetime="2026-12-20">20 Dec</time>
      <button data-copy="magnet:?xt=urn:btih:${'1'.repeat(40)}&amp;dn=glm">Copy</button>
    </article>
    <article>
      <h3>Kimi K3 MXFP4 release weights</h3>
      <button data-copy="magnet:?xt=urn:btih:${'2'.repeat(40)}&amp;dn=kimi">Copy</button>
    </article>
  `;
  const rows = parseDrforbin(html);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].quant, 'BF16');
  assert.equal(rows[0].format, 'safetensors');
  assert.equal(rows[1].quant, 'MXFP4');
  assert.equal(rows[1].format, null);
});

test('auditCoverage accepts both wrapped { feeds } and bare top-level snapshot maps', () => {
  const bare = {
    openface: {
      fetchedAt: 1700000000000,
      rows: [{ repo: 'org/m1', infohash: 'a'.repeat(40), quant: 'Q4_K_M', revision: 'abc123' }],
    },
    hfmeta: { rows: [{ repo: 'org/m1', ok: true }] },
  };
  const r1 = auditCoverage(bare, { now: 1700000060000 });
  const r2 = auditCoverage({ feeds: bare }, { now: 1700000060000 });
  assert.equal(r1.totals.rows, 1);
  assert.equal(r1.totals.uniqueHashes, 1);
  assert.equal(r1.totals.rows, r2.totals.rows);
});
