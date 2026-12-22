import { computeContentHash } from "../../ir/hash.js";
import type { ChunkRecord, ChunkType } from "../types.js";
import { estimateTokens, splitTextByTokenBudget } from "./token-estimator.js";

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*$/;
const FUNC_BLOCK_RE =
  /(?:\/\*\*[\s\S]*?\*\/\s*)?(?:export\s+)?(?:async\s+)?(?:function\s+[A-Za-z0-9_$]+|class\s+[A-Za-z0-9_$]+|interface\s+[A-Za-z0-9_$]+|def\s+[A-Za-z0-9_]+|func\s+[A-Za-z0-9_]+)[^\n]*(?:\n[ \t]+[^\n]+)*/g;

/**
 * 策略三 & 六：Markdown / PDF-MD 标题级切分（保留代码块完整，默认 <=1024 token, overlap 128）
 */
export function splitByHeadings(
  markdown: string,
  sourcePath: string,
  maxTokens = 1024,
  overlapTokens = 128,
  chunkType: ChunkType = "heading",
): ChunkRecord[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Array<{ title: string; content: string; startLine: number; endLine: number }> =
    [];
  let inFence = false;
  let currentTitle = "Intro";
  let currentStart = 1;
  let buf: string[] = [];

  const flush = (endLine: number) => {
    const content = buf.join("\n").trim();
    if (content.length > 0) {
      blocks.push({ title: currentTitle, content, startLine: currentStart, endLine });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence) {
      const m = HEADING_RE.exec(line);
      if (m) {
        flush(i);
        currentTitle = m[2]!.trim();
        currentStart = i + 1;
        buf = [line];
        continue;
      }
    }
    buf.push(line);
  }
  flush(lines.length);

  if (blocks.length === 0) {
    return [];
  }

  // 若仅有 Intro 且没有识别到任何 Markdown 标题，返回空触发 TierRejection 回退下层
  const hasRealHeading = blocks.some((b) => HEADING_RE.test(b.content.split("\n")[0] ?? ""));
  if (!hasRealHeading) {
    return [];
  }

  const chunks: ChunkRecord[] = [];
  let idx = 0;
  for (const block of blocks) {
    const subPieces = splitTextByTokenBudget(block.content, maxTokens, overlapTokens);
    for (const sub of subPieces) {
      chunks.push({
        id: `spec2agent::heading::${idx}`,
        text: sub.text,
        tokenCount: estimateTokens(sub.text),
        chunkType,
        sourcePath,
        contentHash: computeContentHash(sub.text),
        pageOrLineRef: `L${block.startLine}-L${block.endLine}`,
        chunkIndex: idx,
        startOffset: sub.startOffset,
        endOffset: sub.endOffset,
      });
      idx += 1;
    }
  }
  return chunks;
}

/**
 * 策略四：代码注解/TSDoc 函数与类级切分（默认 <=512 token, overlap 64）
 */
export function splitByFunctions(
  text: string,
  sourcePath: string,
  maxTokens = 512,
  overlapTokens = 64,
): ChunkRecord[] {
  const matches = [...text.matchAll(FUNC_BLOCK_RE)];
  if (matches.length === 0) {
    return [];
  }
  const chunks: ChunkRecord[] = [];
  let idx = 0;
  for (const m of matches) {
    const block = m[0].trim();
    const startOffset = m.index ?? 0;
    const subPieces = splitTextByTokenBudget(block, maxTokens, overlapTokens);
    for (const sub of subPieces) {
      chunks.push({
        id: `spec2agent::func::${idx}`,
        text: sub.text,
        tokenCount: estimateTokens(sub.text),
        chunkType: "func",
        sourcePath,
        contentHash: computeContentHash(sub.text),
        chunkIndex: idx,
        startOffset: startOffset + sub.startOffset,
        endOffset: startOffset + sub.endOffset,
      });
      idx += 1;
    }
  }
  return chunks;
}

/**
 * 策略五：非结构化文本递归字符切分（默认 <=768 token, overlap 128）
 */
export function splitRecursively(
  text: string,
  sourcePath: string,
  maxTokens = 768,
  overlapTokens = 128,
  chunkType: ChunkType = "doc",
): ChunkRecord[] {
  const pieces = splitTextByTokenBudget(text, maxTokens, overlapTokens);
  return pieces.map((piece, idx) => ({
    id: `spec2agent::rec::${idx}`,
    text: piece.text,
    tokenCount: estimateTokens(piece.text),
    chunkType,
    sourcePath,
    contentHash: computeContentHash(piece.text),
    chunkIndex: idx,
    startOffset: piece.startOffset,
    endOffset: piece.endOffset,
  }));
}

/**
 * 父子分块策略：父块 <= 4096 token 保留上下文，子块 <= 384 token 用于高召回向量检索
 */
export function splitParentChild(
  text: string,
  sourcePath: string,
  parentMaxTokens = 4096,
  childMaxTokens = 384,
  chunkType: ChunkType = "doc",
): ChunkRecord[] {
  const parents = splitTextByTokenBudget(text, parentMaxTokens, 128);
  const allChunks: ChunkRecord[] = [];
  let seq = 0;

  for (let pIdx = 0; pIdx < parents.length; pIdx += 1) {
    const parent = parents[pIdx]!;
    const parentId = `spec2agent::parent::${pIdx}`;
    const children = splitTextByTokenBudget(parent.text, childMaxTokens, 48);
    for (const child of children) {
      allChunks.push({
        id: `spec2agent::child::${seq}`,
        text: child.text,
        tokenCount: estimateTokens(child.text),
        chunkType,
        sourcePath,
        contentHash: computeContentHash(child.text),
        parentChunkId: parentId,
        chunkIndex: seq,
        startOffset: parent.startOffset + child.startOffset,
        endOffset: parent.startOffset + child.endOffset,
      });
      seq += 1;
    }
  }
  return allChunks;
}
