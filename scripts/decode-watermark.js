/**
 * 从带水印的文本中提取卡密
 *
 * 用法：
 *   node scripts/decode-watermark.js "粘贴带水印的段落内容"
 *
 * 或从剪贴板读取：
 *   pbpaste | node scripts/decode-watermark.js
 */

const ZWJ = '​';  // 0
const ZWNJ = '‌'; // 1

function decodeZeroWidth(text) {
  const bits = [];
  for (const ch of text) {
    if (ch === ZWJ) bits.push(0);
    else if (ch === ZWNJ) bits.push(1);
    else break; // 遇到非零宽字符停止
  }

  if (bits.length < 8) return null;

  const bytes = [];
  for (let i = 0; i + 7 < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) {
      byte = (byte << 1) | bits[i + j];
    }
    bytes.push(byte);
  }

  return Buffer.from(bytes).toString('utf8');
}

function extract(input) {
  // 只取第一个有效段落开头
  const lines = input.split(/\n+/);
  for (const line of lines) {
    const trimmed = line.trim();
    const code = decodeZeroWidth(trimmed);
    if (code && code.startsWith('KY-') && code.length >= 12) {
      return code;
    }
  }
  // 整段检查
  const code = decodeZeroWidth(input.trim());
  if (code && code.startsWith('KY-') && code.length >= 12) {
    return code;
  }
  return null;
}

const input = process.argv[2] || '';
if (!input) {
  // 从 stdin 读取
  let data = '';
  process.stdin.on('data', chunk => data += chunk);
  process.stdin.on('end', () => {
    const result = extract(data);
    console.log(result ? '卡密: ' + result : '未找到水印');
  });
} else {
  const result = extract(input);
  console.log(result ? '卡密: ' + result : '未找到水印');
}
