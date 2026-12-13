#!/usr/bin/env node
// Copies src/core/viCaption.ts into the "Parse + Sanitize + SKU" node of the n8n
// inventory intake workflow, so the bot and the unit-tested code read captions the
// same way. Run after changing viCaption.ts:
//   node tools/sync_n8n_caption_parser.mjs          (rewrite the workflow)
//   node tools/sync_n8n_caption_parser.mjs --check  (fail if it is out of date)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORKFLOW_PATH = join(root, 'n8n/workflows/inventory_intake.json');
export const PARSE_NODE = 'Parse + Sanitize + SKU';
const MARK = '// --- generated from src/core/viCaption.ts by tools/sync_n8n_caption_parser.mjs; do not edit here ---';

const GLUE = `
// "Load Consignors" runs just before this node and returns the shop's consignor
// list; the message itself comes from the validation node.
const fromRoster = Array.isArray($json.consignors) && typeof $ === 'function';
const input = fromRoster ? $('Validate Photo + Caption').item.json : $json;
const consignors = fromRoster
  ? $json.consignors.filter((c) => c && c.code).map((c) => ({ code: String(c.code), name: c.name ? String(c.name) : undefined }))
  : [];
const reading = parseViCaption(String(input.caption ?? ''), { consignors });
if (!reading.complete) {
  return [{ json: { ...input, ok: false, fail_message: reading.question, caption_missing: reading.missing } }];
}
const prefixMap = { RING: 'RI', NECKLACE: 'NE', BRACELET: 'BR', EARRING: 'EA', BROOCH: 'BO', OTHER: 'OT' };
const now = new Date();
const yymm = String(now.getUTCFullYear()).slice(-2) + String(now.getUTCMonth() + 1).padStart(2, '0');
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let tok = '';
for (let i = 0; i < 4; i++) tok += alphabet[Math.floor(Math.random() * alphabet.length)];
const sku = \`\${prefixMap[reading.categoryCode] || 'OT'}-\${yymm}-\${tok}\`;
return [{ json: { ...input, ok: true, sku,
  parsed: {
    consignorCode: reading.consignorCode,
    consignorName: reading.consignorName || reading.consignorCode,
    consignorKnown: reading.consignorKnown,
    categoryCode: reading.categoryCode,
    itemName: reading.itemName || null,
    intakePriceVnd: reading.intakePriceVnd,
    salePriceVnd: reading.salePriceVnd,
    quantity: reading.quantity,
  },
  caption_warnings: reading.warnings,
  caption_confidence: reading.confidence,
} }];
`;

export function buildParseNodeCode() {
  const source = readFileSync(join(root, 'src/core/viCaption.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, removeComments: true },
  }).outputText;
  const body = js
    .replace(/^export \{\};?\s*$/gm, '')
    .replace(/^export (?=(?:function|const|let|class) )/gm, '')
    .trim();
  if (/^\s*(?:export|import)\b/m.test(body))
    throw new Error('viCaption.ts must stay free of imports and re-exports to run inside n8n');
  return `${MARK}\n${body}\n// --- end of generated reader ---\n${GLUE.trim()}\n`;
}

export function syncWorkflow(workflow) {
  const node = workflow.nodes.find((n) => n.name === PARSE_NODE);
  if (!node) throw new Error(`node "${PARSE_NODE}" not found`);
  node.parameters.jsCode = buildParseNodeCode();
  return workflow;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const current = readFileSync(WORKFLOW_PATH, 'utf8');
  const next = JSON.stringify(syncWorkflow(JSON.parse(current)), null, 2);
  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error(`${WORKFLOW_PATH} is out of date. Run: node tools/sync_n8n_caption_parser.mjs`);
      process.exit(1);
    }
    console.log('n8n caption parser is in sync');
  } else {
    writeFileSync(WORKFLOW_PATH, next);
    console.log(`updated ${PARSE_NODE} in ${WORKFLOW_PATH}`);
  }
}
