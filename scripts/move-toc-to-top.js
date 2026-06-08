/**
 * 把"浮动目录"整块（toc-fab 按钮 + toc-overlay 遮罩 + toc-panel 面板）
 * 从文章【最后出现它的段】移动到【第 0 段】的开头。
 *
 * 目的：目录块原本写死在正文最后一段，懒加载下读者要读到底才会出现目录。
 * 它是 position:fixed，放第 0 段同样浮在右下角，但第 0 段总在首批加载，
 * 于是"一进文章就有目录"。锚点跳转由前端 tocJump 懒加载兜底，未读段照样节流。
 *
 *   node scripts/move-toc-to-top.js            # DRY-RUN：只打印将要做的改动，不写库
 *   node scripts/move-toc-to-top.js --apply    # 实际写库（写前自动全量备份，可用 restore-sections.js 回滚）
 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const projectRoot = path.resolve(__dirname, '..');
const APPLY = process.argv.includes('--apply');

function loadEnvFile(p) {
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('='); if (eq === -1) continue;
    const k = t.slice(0, eq).trim(), v = t.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}
loadEnvFile(path.join(projectRoot, '.env.local'));
loadEnvFile(path.join(projectRoot, '.env'));

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// 从一段 content_html 中切出"目录整块"。返回 { block, rest } 或 null。
// 起点：toc-fab 的 <button（含其前方紧邻的 HTML 注释，如果有）
// 终点：toc-panel 的 </aside>（取该段中最后一个 </aside>，目录面板是唯一的 aside）
function extractTocBlock(html) {
  const fabIdx = html.indexOf('class="toc-fab"');
  if (fabIdx === -1) return null;

  // 往前找该 <button 的起始
  let start = html.lastIndexOf('<button', fabIdx);
  if (start === -1) return null;

  // 若 <button 前面紧邻一个 HTML 注释（如 <!-- ===== 浮动目录按钮 ===== -->），一并带走
  const before = html.slice(0, start);
  const commentMatch = before.match(/<!--[^]*?-->\s*$/);
  if (commentMatch) start = before.length - commentMatch[0].length;

  // 终点：toc-panel 面板的 </aside>
  const panelIdx = html.indexOf('class="toc-panel"', fabIdx);
  if (panelIdx === -1) return null;
  const closeIdx = html.indexOf('</aside>', panelIdx);
  if (closeIdx === -1) return null;
  const end = closeIdx + '</aside>'.length;

  const block = html.slice(start, end);
  const rest = (html.slice(0, start) + html.slice(end));
  return { block, rest };
}

async function main() {
  console.log('=== 移动目录到顶部 ===  模式:', APPLY ? '🔴 APPLY（写库）' : '🟢 DRY-RUN（不写库）');

  // 拉全部段（含 article_id），找出哪段、哪篇文章含目录块
  const { data: rows, error } = await supabase
    .from('article_sections')
    .select('article_id, section_index, title, content_html, text_length, is_active')
    .order('article_id', { ascending: true })
    .order('section_index', { ascending: true });
  if (error) throw new Error('读取 article_sections 失败: ' + error.message);
  if (!rows || !rows.length) throw new Error('article_sections 为空');

  const withToc = rows.filter(r => r.content_html && r.content_html.includes('class="toc-fab"'));
  if (!withToc.length) throw new Error('没有任何段包含目录块（class="toc-fab"）。可能已迁移过或结构有变。');
  if (withToc.length > 1) {
    console.log('⚠️ 有多段含 toc-fab：', withToc.map(r => `art=${r.article_id} sec=${r.section_index}`).join('; '));
  }

  const src = withToc[withToc.length - 1]; // 取最后出现的那段（最后一段）
  const articleId = src.article_id;
  const articleRows = rows.filter(r => r.article_id === articleId);
  const sec0 = articleRows.find(r => r.section_index === 0);
  if (!sec0) throw new Error(`文章 ${articleId} 找不到 section_index=0`);

  console.log(`文章: ${articleId}`);
  console.log(`目录块当前在: section_index=${src.section_index}（title=${src.title || '(无)'}）`);
  console.log(`目标位置: section_index=0（title=${sec0.title || '(引言)'}）`);

  if (sec0.content_html && sec0.content_html.includes('class="toc-fab"')) {
    console.log('✅ 第 0 段已经含目录块，无需迁移。');
    return;
  }

  const cut = extractTocBlock(src.content_html);
  if (!cut) throw new Error('在源段里没切出完整目录块（toc-fab…</aside>），中止。');

  const newSrcHtml = cut.rest.replace(/\s+$/, '');           // 源段：移除目录块
  const newSec0Html = cut.block.trim() + '\n' + sec0.content_html; // 第0段：目录块放最前

  console.log(`\n切出的目录块长度: ${cut.block.length} 字符`);
  console.log(`目录块预览(前 160): ${cut.block.slice(0, 160).replace(/\n/g, ' ')}…`);
  console.log(`源段 #${src.section_index} content_html: ${src.content_html.length} → ${newSrcHtml.length} 字符`);
  console.log(`第 0 段 content_html: ${sec0.content_html.length} → ${newSec0Html.length} 字符`);

  // 校验：迁移后第 0 段应含 toc-fab，源段应不含
  if (!newSec0Html.includes('class="toc-fab"')) throw new Error('校验失败：迁移后第 0 段不含 toc-fab');
  if (newSrcHtml.includes('class="toc-fab"')) throw new Error('校验失败：迁移后源段仍含 toc-fab');

  if (!APPLY) {
    console.log('\n🟢 DRY-RUN：未写库。确认无误后加 --apply 执行。');
    return;
  }

  // 写前全量备份（restore-sections.js 兼容格式：{article, sections}）
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backupPath = path.join(projectRoot, `_backup-sections-${ts}.json`);
  fs.writeFileSync(backupPath, JSON.stringify({
    article: { id: articleId },
    sections: articleRows.map(r => ({
      section_index: r.section_index, title: r.title,
      content_html: r.content_html, text_length: r.text_length, is_active: r.is_active,
    })),
  }, null, 2));
  console.log('💾 已备份当前全部段到:', path.basename(backupPath));

  const up1 = await supabase.from('article_sections')
    .update({ content_html: newSrcHtml, updated_at: new Date().toISOString() })
    .eq('article_id', articleId).eq('section_index', src.section_index);
  if (up1.error) throw new Error(`更新源段失败: ${up1.error.message}`);

  const up2 = await supabase.from('article_sections')
    .update({ content_html: newSec0Html, updated_at: new Date().toISOString() })
    .eq('article_id', articleId).eq('section_index', 0);
  if (up2.error) throw new Error(`更新第 0 段失败: ${up2.error.message}`);

  console.log('✅ 完成：目录块已移到第 0 段。');
  console.log('ℹ️ 回滚：node scripts/restore-sections.js ' + path.basename(backupPath) + ' --apply');
}
main().catch(e => { console.error('❌', e.message || e); process.exit(1); });
