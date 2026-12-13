import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM tool without type declarations
import { PARSE_NODE, WORKFLOW_PATH, buildParseNodeCode } from '../tools/sync_n8n_caption_parser.mjs';

interface N8nNode {
  name: string;
  parameters: Record<string, unknown>;
}
interface Workflow {
  nodes: N8nNode[];
  connections: Record<string, { main: Array<Array<{ node: string }>> }>;
}

const workflow = JSON.parse(readFileSync(WORKFLOW_PATH, 'utf8')) as Workflow;
const parseNode = workflow.nodes.find((n) => n.name === PARSE_NODE)!;
const code = String(parseNode.parameters.jsCode);

type NodeOutput = Array<{ json: Record<string, unknown> & { parsed?: Record<string, unknown> } }>;
const runNode = (
  json: Record<string, unknown>,
  $?: (node: string) => { item: { json: Record<string, unknown> } },
): NodeOutput => new Function('$json', '$', code)(json, $) as NodeOutput;

describe('n8n inventory intake caption node', () => {
  it('matches the reader in src/core (run tools/sync_n8n_caption_parser.mjs)', () => {
    expect(code).toBe(buildParseNodeCode());
  });

  it('reads a free-text caption inside the node and makes a SKU', () => {
    const [out] = runNode({ caption: 'Hàng chị Vy gửi: dây chuyền vàng 18k, vốn 2tr3, bán 2tr9', telegram_chat_id: 1 });
    expect(out.json.ok).toBe(true);
    expect(out.json.parsed).toMatchObject({
      consignorCode: 'VY',
      consignorName: 'Vy',
      categoryCode: 'NECKLACE',
      intakePriceVnd: 2_300_000,
      salePriceVnd: 2_900_000,
      quantity: 1,
    });
    expect(out.json.sku).toMatch(/^NE-\d{4}-[A-Z2-9]{4}$/);
    expect(out.json.telegram_chat_id).toBe(1);
  });

  it('returns a question instead of throwing when a field is missing', () => {
    const [out] = runNode({ caption: 'Nhẫn, Trang, 350k' });
    expect(out.json.ok).toBe(false);
    expect(String(out.json.fail_message)).toContain('giá nhập');
  });

  it('reads the caption with the shop list loaded by the node before it', () => {
    const message = { caption: 'chị Mai, nhẫn bạc, 350k, 1tr2', staff_context: { shop_id: 's1' }, telegram_chat_id: 7 };
    const $ = (node: string) => {
      expect(node).toBe('Validate Photo + Caption');
      return { item: { json: message } };
    };
    const [out] = runNode(
      {
        consignors: [
          { code: 'KS01', name: 'Nguyễn Thị Mai' },
          { code: 'KS02', name: 'Trần Lan' },
        ],
      },
      $,
    );
    expect(out.json).toMatchObject({ ok: true, staff_context: { shop_id: 's1' }, telegram_chat_id: 7 });
    expect(out.json.parsed).toMatchObject({
      consignorCode: 'KS01',
      consignorName: 'Nguyễn Thị Mai',
      consignorKnown: true,
    });
    const [asked] = runNode(
      {
        consignors: [
          { code: 'KS01', name: 'Nguyễn Thị Mai' },
          { code: 'KS03', name: 'Lê Mai' },
        ],
      },
      $,
    );
    expect(asked.json.ok).toBe(false);
    expect(String(asked.json.fail_message)).toContain('khớp với 2 nhà ký gửi');
  });

  it('loads the shop list between validation and parsing', () => {
    expect(workflow.connections['Gate Valid'].main[0].map((c) => c.node)).toEqual(['Load Consignors']);
    expect(workflow.connections['Load Consignors'].main[0].map((c) => c.node)).toEqual([PARSE_NODE]);
    const load = workflow.nodes.find((n) => n.name === 'Load Consignors')!;
    expect(String(load.parameters.query)).toMatch(/json_agg[\s\S]*shop_id = \$1::uuid and status = 'ACTIVE'/);
  });

  it('stops failed parses before the database nodes', () => {
    expect(workflow.connections[PARSE_NODE].main[0].map((c) => c.node)).toEqual(['Gate Parsed']);
    const [onTrue, onFalse] = workflow.connections['Gate Parsed'].main;
    expect(onTrue.map((c) => c.node)).toEqual(['Find/Create Consignor']);
    expect(onFalse.map((c) => c.node)).toEqual(['Send Retry Message']);
  });

  it('reads parsed fields from the parse node, not from the previous SQL result', () => {
    for (const name of ['Find/Create Consignor', 'Insert inventory (pending upload)', 'Send Confirm Keyboard']) {
      const params = JSON.stringify(workflow.nodes.find((n) => n.name === name)!.parameters);
      expect(params).not.toMatch(/\$json\.(?:parsed|sku|staff_context|telegram_)/);
    }
  });
});
