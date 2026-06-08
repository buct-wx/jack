/**
 * 从 Markdown 文件导入文章到 Supabase
 *
 * Markdown 文件格式：
 *   ---
 *   id: my_article_id
 *   name: 文章标题
 *   excerpt: 摘要（可选）
 *   cover_url: 封面图（可选）
 *   ---
 *   # 文章标题（或跳过，用 name 字段）
 *
 *   正文内容...
 *
 *   ## 第一节标题
 *   第一节内容...
 *
 *   ## 第二节标题
 *   第二节内容...
 *
 * 用法：
 *   node scripts/import-md.js <markdown文件或目录>
 *
 * 示例：
 *   node scripts/import-md.js ./articles/new-article.md
 *   node scripts/import-md.js ./articles/
 */

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { marked } = require('marked');

// ====== 配置 ======
const projectRoot = path.resolve(__dirname, '..');
const defaultEnvPath = path.join(projectRoot, '.env.local');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

loadEnvFile(defaultEnvPath);

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// ====== 解析 frontmatter ======
function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return { meta: {}, body: content };

  const meta = {};
  for (const line of match[1].split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    meta[key] = val;
  }
  return { meta, body: content.slice(match[0].length) };
}

// ====== 按 ## 标题切分段 ======
function splitSections(body, articleName) {
  const headingRe = /^##\s+(.+)$/gm;
  const sections = [];
  let lastIdx = 0;
  let lastTitle = null;

  // 第一个 section（## 之前的内容作为 introduction）
  const firstMatch = headingRe.exec(body);
  if (firstMatch) {
    const intro = body.slice(0, firstMatch.index).trim();
    if (intro) {
      sections.push({ title: null, content: intro });
    }
    lastIdx = firstMatch.index;
    lastTitle = firstMatch[1];
    headingRe.lastIndex = firstMatch.index + firstMatch[0].length;
    lastIdx = headingRe.lastIndex;
  } else {
    // 没有 ## 标题，整篇作为一个 section
    sections.push({ title: null, content: body.trim() });
    return sections;
  }

  let match;
  while ((match = headingRe.exec(body)) !== null) {
    const sectionContent = body.slice(lastIdx, match.index).trim();
    if (sectionContent) {
      sections.push({ title: lastTitle, content: sectionContent });
    }
    lastTitle = match[1];
    lastIdx = headingRe.exec
      ? match.index + match[0].length
      : headingRe.lastIndex;
    headingRe.lastIndex = lastIdx;
  }

  // 最后一个 section
  const remaining = body.slice(lastIdx).trim();
  if (remaining) {
    sections.push({ title: lastTitle, content: remaining });
  }

  return sections;
}

// ====== 清理 HTML ======
function cleanHtml(html) {
  return html
    .replace(/<br>\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ====== 导入单篇文章 ======
async function importArticle(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const { meta, body } = parseFrontmatter(content);
  const fileName = path.basename(filePath, '.md');
  const articleId = meta.id || fileName;

  // 从正文提取标题（# 开头的行）
  let name = meta.name || '';
  if (!name) {
    const h1Match = content.match(/^#\s+(.+)$/m);
    name = h1Match ? h1Match[1].trim() : fileName;
  }

  // 生成全文 HTML
  const fullHtml = cleanHtml(await marked(body));

  // 生成 excerpt
  const excerpt = meta.excerpt || fullHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

  // 按 ## 分段
  const rawSections = splitSections(body, name);

  // ====== 写入 articles 表 ======
  console.log(`\n📄 ${articleId}: ${name}`);

  const { error: articleError } = await supabase.from('articles').upsert({
    id: articleId,
    name,
    content_html: fullHtml,
    excerpt,
    cover_url: meta.cover_url || '',
    is_published: true,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'id' });

  if (articleError) {
    console.error(`  ❌ 文章写入失败: ${articleError.message}`);
    return;
  }
  console.log(`  ✅ 文章已保存`);

  // ====== 写入 article_sections 表 ======
  // 先删旧 sections
  await supabase.from('article_sections').delete().eq('article_id', articleId);

  for (let i = 0; i < rawSections.length; i++) {
    const sec = rawSections[i];
    const sectionHtml = cleanHtml(await marked(sec.content));
    const textLen = sectionHtml.replace(/<[^>]+>/g, '').length;

    const { error: secError } = await supabase.from('article_sections').insert({
      article_id: articleId,
      section_index: i,
      title: sec.title || null,
      content_html: sectionHtml,
      text_length: textLen,
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    if (secError) {
      console.error(`  ❌ 分段 ${i} 写入失败: ${secError.message}`);
    } else {
      console.log(`  📝 分段 ${i}: ${sec.title || '(引言)'} (${textLen}字)`);
    }
  }
  console.log(`  ✅ 共 ${rawSections.length} 个分段已保存`);
}

// ====== 主函数 ======
async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('用法: node scripts/import-md.js <文件.md 或 目录>');
    process.exit(1);
  }

  const inputPath = path.resolve(projectRoot, input);
  if (!fs.existsSync(inputPath)) {
    console.error(`路径不存在: ${inputPath}`);
    process.exit(1);
  }

  const files = [];
  if (fs.statSync(inputPath).isDirectory()) {
    const names = fs.readdirSync(inputPath).filter(f => f.endsWith('.md'));
    if (names.length === 0) {
      console.error(`目录中没有 .md 文件: ${inputPath}`);
      process.exit(1);
    }
    for (const name of names) files.push(path.join(inputPath, name));
  } else {
    files.push(inputPath);
  }

  console.log(`找到 ${files.length} 个 Markdown 文件\n`);

  for (const file of files) {
    try {
      await importArticle(file);
    } catch (e) {
      console.error(`  ❌ ${path.basename(file)} 导入失败: ${e.message}`);
    }
  }

  console.log('\n🎉 全部完成');
}

main().catch(e => {
  console.error(e.message || e);
  process.exit(1);
});
