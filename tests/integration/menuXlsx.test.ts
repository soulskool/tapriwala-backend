import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, type Harness } from '../helpers/harness.js';

/**
 * GET /products/export/xlsx — the admin Menu page's Excel download.
 *
 * Pinned down: the route resolving at all (it shares a prefix with
 * `/products/:id`), that every non-deleted item is in it — retired ones too —
 * and that the floor roles cannot pull it.
 */

let h: Harness;

/** xlsx is a zip — every valid file starts with the local file header "PK\x03\x04". */
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

async function download(token: string) {
  const response = await fetch(`${h.ctx.baseUrl}/products/export/xlsx`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, body };
}

async function sheetCodes(body: Buffer): Promise<{ header: string[]; codes: string[] }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(body as unknown as ArrayBuffer);
  const sheet = workbook.getWorksheet('Menu')!;
  const header = (sheet.getRow(1).values as unknown[]).slice(1).map(String);
  const codes: string[] = [];
  sheet.eachRow((row, index) => {
    if (index > 1) codes.push(row.getCell(1).text);
  });
  return { header, codes };
}

beforeAll(async () => {
  h = await createHarness();
});

afterAll(async () => {
  await h.close();
});

describe('the route itself', () => {
  it('is not swallowed by the /products/:id route', async () => {
    const result = await download(h.tokens.admin);
    expect(result.status).toBe(200);
  });

  it('returns a real xlsx file named for the day', async () => {
    const result = await download(h.tokens.admin);

    expect(result.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(result.headers.get('content-disposition')).toMatch(/menu-\d{4}-\d{2}-\d{2}\.xlsx/);
    expect(result.body.subarray(0, 4).equals(ZIP_MAGIC)).toBe(true);
  });
});

describe('what is in it', () => {
  it('has one row per menu item, retired ones included, deleted ones not', async () => {
    const products = await h.api('GET', '/products?includeInactive=true', {
      token: h.tokens.admin,
    });
    const victim = products.data.find((p: any) => p.productCode === 'BEV001');
    const retired = products.data.find((p: any) => p.productCode === 'BEV003');

    await h.api('PATCH', `/products/${retired._id}`, {
      token: h.tokens.admin,
      body: { isActive: false },
    });
    await h.api('DELETE', `/products/${victim._id}`, {
      token: h.tokens.admin,
      body: { reason: 'test' },
    });

    const { header, codes } = await sheetCodes((await download(h.tokens.admin)).body);

    expect(header.slice(0, 4)).toEqual(['Code', 'Item', 'POS name', 'Category']);
    expect(header).not.toContain('imageKey');
    expect(codes).toHaveLength(products.data.length - 1);
    expect(codes).toContain('BEV003');
    expect(codes).not.toContain('BEV001');
  });
});

describe('who may ask', () => {
  it('refuses the floor roles', async () => {
    for (const role of ['waiter', 'kitchen', 'billing'] as const) {
      expect((await download(h.tokens[role])).status).toBe(403);
    }
  });

  it('refuses an anonymous caller', async () => {
    const response = await fetch(`${h.ctx.baseUrl}/products/export/xlsx`);
    expect(response.status).toBe(401);
  });
});
