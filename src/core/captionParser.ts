import { sanitizeVND } from './sanitizeVND';
import { toCategoryCode } from './categoryMap';
import { parseViCaption, type CaptionOptions, type CaptionReading } from './viCaption';

export interface ParsedCaption {
  consignorCode: string;
  categoryCode: string;
  intakePriceVnd: number;
  salePriceVnd: number;
}

export interface LlmCaptionParser {
  parseCaptionToJson(caption: string): Promise<Partial<ParsedCaption> | null>;
}

function toParsed(input: Partial<ParsedCaption>): ParsedCaption {
  return {
    consignorCode: String(input.consignorCode).toUpperCase(),
    categoryCode: toCategoryCode(String(input.categoryCode)),
    intakePriceVnd: sanitizeVND(input.intakePriceVnd),
    salePriceVnd: sanitizeVND(input.salePriceVnd),
  };
}

function fromReading(reading: CaptionReading): Partial<ParsedCaption> {
  return {
    consignorCode: reading.consignorCode,
    categoryCode: reading.categoryCode,
    intakePriceVnd: reading.intakePriceVnd,
    salePriceVnd: reading.salePriceVnd,
  };
}

function isComplete(input: Partial<ParsedCaption> | null | undefined): input is ParsedCaption {
  return Boolean(
    input?.consignorCode &&
    input.categoryCode &&
    input.intakePriceVnd !== undefined &&
    input.salePriceVnd !== undefined,
  );
}

/**
 * Reads an intake caption. The local Vietnamese reader handles free text
 * ("Chị Mai gửi nhẫn bạc, nhập 350k bán 1tr2"); the LLM is called only when it
 * cannot find every field, and then the LLM's fields win and local ones fill gaps.
 */
export async function parseInventoryCaption(
  caption: string,
  llmParser?: LlmCaptionParser,
  options: CaptionOptions = {},
): Promise<ParsedCaption> {
  if (!caption || !caption.trim()) {
    throw new Error('Caption không được để trống');
  }

  const reading = parseViCaption(caption, options);
  if (reading.complete) {
    return toParsed(fromReading(reading));
  }

  if (!llmParser) {
    throw new Error(`Caption không hiểu: ${reading.question}`);
  }

  const fromLlm = (await llmParser.parseCaptionToJson(caption)) ?? {};
  const local = fromReading(reading);
  const merged: Partial<ParsedCaption> = {
    consignorCode: fromLlm.consignorCode ?? local.consignorCode,
    categoryCode: fromLlm.categoryCode ?? local.categoryCode,
    intakePriceVnd: fromLlm.intakePriceVnd ?? local.intakePriceVnd,
    salePriceVnd: fromLlm.salePriceVnd ?? local.salePriceVnd,
  };
  if (!isComplete(merged)) {
    throw new Error('LLM fallback không trả đủ 4 trường');
  }
  return toParsed(merged);
}
