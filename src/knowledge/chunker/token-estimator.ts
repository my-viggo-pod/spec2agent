/**
 * 中英混合文本确定性 Token 估算器（参照 WeKnora budget/tokens 设计）：
 * - 中文/CJK 字符约 1 字 ~ 1.25 token
 * - 英文/ASCII 单词或符号按 ~4 字符 1 token 估算
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let asciiCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x30ff)
    ) {
      cjkCount += 1;
    } else {
      asciiCount += 1;
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 1.2 + asciiCount / 3.8));
}

/**
 * 按目标 token 上限与 overlap 回退窗口分割纯文本，尽量对齐段落/句号/换行边界
 */
export function splitTextByTokenBudget(
  text: string,
  maxTokens: number,
  overlapTokens: number,
): Array<{ text: string; startOffset: number; endOffset: number }> {
  const normalized = text.trim();
  if (!normalized) return [];
  if (estimateTokens(normalized) <= maxTokens) {
    return [{ text: normalized, startOffset: 0, endOffset: normalized.length }];
  }

  // 估算每字符平均 token 比例以映射切分窗口
  const totalTok = estimateTokens(normalized);
  const charsPerToken = Math.max(1.2, normalized.length / Math.max(1, totalTok));
  const targetChars = Math.max(40, Math.floor(maxTokens * charsPerToken));
  const overlapChars = Math.max(
    0,
    Math.min(Math.floor(targetChars * 0.4), Math.floor(overlapTokens * charsPerToken)),
  );

  const chunks: Array<{ text: string; startOffset: number; endOffset: number }> = [];
  let cursor = 0;

  while (cursor < normalized.length) {
    let end = Math.min(normalized.length, cursor + targetChars);
    if (end < normalized.length) {
      const searchStart = Math.max(cursor + Math.floor(targetChars * 0.55), cursor + 1);
      const windowSlice = normalized.slice(searchStart, end);
      const boundaryOffsets = [
        windowSlice.lastIndexOf("\n\n"),
        windowSlice.lastIndexOf("\n"),
        windowSlice.lastIndexOf("。"),
        windowSlice.lastIndexOf(". "),
      ].filter((idx) => idx > 0);
      if (boundaryOffsets.length > 0) {
        end = searchStart + Math.max(...boundaryOffsets) + 1;
      }
    }

    const piece = normalized.slice(cursor, end).trim();
    if (piece.length > 0) {
      chunks.push({ text: piece, startOffset: cursor, endOffset: end });
    }
    if (end >= normalized.length) break;
    cursor = Math.max(cursor + 1, end - overlapChars);
  }

  return chunks;
}
